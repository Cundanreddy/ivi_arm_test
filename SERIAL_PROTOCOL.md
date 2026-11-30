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
| `SERVO <angle>` | Set the servo to an angle from 45 through 135 |
| `STEPPER1 <steps> <CW\|CCW>` | Rotate stepper 1 by 1 through 10000 half-steps |
| `STEPPER2 <steps> <CW\|CCW>` | Rotate stepper 2 by 1 through 10000 half-steps |
| `STOP` | Release both stepper coils |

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
open-loop, so step counts are relative and do not report an absolute arm
position. A stepper command runs synchronously, so the host should wait for its
response before sending the next command. `STOP` releases the stepper coils but
cannot interrupt a stepper command already in progress.

For manual use, connect with a USB serial terminal such as picocom, wait for
the `READY` line, and enter commands. For software, open the Pico's serial port,
wait for `READY IVI_ARM 1`, write a command ending in `\n`, and read one line
for its response. A typical host serial setting is 115200 baud; USB CDC does
not use the baud rate for its data transfer.

## Web control interface

The project includes a browser interface (`index.html`) that provides a servo
slider, CW/CCW stepper jog buttons, a stop control, and a serial command console.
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
and saves them in the browser. The current model assumes a planar two-link arm,
with a 0°–180° first joint and a theoretical 0°–360° elbow.

The **Cartesian target preview** calculates inverse-kinematics joint angles for
the selected elbow branch using the convention that the origin is the bottom
motor shaft, +X points right, and +Y points up. Optional stepper calibration
fields estimate half-step counts from the entered current joint angles and
half-steps per output-shaft revolution. These are previews only: no `MOVE X Y`
command exists in the firmware, and the browser does not send the estimated
stepper commands. Validate arm dimensions, homing/reference angles, direction,
step calibration, and mechanical limits before enabling hardware motion.
