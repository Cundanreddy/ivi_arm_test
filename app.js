const connectButton = document.querySelector('#connectButton');
const connectionStatus = document.querySelector('#connectionStatus');
const connectionText = document.querySelector('#connectionText');
const piAccessKeyWrap = document.querySelector('#piAccessKeyWrap');
const piAccessKey = document.querySelector('#piAccessKey');
const servoSlider = document.querySelector('#servoSlider');
const servoValue = document.querySelector('#servoValue');
const servoApply = document.querySelector('#servoApply');
const jogSteps = document.querySelector('#jogSteps');
const stopButton = document.querySelector('#stopButton');
const serialLog = document.querySelector('#serialLog');
const clearLog = document.querySelector('#clearLog');
const commandForm = document.querySelector('#commandForm');
const commandInput = document.querySelector('#commandInput');
const link1Length = document.querySelector('#link1Length');
const link2Length = document.querySelector('#link2Length');
const geometryStatus = document.querySelector('#geometryStatus');
const geometryNote = document.querySelector('#geometryNote');
const targetX = document.querySelector('#targetX');
const targetY = document.querySelector('#targetY');
const elbowBranch = document.querySelector('#elbowBranch');
const previewTarget = document.querySelector('#previewTarget');
const targetStatus = document.querySelector('#targetStatus');
const targetResult = document.querySelector('#targetResult');
const stepsPerRev1 = document.querySelector('#stepsPerRev1');
const stepsPerRev2 = document.querySelector('#stepsPerRev2');
const currentAngle1 = document.querySelector('#currentAngle1');
const currentAngle2 = document.querySelector('#currentAngle2');
const direction1 = document.querySelector('#direction1');
const direction2 = document.querySelector('#direction2');

let port = null;
let reader = null;
let writer = null;
let receiveBuffer = '';
let piBackend = false;
let piConnected = false;
let piAuthRequired = false;

const ARM_MODEL = {
  links: {
    baseToElbowMm: null,
    elbowToToolMm: null,
  },
  joint1RangeDeg: { min: 0, max: 180 },
  elbowRangeDeg: { min: 0, max: 360 },
  elbowSafetyLimitMeasured: false,
};

function loadArmLengths() {
  try {
    const saved = JSON.parse(localStorage.getItem('iviArmLengths') || '{}');
    for (const [input, key] of [
      [link1Length, 'baseToElbowMm'],
      [link2Length, 'elbowToToolMm'],
    ]) {
      const length = Number(saved[key]);
      if (Number.isFinite(length) && length > 0) {
        ARM_MODEL.links[key] = length;
        input.value = String(length);
      }
    }
  } catch (error) {
    addLog(`Could not load saved arm lengths: ${error.message}`, 'error');
  }
  updateArmGeometry();
}

function updateArmGeometry() {
  const firstLength = Number(link1Length.value);
  const secondLength = Number(link2Length.value);
  ARM_MODEL.links.baseToElbowMm =
    Number.isFinite(firstLength) && firstLength > 0 ? firstLength : null;
  ARM_MODEL.links.elbowToToolMm =
    Number.isFinite(secondLength) && secondLength > 0 ? secondLength : null;

  geometryStatus.textContent =
    ARM_MODEL.links.baseToElbowMm && ARM_MODEL.links.elbowToToolMm
      ? 'Lengths set'
      : 'Not measured';

  const lengthsSet =
    ARM_MODEL.links.baseToElbowMm !== null &&
    ARM_MODEL.links.elbowToToolMm !== null;
  geometryNote.textContent = lengthsSet
    ? 'Test model ready. The Cartesian calculator previews joint angles and optional step estimates; it does not send movement commands.'
    : 'Enter both link lengths to preview Cartesian target joint angles.';

  try {
    localStorage.setItem(
      'iviArmLengths',
      JSON.stringify(ARM_MODEL.links),
    );
  } catch (error) {
    addLog(`Could not save arm lengths: ${error.message}`, 'error');
  }
  updateTargetPreview();
}

