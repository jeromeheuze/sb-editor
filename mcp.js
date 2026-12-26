#!/usr/bin/env node
// MCP server: connects an AI such as Claude Code to SB Editor, and starts the editor if needed.
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const readline = require('node:readline');
const { spawn } = require('node:child_process');
const tools = require('./src/agent-tools');
const link = require('./src/agent-link');

const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const GUIDE = `SB Editor is a code editor for vintage PDAs and keyboard handhelds. The user is watching the same window.
Call get_state first. Change files with edit_file and write_file, so the user sees the change and can undo it.
Never discard the user's unsaved changes without asking them. Use build to check that your changes compile. Building does not run the program.
Use run to start it on an emulated device, then device_screen and device_tap to check that it works. Never claim that it works without that.`;

function request(tool, args) {
  return new Promise((resolve, reject) => {
    const { address, key } = JSON.parse(fs.readFileSync(link.file, 'utf8'));
    const socket = net.connect(address);
    let text = '';
    let connected = false;
    socket.setEncoding('utf8');
    socket.on('connect', () => {
      connected = true;
      socket.write(JSON.stringify({ key, tool, args }) + '\n');
    });
    socket.on('data', (chunk) => { text += chunk; });
    socket.on('error', (error) => reject(Object.assign(error, { connected })));
    socket.on('close', () => {
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(Object.assign(new Error('SB Editor closed the connection.'), { connected }));
      }
    });
  });
}

function startEditor() {
  if (!fs.existsSync(path.join(__dirname, 'dist', 'index.html'))) throw new Error('SB Editor is not built yet. Run "npm run build" in its folder.');
  // Without this check, Electron would download itself here and print into the AI's messages.
  if (!fs.existsSync(path.join(path.dirname(require.resolve('electron/package.json')), 'dist'))) throw new Error('Electron is missing. Run "npm install" in the SB Editor folder.');
  const { ELECTRON_RUN_AS_NODE, ...env } = process.env;
  const args = [__dirname];
  if (process.env.SB_USER_DATA) args.push(`--user-data-dir=${process.env.SB_USER_DATA}`);
  spawn(require('electron'), args, { detached: true, stdio: 'ignore', env }).unref();
}

let starting = null;
async function run(tool, args) {
  try {
    return await request(tool, args);
  } catch (error) {
    // Once connected, the request may have run, so it is never sent twice.
    if (error.connected) throw error;
  }
  starting ??= (async () => {
    startEditor();
    for (let i = 0; i < 60; i++) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      try {
        await request('get_state', {});
        return;
      } catch { /* not ready yet */ }
    }
    throw new Error('SB Editor did not answer. If it is open, check that Tools > Allow AI access is on.');
  })().finally(() => { starting = null; });
  await starting;
  return request(tool, args);
}

async function callTool({ name, arguments: args = {} }) {
  try {
    const result = await run(name, args);
    if (result.error) throw new Error(result.error);
    if (result.image) return { content: [{ type: 'image', data: result.image, mimeType: 'image/png' }] };
    return { content: [{ type: 'text', text: JSON.stringify(result.value, null, 2) }] };
  } catch (error) {
    return { content: [{ type: 'text', text: error.message }], isError: true };
  }
}

const methods = {
  initialize: ({ protocolVersion }) => ({
    protocolVersion: VERSIONS.includes(protocolVersion) ? protocolVersion : VERSIONS[0],
    capabilities: { tools: {} },
    serverInfo: { name: 'sb-editor', version: require('./package.json').version },
    instructions: GUIDE,
  }),
  ping: () => ({}),
  'tools/list': () => ({ tools }),
  'tools/call': callTool,
};

const reply = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return reply({ id: null, error: { code: -32700, message: 'Parse error' } });
  }
  if (message.id === undefined || !message.method) return;
  const method = Object.hasOwn(methods, message.method) ? methods[message.method] : null;
  if (!method) return reply({ id: message.id, error: { code: -32601, message: 'Method not found' } });
  reply({ id: message.id, result: await method(message.params ?? {}) });
});
