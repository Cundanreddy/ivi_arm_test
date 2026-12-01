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
const joint1RangeLabel = document.querySelector('#joint1RangeLabel');
const joint2RangeLabel = document.querySelector('#joint2RangeLabel');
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
const joint1Min = document.querySelector('#joint1Min');
const joint1Max = document.querySelector('#joint1Max');
const joint2Min = document.querySelector('#joint2Min');
const joint2Max = document.querySelector('#joint2Max');
const positionTelemetry = document.querySelector('#positionTelemetry');
const armLink1 = document.querySelector('#armLink1');
const armLink2 = document.querySelector('#armLink2');
const armElbowJoint = document.querySelector('#armElbowJoint');
const armTool = document.querySelector('#armTool');
const armPreviewLabel = document.querySelector('#armPreviewLabel');
const targetMarker = document.querySelector('#targetMarker');

let port = null;
let reader = null;
let writer = null;
let receiveBuffer = '';
let piBackend = false;
let piConnected = false;
let piAuthRequired = false;
let targetPose = null;

const ARM_MODEL = {
  links: {
    baseToElbowMm: null,
    elbowToToolMm: null,
  },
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
    ? 'Model ready. The arm diagram and Cartesian calculator are previews only; neither sends movement commands.'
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

function getJointLimits() {
  const limits = {
    joint1Min: Number(joint1Min.value),
    joint1Max: Number(joint1Max.value),
    joint2Min: Number(joint2Min.value),
    joint2Max: Number(joint2Max.value),
  };
  if (
    [joint1Min, joint1Max, joint2Min, joint2Max].some(input => input.value === '') ||
    !Object.values(limits).every(Number.isFinite) ||
    limits.joint1Min >= limits.joint1Max ||
    limits.joint2Min >= limits.joint2Max
  ) {
    return null;
  }
  return limits;
}

function renderArmPreview() {
  const firstLength = ARM_MODEL.links.baseToElbowMm;
  const secondLength = ARM_MODEL.links.elbowToToolMm;
  const baseX = 250;
  const baseY = 180;
  targetMarker.setAttribute('visibility', targetPose ? 'visible' : 'hidden');
  armLink1.setAttribute('x1', String(baseX));
  armLink1.setAttribute('y1', String(baseY));
  armLink1.setAttribute('x2', String(baseX));
  armLink1.setAttribute('y2', String(baseY));
  armLink2.setAttribute('x1', String(baseX));
  armLink2.setAttribute('y1', String(baseY));
  armLink2.setAttribute('x2', String(baseX));
  armLink2.setAttribute('y2', String(baseY));
  armElbowJoint.setAttribute('cx', String(baseX));
  armElbowJoint.setAttribute('cy', String(baseY));
  armTool.setAttribute('cx', String(baseX));
  armTool.setAttribute('cy', String(baseY));

  if (firstLength === null || secondLength === null) {
    armPreviewLabel.textContent = 'Enter measured link lengths to preview the arm';
    return;
  }

  const angle1 = Number(currentAngle1.value);
  const angle2 = Number(currentAngle2.value);
  if (
    currentAngle1.value === '' ||
    currentAngle2.value === '' ||
    !Number.isFinite(angle1) ||
    !Number.isFinite(angle2)
  ) {
    armPreviewLabel.textContent = 'Enter both current joint angles to preview the pose';
    return;
  }

  const scale = 160 / (firstLength + secondLength);
  const shoulderRadians = angle1 * Math.PI / 180;
  const elbowRadians = (angle1 + angle2) * Math.PI / 180;
  const elbowX = baseX + firstLength * scale * Math.cos(shoulderRadians);
  const elbowY = baseY - firstLength * scale * Math.sin(shoulderRadians);
  const toolX = elbowX + secondLength * scale * Math.cos(elbowRadians);
  const toolY = elbowY - secondLength * scale * Math.sin(elbowRadians);

  armLink1.setAttribute('x2', elbowX.toFixed(2));
  armLink1.setAttribute('y2', elbowY.toFixed(2));
  armLink2.setAttribute('x1', elbowX.toFixed(2));
  armLink2.setAttribute('y1', elbowY.toFixed(2));
  armLink2.setAttribute('x2', toolX.toFixed(2));
  armLink2.setAttribute('y2', toolY.toFixed(2));
  armElbowJoint.setAttribute('cx', elbowX.toFixed(2));
  armElbowJoint.setAttribute('cy', elbowY.toFixed(2));
  armTool.setAttribute('cx', toolX.toFixed(2));
  armTool.setAttribute('cy', toolY.toFixed(2));

  if (targetPose) {
    targetMarker.setAttribute('cx', (baseX + targetPose.x * scale).toFixed(2));
    targetMarker.setAttribute('cy', (baseY - targetPose.y * scale).toFixed(2));
  }
  const limits = getJointLimits();
  const outsideLimits = limits === null ||
    angle1 < limits.joint1Min ||
    angle1 > limits.joint1Max ||
    angle2 < limits.joint2Min ||
    angle2 > limits.joint2Max;
  armPreviewLabel.textContent =
    `Estimated pose: base ${angle1.toFixed(1)}°, elbow ${angle2.toFixed(1)}°` +
    `${outsideLimits ? ' (outside preview limits)' : ''} (not homed)`;
}

function formatDegrees(radians) {
  return `${(radians * 180 / Math.PI).toFixed(2)}°`;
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
  targetPose = null;
  renderArmPreview();
  joint1RangeLabel.textContent = `${joint1Min.value || '—'}°–${joint1Max.value || '—'}°`;
  joint2RangeLabel.textContent = `${joint2Min.value || '—'}°–${joint2Max.value || '—'}°`;
  const x = Number(targetX.value);
  const y = Number(targetY.value);
  const firstLength = ARM_MODEL.links.baseToElbowMm;
  const secondLength = ARM_MODEL.links.elbowToToolMm;
  const limits = getJointLimits();

  if (limits === null) {
    targetStatus.textContent = 'Invalid joint limits';
    targetResult.textContent = 'Each minimum angle must be less than its maximum.';
    return;
  }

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

  if (
    shoulderDegrees < limits.joint1Min ||
    shoulderDegrees > limits.joint1Max
  ) {
    targetStatus.textContent = 'Outside joint range';
    targetResult.textContent =
      `This branch requires Stepper 1 at ${shoulderDegrees.toFixed(2)}°, outside the preview range ${limits.joint1Min}°–${limits.joint1Max}°. Try the other elbow solution.`;
    return;
  }

  const elbowDegrees = ((elbowRadians * 180 / Math.PI) + 360) % 360;
  if (elbowDegrees < limits.joint2Min || elbowDegrees > limits.joint2Max) {
    targetStatus.textContent = 'Outside joint range';
    targetResult.textContent =
      `This branch requires Stepper 2 at ${elbowDegrees.toFixed(2)}°, outside the preview range ${limits.joint2Min}°–${limits.joint2Max}°. Try the other elbow solution.`;
    return;
  }
  targetPose = { x, y };
  renderArmPreview();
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
      minAngle: limits.joint1Min,
      maxAngle: limits.joint1Max,
      targetAngle: shoulderDegrees,
      directionSign: Number(direction1.value),
    },
    {
      label: 'STEPPER2',
      stepsPerRev: Number(stepsPerRev2.value),
      currentAngle: Number(currentAngle2.value),
      currentText: currentAngle2.value,
      minAngle: limits.joint2Min,
      maxAngle: limits.joint2Max,
      targetAngle: elbowDegrees,
      directionSign: Number(direction2.value),
    },
  ];

  const calibrationReady = calibration.every(motor =>
    Number.isInteger(motor.stepsPerRev) &&
    motor.stepsPerRev > 0 &&
    motor.currentText !== '' &&
    Number.isFinite(motor.currentAngle) &&
    motor.currentAngle >= motor.minAngle &&
    motor.currentAngle <= motor.maxAngle,
  );

  if (calibrationReady) {
    for (const motor of calibration) {
      const delta = motor.targetAngle - motor.currentAngle;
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
    const currentAnglesOutsideLimits = calibration.some(motor =>
      motor.currentText !== '' &&
      Number.isFinite(motor.currentAngle) &&
      (motor.currentAngle < motor.minAngle || motor.currentAngle > motor.maxAngle),
    );
    if (currentAnglesOutsideLimits) {
      lines.push('A current angle is outside the configured preview limits; step estimates are omitted.');
    } else {
      lines.push('Enter both motors’ calibration and current angles to estimate step commands.');
    }
    lines.push('Preview only; Cartesian target commands are not sent to hardware.');
  }

  targetStatus.textContent = 'Reachable preview only';
  targetResult.textContent = `${lines.join('\n')}\nNo hardware movement command was sent.`;
}

