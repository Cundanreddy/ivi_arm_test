# USB serial control protocol

The Pico exposes a USB CDC serial interface. Host software sends one ASCII
command per line and reads one response line at a time. Commands use uppercase
names and are separated by spaces. The firmware does not echo input or print
interactive prompts, so responses can be parsed without terminal-specific
handling.

When a host opens the serial connection, the firmware sends:

```text
READY IVI_ARM 1
```

Send a command followed by a newline (`\n`). The firmware responds with `OK`
after a command has completed or `ERR` if it rejected the command:

| Command | Result |
| --- | --- |
| `HELP` | `OK HELP ...` with the supported commands and limits |
| `STATUS` | `OK STATUS READY` |
| `POSITION` | Signed relative step counts since controller startup |
| `SERVO <angle>` | Set the servo to an angle from 45 through 135 |
| `STEPPER1 <steps> <CW\|CCW>` | Rotate stepper 1 by 1 through 10000 half-steps |
| `STEPPER2 <steps> <CW\|CCW>` | Rotate stepper 2 by 1 through 10000 half-steps |
| `STOP` | Interrupt an active stepper move and release both stepper coils |

Example request and response:

```text
SERVO 90
OK SERVO angle=90
STEPPER1 200 CW
OK STEPPER1 steps=200 direction=CW
```

Error responses have a stable code, for example `ERR SERVO_RANGE min=45
max=135`, `ERR DIRECTION expected=CW|CCW`, or `ERR UNKNOWN_COMMAND`. Parse the
first token (`OK` or `ERR`) and then the response code; do not rely on free-form
terminal text. Commands with missing or extra arguments return
`ERR ARGUMENTS`.

Servo output is held low and PWM is disabled at startup; the servo only receives
position pulses after a valid `SERVO <angle>` command. Stepper movement is
open-loop. `POSITION` reports signed counts of steps commanded since firmware
startup; it is not an absolute position and cannot account for missed steps or
manual movement.

A stepper command runs synchronously. The firmware checks incoming USB commands
between steps, so `STOP` interrupts the current move and releases both motors.
The host receives `OK STOP STEPPERS_RELEASED` and then the interrupted move's
response, for example `OK STEPPER1 steps_done=25 direction=CW stopped=1`.
Other commands received during a move are rejected with `ERR BUSY`. This is a
software stop, not a safety-rated emergency stop.

For manual use, connect with a USB serial terminal such as picocom, wait for
the `READY` line, and enter commands. For software, open the Pico's serial port,
wait for `READY IVI_ARM 1`, write a command ending in `\n`, and read one line
for its response. A typical host serial setting is 115200 baud; USB CDC does
not use the baud rate for its data transfer.

## Web control interface

The project includes a browser interface (`index.html`) that provides a servo
slider, CW/CCW stepper jog buttons, a stop control, an estimated pose diagram,
and a serial command console.
Serve the project over localhost, for example:

```text
python3 -m http.server 4173
```

Open `http://localhost:4173`, use a Web Serial-compatible browser such as Chrome
or Edge, and select **Connect Pico**. Grant the browser permission to access the
Pico's USB serial port. The jog controls send relative step commands, so the
interface cannot report absolute X/Y coordinates; use the serial console to send
manual protocol commands when needed.

The **Link lengths** panel accepts the two pivot-to-pivot lengths in millimetres
and saves them in the browser. The **Cartesian target preview** shows the
requested target on the arm diagram and checks the chosen solution against
editable preview joint limits. Enter current joint angles in **Optional stepper
preview calibration** to draw the estimated current pose. Position telemetry
shows relative step counts since startup; neither those counts nor manually
entered angles are homed or guaranteed to match the physical arm. Preview
limits are not enforced by firmware or GPIO.

The **Cartesian target preview** calculates inverse-kinematics joint angles for
the selected elbow branch using the convention that the origin is the bottom
motor shaft, +X points right, and +Y points up. Optional stepper calibration
fields estimate half-step counts from the entered current joint angles and
half-steps per output-shaft revolution. These are previews only: no `MOVE X Y`
command exists in the firmware, and the browser does not send the estimated
stepper commands. Since no home or limit switches are installed, homing,
hardware Cartesian motion, and safety-verified limits remain disabled.

## Raspberry Pi 4 GPIO controller

The same web interface can run directly on a Raspberry Pi 4 and operate the
motors through ULN2003 driver boards, without a Pico. By default, the server
binds to localhost only; run the page in a browser on the Pi:

