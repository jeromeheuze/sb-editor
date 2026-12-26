// Runs Palm OS programs in CloudpilotEmu, in a window of its own. The emulator is GPLv3, so it is
// downloaded when the user sets it up and is not part of SB Editor.
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { setTimeout: sleep } = require('node:timers/promises');
const devices = require('../devices.json');
const project = require('./project');

const VERSION = '2.3.1';
const ARCHIVE = `https://github.com/cloudpilot-emu/cloudpilot-emu/releases/download/${VERSION}/cloudpilot-emu-embedded-${VERSION}.zip`;
const SHA256 = 'd29474a94a6e6d1988216732f41e9545ff0b83d1ddd1a8b717939789c4bbf5bc';
const FILES = ['cloudpilot-emu.js', 'uarm-worker.js', 'uarm_web.wasm', 'cloudpilot_web.wasm', 'pcm-worklet.js'];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm' };
// The Tungsten E2 keeps its system in two chips. Their sizes tell the two files apart.
const NOR_BYTES = 8 * 1024 * 1024;
const NAND_BYTES = 33 * 1024 * 1024;
// The 320 x 320 screen with a thin edge, the writing area and the buttons.
const WIDTH = 322;
const HEIGHT = 503;
const START_LIMIT = 40000;
const KEYS = { enter: 'Enter', up: 'Up', down: 'Down', left: 'Left', right: 'Right' };
const PAGE = `<!DOCTYPE html><meta charset="utf-8"><title>Palm</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'self' blob: data:; script-src 'self' blob: 'wasm-unsafe-eval'; style-src 'unsafe-inline'">
<style>html, body { margin: 0; overflow: hidden; background: #333; } canvas { display: block; width: ${WIDTH}px; height: ${HEIGHT}px; }</style>
<canvas id="canvas"></canvas><script src="cloudpilot-emu.js"></script>`;

let running = null;
let served = {};

const emulatorFolder = (base) => path.join(base, `cloudpilot-${VERSION}`);
const exists = (file) => fs.access(file).then(() => true, () => false);

async function isReady({ base, palm }) {
  const files = [...FILES.map((name) => path.join(emulatorFolder(base), name)), palm?.nor, palm?.nand];
  return (await Promise.all(files.map((file) => Boolean(file) && exists(file)))).every(Boolean);
}

// Sorts out which of the chosen files is which.
async function findRoms(files) {
  const found = {};
  for (const file of files) {
    const { size } = await fs.stat(file);
    if (size === NOR_BYTES) found.nor = file;
    if (size === NAND_BYTES) found.nand = file;
  }
  if (!found.nor || !found.nand || files.length !== 2) throw new Error('Choose the two Tungsten E2 files together: the NOR file of 8 MB and the NAND file of 33 MB.');
  return found;
}

async function install(base) {
  const folder = emulatorFolder(base);
  if ((await Promise.all(FILES.map((name) => exists(path.join(folder, name))))).every(Boolean)) return;
  const response = await fetch(ARCHIVE, { signal: AbortSignal.timeout(120000) }).catch(() => null);
  if (!response?.ok) throw new Error('CloudpilotEmu could not be downloaded. Check the internet connection and try again.');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== SHA256) throw new Error('The CloudpilotEmu download was damaged, so it was not used. Try again.');
  await fs.mkdir(base, { recursive: true });
  const fresh = await fs.mkdtemp(`${folder}-new-`);
  try {
    const zip = path.join(fresh, 'download.zip');
    await fs.writeFile(zip, bytes);
    // Windows' own tar opens zip files. The one from Git does not.
    if (process.platform === 'win32') await promisify(execFile)(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', zip, '-C', fresh], { windowsHide: true });
    else await promisify(execFile)('unzip', ['-q', zip, '-d', fresh]);
    await fs.rm(zip);
    await fs.rm(folder, { recursive: true, force: true });
    await fs.rename(fresh, folder);
  } finally {
    await fs.rm(fresh, { recursive: true, force: true });
  }
}

// The window may only load the files listed in "served", and nothing from the network.
function openSession() {
  const { session } = require('electron');
  const own = session.fromPartition('sb-palm');
  if (own.protocol.isProtocolHandled('sb-palm')) return own;
  own.protocol.handle('sb-palm', async (request) => {
    const name = path.basename(new URL(request.url).pathname);
    const headers = { 'content-type': TYPES[path.extname(name)] ?? 'application/octet-stream' };
    if (name === 'index.html') return new Response(PAGE, { headers });
    if (!Object.hasOwn(served, name)) return new Response('Not found', { status: 404 });
    return new Response(await fs.readFile(served[name]), { headers });
  });
  own.webRequest.onBeforeRequest((details, answer) => answer({ cancel: !/^(sb-palm|blob|data|devtools):/.test(details.url) }));
  own.setPermissionRequestHandler((contents, permission, answer) => answer(false));
  return own;
}