function updatePositionTelemetry(stepper1Steps, stepper2Steps) {
  positionTelemetry.textContent =
    `Relative step counts since controller start: Stepper 1 ${stepper1Steps}, ` +
    `Stepper 2 ${stepper2Steps}. Not homed; not an absolute arm position.`;
}

function readPositionLine(line) {
  const match = line.match(
    /^OK POSITION stepper1_steps=(-?\d+) stepper2_steps=(-?\d+) reference=relative$/,
  );
  if (match) updatePositionTelemetry(match[1], match[2]);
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
    if (Number.isInteger(status.stepper1_steps) && Number.isInteger(status.stepper2_steps)) {
      updatePositionTelemetry(status.stepper1_steps, status.stepper2_steps);
    }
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
          if (line) {
            addLog(line);
            readPositionLine(line);
            if (line.startsWith('OK STEPPER')) {
              sendCommand('POSITION').catch(error => addLog(error.message, 'error'));
            }
          }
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
        await refreshPiPosition();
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
    sendCommand('POSITION').catch(error => addLog(error.message, 'error'));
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
  joint1Min,
  joint1Max,
  joint2Min,
  joint2Max,
]) {
  input.addEventListener('input', updateTargetPreview);
  input.addEventListener('change', updateTargetPreview);
}
previewTarget.addEventListener('click', updateTargetPreview);

loadArmLengths();
setConnected(false);
detectPiBackend();

async function refreshPiPosition() {
  if (!piBackend || !piConnected) return;
  try {
    const status = await piRequest('/api/status');
    if (Number.isInteger(status.stepper1_steps) && Number.isInteger(status.stepper2_steps)) {
      updatePositionTelemetry(status.stepper1_steps, status.stepper2_steps);
    }
  } catch (error) {
    addLog(`Could not refresh Pi position estimate: ${error.message}`, 'error');
  }
}

setInterval(refreshPiPosition, 2000);