function formatDegrees(radians) {
  return `${(radians * 180 / Math.PI).toFixed(2)}°`;
}

function shortestAngleDelta(targetDegrees, currentDegrees) {
  return ((targetDegrees - currentDegrees + 540) % 360) - 180;
}

function motorStepEstimate(deltaDegrees, stepsPerRevolution, directionSign) {
  const signedSteps = Math.round(
    deltaDegrees * stepsPerRevolution / 360 * directionSign,
  );
  return {
    steps: Math.abs(signedSteps),
    direction: signedSteps >= 0 ? 'CW' : 'CCW',
  };
}

function updateTargetPreview() {
  const x = Number(targetX.value);
  const y = Number(targetY.value);
  const firstLength = ARM_MODEL.links.baseToElbowMm;
  const secondLength = ARM_MODEL.links.elbowToToolMm;

  if (
    firstLength === null ||
    secondLength === null ||
    targetX.value === '' ||
    targetY.value === '' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y)
  ) {
    targetStatus.textContent = 'Model incomplete';
    targetResult.textContent =
      'Enter both link lengths and an X/Y target to calculate joint angles.';
    return;
  }

  const radiusSquared = x * x + y * y;
  const radius = Math.sqrt(radiusSquared);
  const minReach = Math.abs(firstLength - secondLength);
  const maxReach = firstLength + secondLength;
  const cosineElbow =
    (radiusSquared - firstLength ** 2 - secondLength ** 2) /
    (2 * firstLength * secondLength);

  if (cosineElbow < -1 - 1e-10 || cosineElbow > 1 + 1e-10) {
    targetStatus.textContent = 'Unreachable';
    targetResult.textContent =
      `Target radius is ${radius.toFixed(2)} mm. This link pair can reach radii from ${minReach.toFixed(2)} to ${maxReach.toFixed(2)} mm.`;
    return;
  }

  const elbowRadians =
    Number(elbowBranch.value) * Math.acos(Math.max(-1, Math.min(1, cosineElbow)));
  const shoulderRadians =
    Math.atan2(y, x) -
    Math.atan2(
      secondLength * Math.sin(elbowRadians),
      firstLength + secondLength * Math.cos(elbowRadians),
    );
  let shoulderDegrees = shoulderRadians * 180 / Math.PI;
  if (shoulderDegrees < 0 && shoulderDegrees > -1e-9) shoulderDegrees = 0;
  if (shoulderDegrees > 180 && shoulderDegrees < 180 + 1e-9) shoulderDegrees = 180;

  if (shoulderDegrees < 0 || shoulderDegrees > 180) {
    targetStatus.textContent = 'Outside joint range';
    targetResult.textContent =
      `This branch requires Stepper 1 at ${shoulderDegrees.toFixed(2)}°, outside the configured 0°–180° joint range. Try the other elbow solution.`;
    return;
  }

  const elbowDegrees = ((elbowRadians * 180 / Math.PI) + 360) % 360;
  const lines = [
    `Target (${x.toFixed(2)}, ${y.toFixed(2)}) mm`,
    `Stepper 1 (bottom joint): ${shoulderDegrees.toFixed(2)}° from +X`,
    `Stepper 2 (elbow, relative): ${elbowDegrees.toFixed(2)}°`,
  ];

  const calibration = [
    {
      label: 'STEPPER1',
      stepsPerRev: Number(stepsPerRev1.value),
      currentAngle: Number(currentAngle1.value),
      currentText: currentAngle1.value,
      targetAngle: shoulderDegrees,
      directionSign: Number(direction1.value),
    },
    {
      label: 'STEPPER2',
      stepsPerRev: Number(stepsPerRev2.value),
      currentAngle: Number(currentAngle2.value),
      currentText: currentAngle2.value,
      targetAngle: elbowDegrees,
      directionSign: Number(direction2.value),
    },
  ];

  const calibrationReady = calibration.every(motor =>
    Number.isInteger(motor.stepsPerRev) &&
    motor.stepsPerRev > 0 &&
    motor.currentText !== '' &&
    Number.isFinite(motor.currentAngle),
  );

  if (calibrationReady) {
    for (const motor of calibration) {
      const delta = motor.label === 'STEPPER1'
        ? motor.targetAngle - motor.currentAngle
        : shortestAngleDelta(motor.targetAngle, motor.currentAngle);
      const estimate = motorStepEstimate(
        delta,
        motor.stepsPerRev,
        motor.directionSign,
      );
      lines.push(
        `${motor.label} estimate: ${estimate.steps} half-steps ${estimate.direction}`,
      );
    }
    lines.push('Estimate only; no motor command was sent.');
  } else {
    lines.push('Enter both motors’ calibration and current angles to estimate step commands.');
    lines.push('Preview only; Cartesian target commands are not sent to hardware.');
  }

  targetStatus.textContent = 'Reachable preview';
  targetResult.textContent = lines.join('\n');
}

