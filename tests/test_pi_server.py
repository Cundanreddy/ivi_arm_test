import json
import threading
import time
import unittest
import urllib.error
import urllib.request
from unittest.mock import patch

import pi_server


class FakeLGPIO:
    def __init__(self) -> None:
        self.claimed: list[int] = []
        self.writes: list[tuple[int, int]] = []
        self.pwm: list[tuple[int, int, float]] = []

    def gpiochip_open(self, chip: int) -> int:
        return chip

    def gpio_claim_output(self, chip: int, flags: int, pin: int, level: int) -> int:
        self.claimed.append(pin)
        return 0

    def gpio_write(self, chip: int, pin: int, level: int) -> int:
        self.writes.append((pin, level))
        return 0

    def gpio_free(self, chip: int, pin: int) -> int:
        return 0

    def gpiochip_close(self, chip: int) -> int:
        return 0

    def tx_pwm(self, chip: int, pin: int, frequency: int, duty_cycle: float) -> int:
        self.pwm.append((pin, frequency, duty_cycle))
        return 0


class GPIOControllerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.controller = pi_server.GPIOController()
        self.fake_lgpio = FakeLGPIO()

    def connect_fake_gpio(self) -> None:
        with patch.dict("sys.modules", {"lgpio": self.fake_lgpio}):
            self.controller.connect()

    def test_connect_claims_expected_pins_and_disconnect_releases_them(self) -> None:
        self.connect_fake_gpio()

        self.assertTrue(self.controller.connected)
        self.assertEqual(
            self.fake_lgpio.claimed,
            [5, 6, 13, 16, 17, 18, 22, 23, 12],
        )

        self.controller.disconnect()
        self.assertFalse(self.controller.connected)
        self.assertIn((12, 50, 0), self.fake_lgpio.pwm)

    def test_stepper_command_advances_one_half_step_and_releases_coils(self) -> None:
        self.connect_fake_gpio()

        with patch.object(pi_server.time, "sleep"):
            result = self.controller.execute_command("STEPPER1 1 CW")

        self.assertEqual(result, "OK STEPPER1 steps=1 direction=CW")
        self.assertEqual(
            self.fake_lgpio.writes[:4],
            [(5, 1), (6, 1), (13, 0), (16, 0)],
        )
        self.assertEqual(self.fake_lgpio.writes[-4:], [(5, 0), (6, 0), (13, 0), (16, 0)])

    def test_servo_command_sets_expected_pwm(self) -> None:
        self.connect_fake_gpio()

        result = self.controller.execute_command("SERVO 90")

        self.assertEqual(result, "OK SERVO angle=90")
        self.assertEqual(self.fake_lgpio.pwm[-1], (12, 50, 7.5))

    def test_position_command_reports_signed_relative_steps(self) -> None:
        self.connect_fake_gpio()
        with patch.object(pi_server.time, "sleep"):
            self.controller.execute_command("STEPPER1 2 CW")
            self.controller.execute_command("STEPPER2 3 CCW")

        self.assertEqual(
            self.controller.execute_command("POSITION"),
            "OK POSITION stepper1_steps=2 stepper2_steps=-3 reference=relative",
        )

    def test_stop_interrupts_an_active_stepper_command(self) -> None:
        self.connect_fake_gpio()
        first_step_started = threading.Event()
        continue_motion = threading.Event()
        move_result: list[str] = []
        stop_result: list[str] = []
        sleep_calls = 0

        def controlled_sleep(seconds: float) -> None:
            nonlocal sleep_calls
            if seconds != pi_server.STEPPER_DELAY_SECONDS:
                raise AssertionError(f"Unexpected step delay: {seconds}")
            sleep_calls += 1
            if sleep_calls == 1:
                first_step_started.set()
                continue_motion.wait(timeout=2)

        with patch.object(pi_server.time, "sleep", side_effect=controlled_sleep):
            move_thread = threading.Thread(
                target=lambda: move_result.append(
                    self.controller.execute_command("STEPPER1 100 CW")
                )
            )
            move_thread.start()
            self.assertTrue(first_step_started.wait(timeout=2))

            stop_thread = threading.Thread(
                target=lambda: stop_result.append(
                    self.controller.execute_command("STOP")
                )
            )
            stop_thread.start()
            deadline = time.monotonic() + 2
            while time.monotonic() < deadline:
                with self.controller._stop_lock:
                    if self.controller._stop_generation:
                        break
                threading.Event().wait(0.001)
            else:
                self.fail("STOP did not signal the active stepper loop")

            continue_motion.set()
            move_thread.join(timeout=2)
            stop_thread.join(timeout=2)

        self.assertFalse(move_thread.is_alive())
        self.assertFalse(stop_thread.is_alive())
        self.assertEqual(
            move_result,
            ["OK STEPPER1 steps_done=1 direction=CW stopped=1"],
        )
        self.assertEqual(stop_result, ["OK STOP STEPPERS_RELEASED"])
        self.assertEqual(
            self.controller.get_position_steps(),
            {"STEPPER1": 1, "STEPPER2": 0},
        )
        self.assertEqual(
            self.fake_lgpio.writes[-8:],
            [(pin, 0) for pin in (5, 6, 13, 16, 17, 18, 22, 23)],
        )

    def test_invalid_motor_commands_are_rejected(self) -> None:
        for command, expected in (
            ("SERVO 180", "ERR SERVO_RANGE"),
            ("STEPPER2 0 CW", "ERR STEP_RANGE"),
            ("STEPPER2 10 SIDEWAYS", "ERR DIRECTION"),
            ("UNKNOWN", "ERR UNKNOWN_COMMAND"),
        ):
            with self.subTest(command=command):
                with self.assertRaisesRegex(ValueError, expected):
                    self.controller.execute_command(command)


class LANAuthenticationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.server = pi_server.ArmHTTPServer(
            ("127.0.0.1", 0),
            pi_server.ArmRequestHandler,
        )
        self.server.auth_token = "test-access-token-123456"
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base_url = f"http://127.0.0.1:{self.server.server_port}"

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)

    def test_api_status_reports_authentication_requirement(self) -> None:
        with urllib.request.urlopen(f"{self.base_url}/api/status") as response:
            status = json.load(response)

        self.assertTrue(status["auth_required"])
        self.assertFalse(status["connected"])
        self.assertFalse(status["position_is_absolute"])
        self.assertEqual(status["stepper1_steps"], 0)
        self.assertEqual(status["stepper2_steps"], 0)

    def test_gpio_connection_requires_valid_access_key(self) -> None:
        request = urllib.request.Request(
            f"{self.base_url}/api/connect",
            data=b"{}",
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with patch.object(pi_server.gpio, "connect") as connect_gpio:
            with self.assertRaises(urllib.error.HTTPError) as response:
                urllib.request.urlopen(request)
            self.assertEqual(response.exception.code, 401)
            connect_gpio.assert_not_called()

            request.add_header("X-Arm-Token", "test-access-token-123456")
            with urllib.request.urlopen(request) as authorized_response:
                result = json.load(authorized_response)
            self.assertTrue(result["connected"])
            connect_gpio.assert_called_once()


if __name__ == "__main__":
    unittest.main()
