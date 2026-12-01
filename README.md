# IVI Robotic Arm Controller

This project contains Raspberry Pi Pico firmware and a browser-based controller
for a small robotic arm. The same browser interface can control either:

- a Pico over USB serial; or
- a Raspberry Pi 4 directly through its GPIO pins.

The Raspberry Pi setup below runs the web server and motor controller on the Pi.
Phones and computers on the same trusted Wi-Fi/LAN open the page hosted by the
Pi; they do not need project files or a local server.

## Raspberry Pi 4: install and run

### 1. Copy the project onto the Pi

Clone the project Git repository to `/home/pi/ivi_arm_test` so the service can
fetch updates from its configured remote and current branch. The Pi server
requires at least:

```text
app.js
index.html
styles.css
pi_server.py
ivi-arm.service
```

The included systemd service expects this exact project path; edit its
`WorkingDirectory`, `ExecStartPre`, `ExecStart`, and `ReadWritePaths` entries if
you install elsewhere. The service runs as `pi`, so that user must be able to
read the repository and fetch from its configured remote. For private
repositories, configure Git/SSH credentials for `pi` before enabling updates.

### 2. Wire the motors safely

Use one ULN2003 driver board for each 28BYJ-48 stepper. Connect the driver inputs
to these Raspberry Pi **BCM GPIO** pins:

| Actuator | ULN2003 / signal | BCM GPIO |
| --- | --- | --- |
| Stepper 1 (base) | IN1, IN2, IN3, IN4 | 5, 6, 13, 16 |
| Stepper 2 (elbow) | IN1, IN2, IN3, IN4 | 17, 18, 22, 23 |
| Servo | Signal | 12 |

BCM numbers are not the physical header pin numbers. Power the stepper motors
from a suitable external 5 V supply, not the Pi. Connect the motor supply ground
to Pi ground. Never connect motor windings directly to GPIO. Power the servo
from a suitable supply and share signal ground with the Pi. Verify your wiring
and keep the arm clear before enabling GPIO.

### 3. Install the GPIO library

On Raspberry Pi OS:

```bash
sudo apt update
sudo apt install -y git python3-lgpio
```

The server runs with `/usr/bin/python3`, which can import the OS-installed
`lgpio` package.

### 4. Set up persistent LAN access and start at boot

Create a persistent random access key, install the service, and start it:

```bash
sudo sh -c 'umask 077; printf "IVI_ARM_TOKEN=%s\n" "$(openssl rand -hex 32)" > /etc/ivi-arm.env'
sudo install -m 0644 /home/pi/ivi_arm_test/ivi-arm.service /etc/systemd/system/ivi-arm.service
sudo systemctl daemon-reload
sudo systemctl enable --now ivi-arm.service
```

Before each service start (including boot and restarts), it runs
`git pull --ff-only` in the project checkout. This updates the current branch
without creating a merge commit and keeps the browser files and server code in
sync. If the network is unavailable, the remote cannot be accessed, or local
changes prevent a fast-forward, the update failure is logged and the service
continues with the version already installed. Check update messages with
`sudo journalctl -u ivi-arm`. For this automatic update to work, `/home/pi/ivi_arm_test`
must be a Git clone with a valid remote and the `pi` user must have network
access and any required repository credentials.

The service starts the web server automatically after boot, restarts it if it
fails, and uses the same access key after every reboot. The key is stored in
`/etc/ivi-arm.env`, is not printed into the system journal, and is readable by
root only. The service puts `lgpio`'s temporary notification pipe in its
private `/tmp` directory, so GPIO setup does not need to create that file in the
project checkout. Display the key when you need to connect a client:

```bash
sudo cat /etc/ivi-arm.env
```

The server listens on port `8080`. Find the Pi's local address:

```bash
hostname -I
```

On a phone, tablet, or computer connected to the same Wi-Fi/LAN, browse to:

```text
http://<pi-ip-address>:8080/
```

For example, if the Pi's address is `10.22.36.83`, open
`http://10.22.36.83:8080/`. Enter the value after `IVI_ARM_TOKEN=` from
`/etc/ivi-arm.env` into the **Pi access key** field, then click **Connect Pi
GPIO**. The access key is held in that browser tab's memory and must be entered
again after reloading the page.

### 5. Check or manage the server

Run these commands over SSH:

```bash
sudo systemctl status ivi-arm
sudo journalctl -u ivi-arm
sudo systemctl restart ivi-arm
sudo systemctl stop ivi-arm
sudo systemctl start ivi-arm
```

To manually update the checkout, run `sudo -u pi git -C /home/pi/ivi_arm_test pull --ff-only`;
the service also attempts this automatically before it starts. When installing
this update on an existing Pi, copy the updated unit file into systemd and
reload it once so the startup update hook and writable checkout permission take
effect:

```bash
sudo install -m 0644 /home/pi/ivi_arm_test/ivi-arm.service /etc/systemd/system/ivi-arm.service
sudo systemctl daemon-reload
sudo systemctl restart ivi-arm.service
```

To change the access key, replace `/etc/ivi-arm.env` with a new key and restart
the service:

```bash
sudo sh -c 'umask 077; printf "IVI_ARM_TOKEN=%s\n" "$(openssl rand -hex 32)" > /etc/ivi-arm.env'
sudo systemctl restart ivi-arm
sudo cat /etc/ivi-arm.env
```

### Run manually instead of at boot

To try the server without installing the systemd service, run this from the
project directory on the Pi:

```bash
sudo apt install -y python3-lgpio
python3 pi_server.py --host 0.0.0.0
```

The server prints a temporary random access key for that run. Use the Pi's IP
and port `8080` as above, and leave the terminal running. `Ctrl+C` stops the
server. Use the systemd instructions for automatic startup and a persistent key.

## Network and safety notes

- LAN mode is intended only for a trusted local network. It uses unencrypted
  HTTP; the access key is not encrypted in transit.
- Do not forward port `8080` on your router or expose this service to the
  public internet.
- The server binds to localhost by default. The systemd service explicitly
  enables LAN listening with `--host 0.0.0.0`.
- GPIO outputs are initialized only after **Connect Pi GPIO**. Disconnecting or
  stopping the service releases the GPIO outputs.
- Stepper commands are relative and open-loop; the software cannot know the
  actual arm position after missed steps or manual movement. The position
  counter is a signed step estimate since startup, not an absolute position.
  Test with small jog counts and keep hands clear.
- STOP interrupts an in-progress stepper command and releases the stepper coils.
  It is a software stop, not a safety-rated emergency stop; keep a physical
  power disconnect accessible.
- The interface can draw a manually entered estimated pose and preview
  Cartesian X/Y joint angles. No home switches are installed, so homing,
  safety-verified limits, and Cartesian hardware movement remain unavailable.
  The configurable angle limits only filter previews and do not constrain
  physical motor commands.

## Pico USB serial and browser interface

For Pico use, build and flash `ivi_arm_firmware` using the Pico SDK, then serve
the browser files from the project directory:

```bash
python3 -m http.server 4173
```

Open `http://localhost:4173`, connect the Pico over USB, and select **Connect
Pico** in a Web Serial-compatible browser such as Chrome or Edge.

See [SERIAL_PROTOCOL.md](./SERIAL_PROTOCOL.md) for the serial command reference,
browser usage, Cartesian preview, GPIO mapping, and Pi service details.
