#!/usr/bin/env python3
"""Serve the arm UI and control Raspberry Pi GPIO-connected actuators."""

from __future__ import annotations

import argparse
import hmac
import importlib
import json
import mimetypes
import os
import secrets
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlsplit


ROOT = Path(__file__).resolve().parent
STEPPER_PINS = {
    "STEPPER1": (5, 6, 13, 16),
    "STEPPER2": (17, 18, 22, 23),
}
SERVO_PIN = 12
STEPPER_DELAY_SECONDS = 0.003
MAX_STEPS = 10000
SERVO_MIN_ANGLE = 45
SERVO_MAX_ANGLE = 135
HALF_STEP_SEQUENCE = (
    (1, 0, 0, 0),
    (1, 1, 0, 0),
    (0, 1, 0, 0),
    (0, 1, 1, 0),
    (0, 0, 1, 0),
    (0, 0, 1, 1),
    (0, 0, 0, 1),
    (1, 0, 0, 1),
)


class GPIOController:
    """Owns GPIO output setup and actuator commands for one Pi process."""

    def __init__(self) -> None:
        self._lgpio: Any | None = None
        self._chip: int | None = None
        self._claimed_pins: list[int] = []
        self._phases = {"STEPPER1": 0, "STEPPER2": 0}
        self._position_steps = {"STEPPER1": 0, "STEPPER2": 0}
        self._gpio_lock = threading.RLock()
        self._stop_lock = threading.Lock()
        self._stop_generation = 0

    @property
    def connected(self) -> bool:
        return self._chip is not None

    def _check_result(self, result: int, operation: str) -> None:
        if result < 0:
            raise RuntimeError(f"{operation} failed with lgpio error {result}")

    def connect(self) -> None:
        with self._gpio_lock:
            if self.connected:
                return

            try:
                lgpio = importlib.import_module("lgpio")
            except ImportError as error:
                raise RuntimeError(
                    "The lgpio Python module is missing. Install it with "
                    "'sudo apt install python3-lgpio' on Raspberry Pi OS."
                ) from error

            chip = lgpio.gpiochip_open(0)
            if chip < 0:
                raise RuntimeError(f"Could not open GPIO chip 0 (lgpio error {chip})")

            self._lgpio = lgpio
            self._chip = chip
            self._claimed_pins = []
            try:
                pins = (*STEPPER_PINS["STEPPER1"], *STEPPER_PINS["STEPPER2"], SERVO_PIN)
                for pin in pins:
                    self._check_result(
                        lgpio.gpio_claim_output(chip, 0, pin, 0),
                        f"Claim BCM GPIO {pin}",
                    )
                    self._claimed_pins.append(pin)
                self._check_result(
                    lgpio.tx_pwm(chip, SERVO_PIN, 50, 0),
                    f"Initialize servo PWM on BCM GPIO {SERVO_PIN}",
                )
            except (OSError, RuntimeError, ValueError):
                self.disconnect()
                raise

    def disconnect(self) -> None:
        with self._gpio_lock:
            if self._chip is None or self._lgpio is None:
                return

            lgpio = self._lgpio
            chip = self._chip
            errors: list[str] = []
            try:
                self._check_result(
                    lgpio.tx_pwm(chip, SERVO_PIN, 50, 0),
                    f"Stop servo PWM on BCM GPIO {SERVO_PIN}",
                )
            except (OSError, RuntimeError, ValueError) as error:
                errors.append(str(error))

            for pin in self._claimed_pins:
                try:
                    self._check_result(
                        lgpio.gpio_write(chip, pin, 0),
                        f"Set BCM GPIO {pin} low",
                    )
                except (OSError, RuntimeError, ValueError) as error:
                    errors.append(str(error))
                try:
                    self._check_result(
                        lgpio.gpio_free(chip, pin),
                        f"Release BCM GPIO {pin}",
                    )
                except (OSError, RuntimeError, ValueError) as error:
                    errors.append(str(error))

            try:
                self._check_result(lgpio.gpiochip_close(chip), "Close GPIO chip")
            except (OSError, RuntimeError, ValueError) as error:
                errors.append(str(error))

            self._chip = None
            self._lgpio = None
            self._claimed_pins = []
            if errors:
                raise RuntimeError("GPIO cleanup error: " + "; ".join(errors))

    def _require_connected(self) -> tuple[Any, int]:
        if self._lgpio is None or self._chip is None:
            raise RuntimeError("Pi GPIO is not connected; click Connect Pi GPIO first.")
        return self._lgpio, self._chip

    def _release_stepper(self, motor: str) -> None:
        lgpio, chip = self._require_connected()
        for pin in STEPPER_PINS[motor]:
            self._check_result(lgpio.gpio_write(chip, pin, 0), f"Release BCM GPIO {pin}")

    def _release_all_steppers(self) -> None:
        errors: list[str] = []
        for motor in STEPPER_PINS:
            try:
                self._release_stepper(motor)
            except (OSError, RuntimeError, ValueError) as error:
                errors.append(str(error))
        if errors:
            raise RuntimeError("; ".join(errors))

    def request_stop(self) -> None:
        with self._stop_lock:
            self._stop_generation += 1

    def get_position_steps(self) -> dict[str, int]:
        with self._gpio_lock:
            return self._position_steps.copy()

    def move_stepper(self, motor: str, steps: int, direction: int) -> str:
        with self._stop_lock:
            stop_generation = self._stop_generation

        with self._gpio_lock:
            lgpio, chip = self._require_connected()
            steps_done = 0
            try:
                for _ in range(steps):
                    with self._stop_lock:
                        if self._stop_generation != stop_generation:
                            break
                    self._phases[motor] = (
                        self._phases[motor] + direction + len(HALF_STEP_SEQUENCE)
                    ) % len(HALF_STEP_SEQUENCE)
                    phase = HALF_STEP_SEQUENCE[self._phases[motor]]
                    for pin, level in zip(STEPPER_PINS[motor], phase, strict=True):
                        self._check_result(
                            lgpio.gpio_write(chip, pin, level),
                            f"Write BCM GPIO {pin}",
                        )
                    time.sleep(STEPPER_DELAY_SECONDS)
                    self._position_steps[motor] += direction
                    steps_done += 1
            finally:
                self._release_stepper(motor)
        direction_text = "CW" if direction > 0 else "CCW"
        with self._stop_lock:
            stopped = self._stop_generation != stop_generation
        if stopped:
            return (
                f"OK {motor} steps_done={steps_done} direction={direction_text} stopped=1"
            )
        return f"OK {motor} steps={steps_done} direction={direction_text}"

    def set_servo(self, angle: int) -> str:
        with self._gpio_lock:
            lgpio, chip = self._require_connected()
            pulse_us = 500 + angle * 2000 // 180
            duty_percent = pulse_us / 20000 * 100
            self._check_result(
                lgpio.tx_pwm(chip, SERVO_PIN, 50, duty_percent),
                f"Set servo PWM on BCM GPIO {SERVO_PIN}",
            )
        return f"OK SERVO angle={angle}"

    def execute_command(self, command: str) -> str:
        fields = command.split()
        if not fields:
            raise ValueError("ERR ARGUMENTS")

        operation = fields[0]
        if operation == "HELP":
            if len(fields) != 1:
                raise ValueError("ERR ARGUMENTS")
            return (
                "OK HELP SERVO <45..135>; "
                f"STEPPER1|STEPPER2 <1..{MAX_STEPS}> <CW|CCW>; STATUS; POSITION; STOP"
            )

        if operation == "STATUS":
            if len(fields) != 1:
                raise ValueError("ERR ARGUMENTS")
            return "OK STATUS READY"

        if operation == "STOP":
            if len(fields) != 1:
                raise ValueError("ERR ARGUMENTS")
            self.request_stop()
            with self._gpio_lock:
                self._release_all_steppers()
            return "OK STOP STEPPERS_RELEASED"

        if operation == "POSITION":
            if len(fields) != 1:
                raise ValueError("ERR ARGUMENTS")
            positions = self.get_position_steps()
            return (
                "OK POSITION "
                f"stepper1_steps={positions['STEPPER1']} "
                f"stepper2_steps={positions['STEPPER2']} reference=relative"
            )

        if operation == "SERVO":
            if len(fields) != 2:
                raise ValueError("ERR ARGUMENTS")
            try:
                angle = int(fields[1], 10)
            except ValueError as error:
                raise ValueError("ERR INVALID_NUMBER") from error
            if not SERVO_MIN_ANGLE <= angle <= SERVO_MAX_ANGLE:
                raise ValueError(
                    f"ERR SERVO_RANGE min={SERVO_MIN_ANGLE} max={SERVO_MAX_ANGLE}"
                )
            return self.set_servo(angle)

        if operation in STEPPER_PINS:
            if len(fields) != 3:
                raise ValueError("ERR ARGUMENTS")
            try:
                steps = int(fields[1], 10)
            except ValueError as error:
                raise ValueError("ERR INVALID_NUMBER") from error
            if not 1 <= steps <= MAX_STEPS:
                raise ValueError(f"ERR STEP_RANGE min=1 max={MAX_STEPS}")
            if fields[2] == "CW":
                direction = 1
            elif fields[2] == "CCW":
                direction = -1
            else:
                raise ValueError("ERR DIRECTION expected=CW|CCW")
            return self.move_stepper(operation, steps, direction)

        raise ValueError("ERR UNKNOWN_COMMAND")


