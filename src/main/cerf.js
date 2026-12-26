// Runs Windows CE programs in the CERF emulator, a separate program the user installs, and controls it
// through its automation pipe. Only one emulated device runs at a time.
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');
const devices = require('../devices.json');
const project = require('./project');

const PIPE = 'sb-editor-cerf';
const HEARTBEAT = 7000; // CERF updates its status file more often than this while it runs.
const START_LIMIT = 60000;
const REPLY_LIMIT = 10000;
const NOT_RUNNING = 'No program is running in the emulator. Run one first.';
const KEYS = { enter: 'VK_RETURN', escape: 'VK_ESCAPE', backspace: 'VK_BACK', tab: 'VK_TAB', space: 'VK_SPACE', up: 'VK_UP', down: 'VK_DOWN', left: 'VK_LEFT', right: 'VK_RIGHT' };

let running = null;

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

// The CERF device folder that emulates one of our devices, or null.
async function findFolder(cerf, device) {
  const parent = path.join(path.dirname(cerf), 'devices');
  for (const name of await fs.readdir(parent).catch(() => [])) {
    const config = await readJson(path.join(parent, name, 'cerf-user.json'));
    if (device.run.boards.includes(config?.board?.id)) return path.join(parent, name);
  }
  return null;
}

// Checks the chosen cerf.exe and prepares its devices:
// - They may start unsigned programs, such as ours.
// - CERF does not draw the device's buttons under the screen. They make its window too tall for many
//   monitors, and CERF then shrinks the emulated screen. CERF 10.3.1 can also crash while drawing them.
async function setup(cerf) {
  if (path.basename(cerf).toLowerCase() !== 'cerf.exe') throw new Error('Choose the file named cerf.exe.');
  const ready = [];
  for (const device of devices.filter((other) => other.run?.with === 'cerf')) {
    const folder = await findFolder(cerf, device);
    if (!folder) continue;
    const file = path.join(folder, 'cerf-user.json');
    const config = await readJson(file);
    config.guest_additions = { ...config.guest_additions, allow_untrusted_apps: true };
    config.hud = 'none';
    await fs.writeFile(file, JSON.stringify(config, null, 2));
    ready.push(device.shortName);
  }
  if (!ready.length) throw new Error('This CERF has no device SB Editor knows. Add a Dell Axim X50V in CERF first, with its ROM image.');
  return ready;
}

