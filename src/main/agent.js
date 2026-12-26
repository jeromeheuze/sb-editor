// Lets an AI control the app through a local pipe. Nothing is opened to the network, and every
// request needs the key from a file in the user's home folder.
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { ipcMain } = require('electron');
const tools = new Map(require('../agent-tools').map((tool) => [tool.name, tool.inputSchema]));
const emulator = require('./emulator');
const link = require('../agent-link');

const TIMEOUT = 20000;
const SLOW = { build: 200000, run: 280000 };
const MAX_REQUEST = 20 * 1024 * 1024;

let server = null;
let key = null;
let nextId = 1;
const sockets = new Set();
const waiting = new Map();

ipcMain.on('agent:done', (event, id, result) => {
  waiting.get(id)?.(result);
  waiting.delete(id);
});

const TYPES = {
  string: (value) => typeof value === 'string',
  boolean: (value) => typeof value === 'boolean',
  integer: Number.isInteger,
  array: Array.isArray,
};

// Returns what is wrong with the arguments, or null.
function problemWith({ properties, required }, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return 'Arguments must be an object.';
  for (const name of required) if (args[name] === undefined) return `"${name}" is missing.`;
  for (const [name, value] of Object.entries(args)) {
    const rule = Object.hasOwn(properties, name) ? properties[name] : null;
    if (!rule) return `"${name}" is not an argument of this tool.`;
    if (!TYPES[rule.type](value)) return `"${name}" must be of type ${rule.type}.`;
    if (rule.minimum !== undefined && value < rule.minimum) return `"${name}" must be at least ${rule.minimum}.`;
    const allowed = rule.enum ?? rule.items?.enum;
    if (allowed && ![value].flat().every((item) => allowed.includes(item))) return `"${name}" must be one of: ${allowed.join(', ')}.`;
  }
  return null;
}

function askWindow(win, tool, args) {
  return new Promise((resolve) => {
    const id = nextId++;
    const timer = setTimeout(() => {
      waiting.delete(id);
      resolve({ error: 'The editor did not answer in time. The action may still finish, so check get_state.' });
    }, SLOW[tool] ?? TIMEOUT);
    waiting.set(id, (result) => {
      clearTimeout(timer);
      resolve(result);
    });
    win.webContents.send('agent', id, tool, args);
  });
}

async function screenshot(win) {
  if (win.isMinimized()) return { error: 'The window is minimized, so there is no current picture. Ask the user to restore it.' };
  // Wait until the latest changes are drawn.
  await win.webContents.executeJavaScript('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
  const image = await win.webContents.capturePage();
  if (image.isEmpty()) return { error: 'No picture was available.' };
  return { image: image.toPNG().toString('base64') };
}

async function answer(line, getWindow) {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    return { error: 'Bad request.' };
  }
  const given = Buffer.from(String(request?.key));
  const wanted = Buffer.from(key ?? '');
  if (!wanted.length || given.length !== wanted.length || !crypto.timingSafeEqual(given, wanted)) return { error: 'Wrong key.' };
  if (!tools.has(request.tool)) return { error: 'Unknown tool.' };
  const args = request.args ?? {};
  const problem = problemWith(tools.get(request.tool), args);
  if (problem) return { error: problem };
  const win = getWindow();
  if (!win) return { error: 'The editor window is closed.' };
  try {
    if (request.tool === 'screenshot') {
      let timer;
      const late = new Promise((resolve) => { timer = setTimeout(resolve, 5000, { error: 'The window did not draw in time.' }); });
      return await Promise.race([screenshot(win), late]).finally(() => clearTimeout(timer));
    }
    if (request.tool === 'device_screen') return { image: (await emulator.screen()).toString('base64') };
    return await askWindow(win, request.tool, args);
  } catch (error) {
    return { error: error.message };
  }
}

function start(getWindow) {
  if (server) return;
  key = crypto.randomBytes(32).toString('hex');
  const address = process.platform === 'win32'
    ? `\\\\.\\pipe\\sb-editor-${crypto.randomBytes(8).toString('hex')}`
    : path.join(link.folder, `${process.pid}.sock`);
  fs.mkdirSync(link.folder, { recursive: true });
  server = net.createServer((socket) => {
    sockets.add(socket);
    let text = '';
    socket.setEncoding('utf8');
    socket.on('error', () => socket.destroy());
    socket.on('close', () => sockets.delete(socket));
    socket.on('data', async (chunk) => {
      text += chunk;
      if (text.length > MAX_REQUEST) return socket.destroy();
      const end = text.indexOf('\n');
      if (end < 0) return;
      const line = text.slice(0, end);
      text = '';
      const result = await answer(line, getWindow);
      if (!socket.destroyed) socket.end(JSON.stringify(result) + '\n');
    });
  });
  server.on('error', (error) => console.error('AI access stopped:', error.message));
  server.listen(address, () => {
    fs.writeFileSync(link.file, JSON.stringify({ address, key, pid: process.pid }), { mode: 0o600 });
  });
}

function stop() {
  if (!server) return;
  server.close();
  server = null;
  key = null;
  for (const socket of sockets) socket.destroy();
  fs.rmSync(link.file, { force: true });
}

module.exports = { start, stop };