function addLog(text, kind = 'received') {
  const line = document.createElement('p');
  line.className = `log-line ${kind}`;
  line.textContent = text;
  serialLog.append(line);
  serialLog.scrollTop = serialLog.scrollHeight;
}

function setConnected(connected) {
  connectionStatus.className = `status-dot ${connected ? 'connected' : 'disconnected'}`;
  connectionText.textContent = piBackend
    ? connected ? 'Pi GPIO connected' : 'Pi GPIO disconnected'
    : connected ? 'Pico connected' : 'Disconnected';
  connectButton.textContent = piBackend
    ? connected ? 'Disconnect GPIO' : 'Connect Pi GPIO'
    : connected ? 'Disconnect' : 'Connect Pico';
  connectButton.disabled =
    piBackend && piAuthRequired && !connected && piAccessKey.value.length === 0;
  servoApply.disabled = !connected;
  stopButton.disabled = !connected;
  document.querySelectorAll('.jog').forEach(button => {
    button.disabled = !connected;
  });
}

async function piRequest(path, payload) {
  const options = payload === undefined
    ? { headers: {} }
    : {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      };
  if (piAuthRequired) {
    options.headers['X-Arm-Token'] = piAccessKey.value;
  }
  const response = await fetch(path, options);
  const result = await response.json();
  if (!response.ok) {
    throw new Error(result.error || `Pi controller request failed (${response.status})`);
  }
  return result;
}

async function detectPiBackend() {
  try {
    const response = await fetch('/api/status');
    if (response.status === 404) return;
    if (!response.ok) {
      throw new Error(`Pi controller status failed (${response.status})`);
    }
    const status = await response.json();
    if (status.mode !== 'pi_gpio') return;
    piBackend = true;
    piAuthRequired = Boolean(status.auth_required);
    piAccessKeyWrap.hidden = !piAuthRequired;
    piConnected = Boolean(status.connected);
    setConnected(piConnected);
    addLog('Raspberry Pi GPIO controller detected.', 'received');
  } catch (error) {
    addLog(`Could not check for the Pi GPIO controller: ${error.message}`, 'error');
  }
}

async function readSerial() {
  const decoder = new TextDecoder();

  while (port && port.readable) {
    reader = port.readable.getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;

        receiveBuffer += decoder.decode(value, { stream: true });
        let newlineIndex;
        while ((newlineIndex = receiveBuffer.indexOf('\n')) !== -1) {
          const line = receiveBuffer.slice(0, newlineIndex).replace(/\r$/, '');
          receiveBuffer = receiveBuffer.slice(newlineIndex + 1);
          if (line) addLog(line);
        }
      }
    } catch (error) {
      addLog(`Read error: ${error.message}`, 'error');
    } finally {
      reader.releaseLock();
      reader = null;
    }
  }
}

async function sendCommand(command) {
  if (piBackend) {
    if (!piConnected) {
      addLog('Connect Pi GPIO before sending commands.', 'error');
      return;
    }
    try {
      addLog(`→ ${command}`, 'sent');
      const result = await piRequest('/api/command', { command });
      addLog(result.response, result.response.startsWith('ERR') ? 'error' : 'received');
    } catch (error) {
      addLog(error.message, 'error');
    }
    return;
  }

  if (!port || !port.writable) {
    addLog('Connect to the Pico first.', 'error');
    return;
  }

  if (!writer) writer = port.writable.getWriter();
  const encoder = new TextEncoder();
  await writer.write(encoder.encode(`${command}\n`));
  addLog(`→ ${command}`, 'sent');
}