```bash
sudo apt update
sudo apt install python3-lgpio
python3 pi_server.py
```

Open `http://127.0.0.1:8080` on the Pi and choose **Connect Pi GPIO**. The
default BCM GPIO mapping is:

| Actuator | Pi BCM GPIO pins |
| --- | --- |
| Stepper 1 (base), ULN2003 IN1–IN4 | 5, 6, 13, 16 |
| Stepper 2 (elbow), ULN2003 IN1–IN4 | 17, 18, 22, 23 |
| Servo signal | 12 |

Use one ULN2003 board per 28BYJ-48. Power the motors from a suitable external
5 V supply, not the Pi; connect the supply ground to Pi ground. Do not connect
motor windings directly to GPIO. Power a servo from a suitable separate supply
and connect its signal and ground appropriately. GPIO pin numbers above use
the BCM scheme, not physical header pin numbers. Confirm wiring before
connecting GPIO and keep the arm clear while testing.

To use the interface from another device on the same trusted Wi-Fi/LAN, run
the server with a LAN bind address:

```bash
python3 pi_server.py --host 0.0.0.0
```

The server prints a random access key at startup. Enter that key in the
**Pi access key** field on the remote browser, then click **Connect Pi GPIO**.
Find the Pi's LAN IP with `hostname -I` and browse to
`http://<pi-ip-address>:8080/`. The key is required for every GPIO-control API
request and stays in the browser's memory only; restart the server to rotate a
generated key. You may set a stable key before startup with
`export IVI_ARM_TOKEN='your-long-random-key'`. Use a key of at least 16
characters.

The LAN mode uses HTTP, so only use it on a trusted network; the key is not
encrypted in transit. Do not forward port 8080 from your router or expose this
service to the public internet. The server remains localhost-only unless
`--host 0.0.0.0` is explicitly selected. GPIO control requires `lgpio`. If
device permissions prevent access, add the Pi user to the `gpio` group if that
group owns `/dev/gpiochip0`, then log out and back in. The server initializes
GPIO only after **Connect Pi GPIO** and releases the outputs on disconnect or
shutdown.

### Start the LAN server automatically at boot

The project includes `ivi-arm.service` for Raspberry Pi OS when the project is
installed at `/home/pi/ivi_arm_test` and the login user is `pi`. From the Pi,
create a persistent random access key in a root-readable environment file,
install the service unit, and enable it:

```bash
sudo sh -c 'umask 077; printf "IVI_ARM_TOKEN=%s\n" "$(openssl rand -hex 32)" > /etc/ivi-arm.env'
sudo install -m 0644 /home/pi/ivi_arm_test/ivi-arm.service /etc/systemd/system/ivi-arm.service
sudo systemctl daemon-reload
sudo systemctl enable --now ivi-arm.service
```

The service runs `git pull --ff-only` from the checkout's current branch before
each start, including boot and restarts. This updates the server and matching
browser files without creating a merge commit. The project directory must be a
Git clone with a valid remote; the `pi` user needs network access and any
credentials required by that remote. If the update cannot run or fast-forward,
the failure is logged and the currently installed version is started instead.
Review update messages with `sudo journalctl -u ivi-arm`. The service unit gives
the project directory write access for Git while keeping the rest of the system
read-only.

The access key remains the same across Pi restarts and is not printed in the
service log. Read it when needed with
`sudo cat /etc/ivi-arm.env`. The service starts at boot and restarts if the
server exits unexpectedly. Check it with `sudo systemctl status ivi-arm` and
view logs with `sudo journalctl -u ivi-arm`. After changing project files,
restart it with `sudo systemctl restart ivi-arm`; the service attempts a
fast-forward update before launching. When upgrading an already-installed
service to this update behavior, install the new unit file and reload systemd:

```bash
sudo install -m 0644 /home/pi/ivi_arm_test/ivi-arm.service /etc/systemd/system/ivi-arm.service
sudo systemctl daemon-reload
sudo systemctl restart ivi-arm.service
```

The Pi backend implements `SERVO`, `STEPPER1`, `STEPPER2`, `STOP`, `STATUS`,
`POSITION`, and `HELP`. Stepper movement is relative and open-loop;
`POSITION` reports software step counts since the server started, not an
absolute position. `STOP` interrupts an active step command and releases the
stepper coils. It is not a safety-rated emergency stop. Cartesian target
preview remains a calculation only and does not command the motors.

For a complete first-time Pi installation, wiring table, boot setup, and
troubleshooting commands, see [README.md](./README.md).