gpio = GPIOController()


class ArmRequestHandler(BaseHTTPRequestHandler):
    server_version = "IVIArmPi/1.0"

    def _authorized(self) -> bool:
        expected = self.server.auth_token
        if expected is None:
            return True
        supplied = self.headers.get("X-Arm-Token", "")
        return hmac.compare_digest(supplied, expected)

    def _send_json(self, status: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> dict[str, Any]:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError as error:
            raise ValueError("Invalid Content-Length") from error
        if length < 1 or length > 4096:
            raise ValueError("Request body must be between 1 and 4096 bytes")
        try:
            payload = json.loads(self.rfile.read(length))
        except json.JSONDecodeError as error:
            raise ValueError("Request body must be valid JSON") from error
        if not isinstance(payload, dict):
            raise ValueError("Request JSON must be an object")
        return payload

    def do_GET(self) -> None:
        path = urlsplit(self.path).path
        if path == "/api/status":
            positions = gpio.get_position_steps()
            self._send_json(
                200,
                {
                    "mode": "pi_gpio",
                    "connected": gpio.connected,
                    "auth_required": self.server.auth_token is not None,
                    "position_is_absolute": False,
                    "stepper1_steps": positions["STEPPER1"],
                    "stepper2_steps": positions["STEPPER2"],
                },
            )
            return

        if path == "/":
            path = "/index.html"
        requested = (ROOT / unquote(path.lstrip("/"))).resolve()
        if not requested.is_relative_to(ROOT) or not requested.is_file():
            self.send_error(404, "Not found")
            return

        content_type = mimetypes.guess_type(requested.name)[0] or "application/octet-stream"
        body = requested.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", f"{content_type}; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self) -> None:
        path = urlsplit(self.path).path
        if path not in {"/api/connect", "/api/disconnect", "/api/command"}:
            self._send_json(404, {"error": "Not found"})
            return

        if not self._authorized():
            self._send_json(401, {"error": "Invalid or missing Pi access key"})
            return

        try:
            if path == "/api/connect":
                gpio.connect()
                self._send_json(200, {"connected": True, "message": "Pi GPIO ready"})
                return

            if path == "/api/disconnect":
                gpio.disconnect()
                self._send_json(200, {"connected": False, "message": "Pi GPIO released"})
                return

            payload = self._read_json()
            command = payload.get("command")
            if not isinstance(command, str) or len(command) > 128:
                raise ValueError("Command must be a string of at most 128 characters")
            response = gpio.execute_command(command)
            self._send_json(200, {"response": response})
        except ValueError as error:
            self._send_json(400, {"error": str(error)})
        except (OSError, RuntimeError) as error:
            self._send_json(500, {"error": str(error)})

    def log_message(self, format: str, *args: Any) -> None:
        print(f"{self.address_string()} - {format % args}")


class ArmHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    auth_token: str | None = None


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--host",
        default="127.0.0.1",
        help="bind address (use 0.0.0.0 for same-network access; default: localhost)",
    )
    parser.add_argument("--port", type=int, default=8080, help="HTTP port (default: 8080)")
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("--port must be between 1 and 65535")
    if args.host not in {"127.0.0.1", "::1", "localhost", "0.0.0.0"}:
        parser.error(
            "Use 0.0.0.0 for LAN access or a loopback address"
        )

    is_lan = args.host == "0.0.0.0"
    auth_token = os.environ.get("IVI_ARM_TOKEN")
    generated_token = is_lan and not auth_token
    if generated_token:
        auth_token = secrets.token_urlsafe(24)
    if auth_token is not None and len(auth_token) < 16:
        parser.error("IVI_ARM_TOKEN must be at least 16 characters")

    server = ArmHTTPServer((args.host, args.port), ArmRequestHandler)
    server.auth_token = auth_token
    print(f"IVI arm interface: http://{args.host}:{args.port}/")
    if is_lan:
        if generated_token:
            print("LAN access enabled. Enter this access key in the browser:")
            print(auth_token)
        else:
            print("LAN access enabled with the configured access key.")
        print("Use only on a trusted local network; this HTTP service is not encrypted.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping IVI arm server")
    finally:
        server.server_close()
        gpio.disconnect()


if __name__ == "__main__":
    main()