// Opens the automation pipe for one action. CERF releases held keys and taps when it closes, so a
// press and its release must share a connection.
async function connected(action, address = running?.address) {
  if (!address) throw new Error(NOT_RUNNING);
  const socket = net.connect(address);
  const waiting = new Map();
  let broken = null;
  let text = '';
  const fail = (error) => {
    broken ??= error;
    for (const { reject } of waiting.values()) reject(broken);
  };
  socket.setEncoding('utf8');
  socket.on('data', (chunk) => {
    const lines = (text + chunk).split('\n');
    text = lines.pop();
    for (const line of lines) {
      const { id, error, result } = JSON.parse(line);
      if (error) waiting.get(id)?.reject(new Error(`The emulator said: ${error.message}`));
      else waiting.get(id)?.resolve(result);
    }
  });
  socket.on('error', (error) => fail(error.code === 'ENOENT' ? new Error(NOT_RUNNING) : error));
  socket.on('close', () => fail(new Error('The emulator closed.')));
  let nextId = 1;
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    if (broken) return reject(broken);
    const id = nextId++;
    const timer = setTimeout(() => reject(new Error('The emulator did not answer.')), REPLY_LIMIT);
    waiting.set(id, { resolve, reject: (error) => { clearTimeout(timer); reject(error); } });
    const done = waiting.get(id).resolve;
    waiting.get(id).resolve = (result) => { clearTimeout(timer); done(result); };
    socket.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  try {
    return await action(call);
  } finally {
    socket.destroy();
  }
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

// Reads the status file CERF keeps while a device is open. A crash leaves an old one behind.
async function openStatus(folder) {
  const status = await readJson(path.join(folder, 'cerf-status.json'));
  return status && Date.now() - status.heartbeat_unix * 1000 < HEARTBEAT && isAlive(status.pid) ? status : null;
}

async function waitFor(check, limit) {
  const end = Date.now() + limit;
  while (Date.now() < end) {
    const result = await check();
    if (result) return result;
    await sleep(200);
  }
  return null;
}

// Closes a device this editor started, even in an earlier session. Never closes the user's own.
async function close(folder) {
  const status = await openStatus(folder);
  if (!status) return;
  if (!String(status.automation).endsWith(PIPE)) throw new Error('This device is already open in CERF. Close it there first.');
  await connected((call) => call('shutdown.run', { action: 'exit' }), status.automation);
  const gone = await waitFor(() => !isAlive(status.pid), 15000);
  if (!gone) throw new Error('The emulator did not close.');
}

// What the emulator's log says about starting the program: null while it has not tried yet.
function launchResult(log) {
  const code = log.match(/autorun result 0x([0-9a-f]+)/i)?.[1];
  if (!code) return null;
  if (Number.parseInt(code, 16) === 1) return { ok: true };
  if (/^80090006$/i.test(code)) return { error: 'The device refused the program because it is not signed. Choose Tools > Set up emulator again to allow it.' };
  return { error: `The device could not start the program (error 0x${code}).` };
}

async function start({ cerf }, root, id, onExit = () => {}) {
  const device = devices.find((other) => other.id === id);
  const folder = await findFolder(cerf, device);
  if (!folder) throw new Error(`CERF has no ${device.shortName}. Add one in CERF first, with its ROM image.`);
  const program = `${await project.programName(root)}.exe`;
  const built = await project.resolveInside(root, `build/${id}/${program}`);
  if (!(await fs.stat(built).catch(() => null))) throw new Error('Build the program first.');
  await close(folder);

  // The device runs a copy, because it locks the file and the next build has to replace it.
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'sb-cerf-'));
  const log = path.join(temporary, 'cerf.log');
  const share = path.join(temporary, 'share');
  await fs.mkdir(share);
  await fs.copyFile(built, path.join(share, program));
  const child = spawn(cerf, [
    `--device=${path.basename(folder)}`,
    `--automation=${PIPE}`,
    '--auto-calibration',
    '--boot=cold',
    `--screen-width=${device.width}`,
    `--screen-height=${device.height}`,
    '--guest-additions',
    `--ga-share-folder=${share}`,
    `--ga-autorun="\\CERF Storage\\${program}"`,
    `--log-file=${log}`,
    '--flush-outputs',
  ], { cwd: path.dirname(cerf), detached: true, stdio: 'ignore' });
  const mine = { device: id, program, folder, address: `\\\\.\\pipe\\${PIPE}` };
  let exited = null;
  const ended = (reason) => {
    exited ??= reason;
    fs.rm(temporary, { recursive: true, force: true }).catch(() => {});
    if (running !== mine) return;
    running = null;
    onExit();
  };
  child.on('error', (error) => ended(error.message));
  child.on('exit', (code) => ended(`CERF closed with code ${code}.`));
  child.unref();
  running = mine;

  const result = await waitFor(async () => {
    if (exited) return { error: `The emulator did not start. ${exited}` };
    return launchResult(await fs.readFile(log, 'utf8').catch(() => ''));
  }, START_LIMIT);
  if (!result) throw new Error('The program did not start in time. If this is the first time the device runs, finish its setup in CERF first.');
  if (result.error) throw new Error(result.error);
  // The device is still drawing its own start screens over the program.
  await sleep(4000);
  if (exited) throw new Error(exited);
  return status();
}

async function stop() {
  if (!running) throw new Error(NOT_RUNNING);
  await close(running.folder);
  // The program can be gone a moment before Node reports it.
  await waitFor(() => !running, 2000);
}

const status = () => running && { device: running.device, program: running.program };

async function screen() {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'sb-screen-'));
  try {
    const file = path.join(folder, 'screen.png');
    await connected((call) => call('screen.png', { path: file }));
    return await fs.readFile(file);
  } finally {
    await fs.rm(folder, { recursive: true, force: true });
  }
}

async function tap({ x, y, hold = false, to_x, to_y }) {
  if ((to_x === undefined) !== (to_y === undefined)) throw new Error('A drag needs both to_x and to_y.');
  const end = { x: to_x ?? x, y: to_y ?? y };
  await connected(async (call) => {
    const { width, height } = await call('screen.size');
    for (const point of [{ x, y }, end]) {
      if (point.x >= width || point.y >= height) throw new Error(`The screen is ${width} x ${height}, so ${point.x}, ${point.y} is outside it.`);
    }
    await call('pointer.press', { x, y });
    await sleep(hold ? 1800 : 100);
    for (let step = 1; step <= 10 && to_x !== undefined; step++) {
      await call('pointer.move', { x: Math.round(x + ((end.x - x) * step) / 10), y: Math.round(y + ((end.y - y) * step) / 10) });
      await sleep(20);
    }
    await call('pointer.release', end);
  });
}

async function press(call, key, shift = false) {
  if (shift) await call('keyboard.press', { key: 'VK_SHIFT' });
  await call('keyboard.press', { key });
  await sleep(60);
  await call('keyboard.release', { key });
  if (shift) await call('keyboard.release', { key: 'VK_SHIFT' });
  await sleep(60);
}

async function type(text) {
  if (text.length > 60) throw new Error('Type at most 60 characters at a time.');
  await connected(async (call) => {
    for (const { vk, shift } of await call('keyboard.keys_for_text', { text })) await press(call, vk, shift);
  });
}

const key = (name) => connected((call) => press(call, KEYS[name]));

const isReady = async ({ cerf }) => Boolean(cerf) && fs.access(cerf).then(() => true, () => false);

module.exports = { isReady, setup, start, stop, status, screen, tap, type, key, launchResult, findFolder };