async function start({ base, palm }, root, id, onExit = () => {}) {
  const device = devices.find((other) => other.id === id);
  const name = await project.programName(root);
  const program = `${name}.prc`;
  const built = await project.resolveInside(root, `build/${id}/${program}`);
  if (!(await exists(built))) throw new Error('Build the program first.');
  closeWindow();

  const { BrowserWindow } = require('electron');
  served = { nor: palm.nor, nand: palm.nand, program: built };
  for (const file of FILES) served[file] = path.join(emulatorFolder(base), file);
  const win = new BrowserWindow({
    width: WIDTH,
    height: HEIGHT,
    useContentSize: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    title: `${name} - ${device.shortName}`,
    icon: path.join(__dirname, '../logo.png'),
    // Keep running behind other windows, so pictures and taps always work.
    webPreferences: { session: openSession(), sandbox: true, backgroundThrottling: false },
  });
  const mine = { device: id, program, win };
  running = mine;
  win.removeMenu();
  // The menu bar took part of the height.
  win.setContentSize(WIDTH, HEIGHT);
  win.on('page-title-updated', (event) => event.preventDefault());
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('closed', () => {
    if (running !== mine) return;
    running = null;
    onExit();
  });
  win.webContents.on('render-process-gone', () => win.destroy());

  try {
    await win.loadURL('sb-palm://emulator/index.html');
    win.showInactive();
    const problem = await inPage(`(async () => {
      const get = async (name) => new Uint8Array(await (await fetch(name)).arrayBuffer());
      const canvas = document.getElementById('canvas');
      const emulator = window.emulator = await cloudpilot.createEmulator();
      emulator.setRunHidden(true);
      await emulator.loadRom(await get('nor'), await get('nand'), ${JSON.stringify(device.run.model)});
      emulator.setCanvas(canvas);
      emulator.bindInput();
      await emulator.resume();
      // The system refuses new programs until it has started.
      const program = await get('program');
      const end = Date.now() + ${START_LIMIT};
      let problem = 'Palm OS did not start in time.';
      while (Date.now() < end) {
        if (await emulator.isUiInitialized()) {
          try {
            await emulator.installAndLaunchDatabase(program);
            return null;
          } catch (error) {
            problem = error.message;
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
      return problem;
    })().catch((error) => error.message)`);
    if (problem) throw new Error(`The program did not start: ${problem}`);
    // Give the program time to draw its first screen.
    await sleep(1500);
    return status();
  } catch (error) {
    if (win.isDestroyed()) throw new Error('The emulator window was closed.');
    win.destroy();
    throw error;
  }
}

function inPage(code) {
  const { win } = running;
  // A closed window never answers, so stop waiting for it.
  return new Promise((resolve, reject) => {
    const closed = () => reject(new Error('The emulator window was closed.'));
    win.once('closed', closed);
    win.webContents.executeJavaScript(code, true).then(resolve, reject).finally(() => win.off('closed', closed));
  });
}

function closeWindow() {
  running?.win.destroy();
}

const status = () => running && { device: running.device, program: running.program };

async function screen() {
  if (running.win.isMinimized()) throw new Error('The emulator window is minimized, so there is no current picture. Ask the user to restore it.');
  // One pixel in the picture is one pixel in the window, so its places fit the taps.
  const url = await inPage(`new Promise((done) => requestAnimationFrame(() => {
    const picture = document.createElement('canvas');
    picture.width = ${WIDTH};
    picture.height = ${HEIGHT};
    const context = picture.getContext('2d');
    context.drawImage(document.getElementById('canvas'), 0, 0, ${WIDTH}, ${HEIGHT});
    done(picture.toDataURL('image/png'));
  }))`);
  return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
}

async function tap({ x, y, hold = false, to_x, to_y }) {
  if ((to_x === undefined) !== (to_y === undefined)) throw new Error('A drag needs both to_x and to_y.');
  const end = { x: to_x ?? x, y: to_y ?? y };
  for (const point of [{ x, y }, end]) {
    if (point.x >= WIDTH || point.y >= HEIGHT) throw new Error(`The picture is ${WIDTH} x ${HEIGHT}, so ${point.x}, ${point.y} is outside it.`);
  }
  const contents = running.win.webContents;
  const send = (type, point) => contents.sendInputEvent({ type, ...point, button: 'left', clickCount: 1, modifiers: type === 'mouseMove' ? ['leftbuttondown'] : [] });
  send('mouseDown', { x, y });
  await sleep(hold ? 1800 : 120);
  for (let step = 1; step <= 10 && to_x !== undefined; step++) {
    if (contents.isDestroyed()) return;
    send('mouseMove', { x: Math.round(x + ((end.x - x) * step) / 10), y: Math.round(y + ((end.y - y) * step) / 10) });
    await sleep(30);
  }
  if (!contents.isDestroyed()) send('mouseUp', end);
  await sleep(100);
}

async function type() {
  throw new Error('Typing does not work on the emulated Palm. Tap the screen instead.');
}

async function key(name) {
  if (!KEYS[name]) throw new Error(`The emulated Palm has no "${name}" key. It has: ${Object.keys(KEYS).join(', ')}.`);
  const contents = running.win.webContents;
  contents.sendInputEvent({ type: 'keyDown', keyCode: KEYS[name] });
  await sleep(120);
  if (!contents.isDestroyed()) contents.sendInputEvent({ type: 'keyUp', keyCode: KEYS[name] });
  await sleep(100);
}

const stop = async () => closeWindow();

module.exports = { isReady, install, findRoms, start, stop, status, screen, tap, type, key, closeWindow };