async function connect() {
  if (piBackend) {
    try {
      if (piConnected) {
        await piRequest('/api/disconnect', {});
        piConnected = false;
        setConnected(false);
        addLog('Pi GPIO released.', 'received');
      } else {
        await piRequest('/api/connect', {});
        piConnected = true;
        setConnected(true);
        addLog('Pi GPIO connected. Motors remain unpowered until commanded.', 'received');
      }
    } catch (error) {
      addLog(`Pi GPIO error: ${error.message}`, 'error');
    }
    return;
  }

  if (!('serial' in navigator)) {
    addLog('Web Serial is unavailable. Use Chrome or Edge over HTTPS or localhost.', 'error');
    return;
  }

  if (port) {
    await disconnect();
    return;
  }

  try {
    port = await navigator.serial.requestPort();
    await port.open({ baudRate: 115200 });
    setConnected(true);
    addLog('Connected to Pico.', 'received');
    readSerial();
  } catch (error) {
    if (error.name !== 'NotFoundError') {
      const message = error.message?.includes('Failed to open serial port')
        ? 'Could not open the Pico serial port. Check that no other app (serial terminal or ModemManager) is using it, then grant the browser user access to /dev/ttyACM0.'
        : `Connection error: ${error.message}`;
      addLog(message, 'error');
    }
    port = null;
    setConnected(false);
  }
}

async function disconnect() {
  if (piBackend) {
    await piRequest('/api/disconnect', {});
    piConnected = false;
    setConnected(false);
    addLog('Pi GPIO released.', 'received');
    return;
  }

  if (writer) {
    writer.releaseLock();
    writer = null;
  }
  if (reader) {
    await reader.cancel();
  }
  if (port) {
    await port.close();
  }
  port = null;
  receiveBuffer = '';
  setConnected(false);
  addLog('Disconnected.', 'received');
}

connectButton.addEventListener('click', connect);
piAccessKey.addEventListener('input', () => setConnected(piConnected));

servoSlider.addEventListener('input', () => {
  servoValue.textContent = `${servoSlider.value}°`;
});

servoApply.addEventListener('click', () => {
  sendCommand(`SERVO ${servoSlider.value}`).catch(error => {
    addLog(error.message, 'error');
  });
});

document.querySelectorAll('.jog').forEach(button => {
  button.addEventListener('click', () => {
    const steps = Number(jogSteps.value);
    if (!Number.isInteger(steps) || steps < 1 || steps > 10000) {
      addLog('Steps must be an integer from 1 through 10000.', 'error');
      return;
    }

    sendCommand(`${button.dataset.motor} ${steps} ${button.dataset.direction}`).catch(error => {
      addLog(error.message, 'error');
    });
  });
});

stopButton.addEventListener('click', () => {
  sendCommand('STOP').catch(error => addLog(error.message, 'error'));
});

commandForm.addEventListener('submit', event => {
  event.preventDefault();
  const command = commandInput.value.trim().toUpperCase();
  if (!command) return;

  sendCommand(command).catch(error => addLog(error.message, 'error'));
  commandInput.value = '';
});

clearLog.addEventListener('click', () => {
  serialLog.replaceChildren();
});

link1Length.addEventListener('input', updateArmGeometry);
link2Length.addEventListener('input', updateArmGeometry);
for (const input of [
  targetX,
  targetY,
  elbowBranch,
  stepsPerRev1,
  stepsPerRev2,
  currentAngle1,
  currentAngle2,
  direction1,
  direction2,
]) {
  input.addEventListener('input', updateTargetPreview);
  input.addEventListener('change', updateTargetPreview);
}
previewTarget.addEventListener('click', updateTargetPreview);

loadArmLengths();
setConnected(false);
detectPiBackend();
