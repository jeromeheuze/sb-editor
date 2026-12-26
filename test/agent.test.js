// Talks to the editor the way an AI does: through mcp.js, which starts the real app.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { spawn } = require('node:child_process');
const palm = require('../src/main/palm');
const definitions = require('../src/agent-tools');

test('an AI can use the whole editor', { timeout: 180000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-agent-'));
  const linkFile = path.join(dir, 'agent', 'agent.json');
  // SB_PALM_ROMS is a folder with the two Tungsten E2 files.
  const roms = process.env.SB_PALM_ROMS;
  if (roms) {
    await palm.install(path.join(dir, 'user'));
    const files = fs.readdirSync(roms).filter((name) => /Tungsten-E2_(nor|nand)/.test(name)).map((name) => path.join(roms, name));
    fs.writeFileSync(path.join(dir, 'user', 'settings.json'), JSON.stringify({ palm: await palm.findRoms(files) }));
  }
  const mcp = spawn(process.execPath, [path.join(__dirname, '..', 'mcp.js')], {
    env: { ...process.env, SB_AGENT_DIR: path.join(dir, 'agent'), SB_USER_DATA: path.join(dir, 'user') },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  t.after(async () => {
    mcp.kill();
    if (fs.existsSync(linkFile)) process.kill(JSON.parse(fs.readFileSync(linkFile)).pid);
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  });

  const waiting = new Map();
  readline.createInterface({ input: mcp.stdout }).on('line', (line) => {
    const message = JSON.parse(line);
    waiting.get(message.id)?.(message);
  });
  let id = 0;
  const rpc = (method, params) => new Promise((resolve) => {
    waiting.set(++id, resolve);
    mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const used = new Set();
  const raw = async (name, args) => {
    used.add(name);
    return (await rpc('tools/call', { name, arguments: args })).result;
  };
  const use = async (name, args) => {
    const result = await raw(name, args);
    assert.ok(!result.isError, `${name}: ${result.content[0].text}`);
    return result.content[0].type === 'text' ? JSON.parse(result.content[0].text) : result.content[0];
  };
  const refuse = async (name, args, reason) => {
    const result = await raw(name, args);
    assert.ok(result.isError, `${name} should fail`);
    assert.match(result.content[0].text, reason);
  };
  const root = path.join(dir, 'Pet');
  const onDisk = (file) => fs.readFileSync(path.join(root, file), 'utf8');

  await t.test('handshake', async () => {
    const { result } = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    assert.equal(result.protocolVersion, '2025-06-18');
    assert.equal((await rpc('tools/list')).result.tools.length, definitions.length);
    assert.equal((await rpc('nonsense')).error.code, -32601);
  });

  await t.test('starts the editor and makes a project', async () => {
    assert.equal((await use('get_state')).project, null);
    await refuse('list_files', {}, /No project/);
    await refuse('create_project', { parent: dir, name: 'Pet', devices: ['toaster'] }, /must be one of/);
    const state = await use('create_project', { parent: dir, name: 'Pet', devices: ['axim-x50v'] });
    assert.equal(state.on_screen.path, 'src/app.c');
    assert.deepEqual((await use('list_files')).files, ['src/', 'src/wince/', 'src/wince/main.c', 'src/app.c', 'src/app.h', '.gitignore', 'AGENTS.md', 'CLAUDE.md', 'sb.json']);
    assert.equal((await use('list_devices')).length, 4);
    assert.deepEqual((await use('set_project_device', { device: 'hp-660lx', on: true })).devices, ['hp-660lx', 'axim-x50v']);
  });

  await t.test('edits, undoes and saves', async () => {
    const before = onDisk('src/app.c');
    await refuse('edit_file', { path: 'src/app.c', old_text: 'app->taps', new_text: 'x' }, /more than once/);
    await refuse('edit_file', { path: 'src/app.c', old_text: 'nope', new_text: 'x' }, /not found/);
    // A different spelling must reach the same tab.
    assert.deepEqual(await use('edit_file', { path: 'src\\app.c', old_text: 'app->taps++;', new_text: 'app->taps += 2;' }), { path: 'src/app.c', saved: true });
    assert.match(onDisk('src/app.c'), /taps \+= 2/);
    assert.equal((await use('get_state')).open_files.length, 1);
    await use('run_command', { command: 'undo' });
    const undone = await use('read_file', { path: 'src/app.c' });
    assert.equal(undone.text, before);
    assert.equal(undone.unsaved, true);
    // The file now has unsaved edits, so the next change must not save them.
    assert.equal((await use('edit_file', { path: 'src/app.c', old_text: '#include "app.h"', new_text: '#include "app.h"\n/* pet */' })).saved, false);
    assert.doesNotMatch(onDisk('src/app.c'), /pet/);
    await refuse('close_file', { path: 'src/app.c' }, /Unsaved changes/);
    await refuse('delete', { path: 'src' }, /Unsaved changes/);
    await refuse('build', { device: 'axim-x50v' }, /Unsaved changes/);
    await refuse('open_project', { folder: dir }, /Unsaved changes/);
    assert.deepEqual((await use('save')).saved, ['src/app.c']);
    assert.match(onDisk('src/app.c'), /pet/);
  });

  await t.test('builds', async () => {
    await refuse('build', { device: 'hp-660lx' }, /must be one of/);
    // The build tools may not be installed on this computer.
    const result = await raw('build', { device: 'axim-x50v' });
    if (result.isError) return assert.match(result.content[0].text, /Set up build tools|Ubuntu/);
    const built = JSON.parse(result.content[0].text);
    assert.ok(built.ok, built.log);
    assert.ok(fs.existsSync(path.join(root, 'build/axim-x50v/Pet.exe')));
    await use('edit_file', { path: 'src/app.c', old_text: 'taps = 0;', new_text: 'laps = 0;' });
    const broken = await use('build', { device: 'axim-x50v' });
    assert.equal(broken.ok, false);
    assert.match(broken.problems[0].message, /laps/);
    assert.equal((await use('get_state')).last_build.problems.length, broken.problems.length);
    await use('edit_file', { path: 'src/app.c', old_text: 'laps = 0;', new_text: 'taps = 0;' });
  });

  await t.test('runs', async (t) => {
    if (!process.env.SB_CERF) {
      await refuse('run', { device: 'axim-x50v' }, /Set up emulator/);
      for (const [name, args] of [['stop', {}], ['device_screen', {}], ['device_tap', { x: 1, y: 1 }], ['device_type', { text: 'a' }], ['device_key', { key: 'enter' }]]) {
        await refuse(name, args, /No program is running/);
      }
      return t.skip('SB_CERF is not set');
    }
    const picture = async () => (await use('device_screen')).data;
    const pause = () => new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal((await use('run', { device: 'axim-x50v' })).running.program, 'Pet.exe');
    assert.equal((await use('get_state')).running.device, 'axim-x50v');
    const before = await picture();
    await use('device_tap', { x: 200, y: 200 });
    await pause();
    const after = await picture();
    assert.notEqual(after, before, 'the program counted the tap');
    if (process.env.SB_SHOTS) {
      fs.writeFileSync(path.join(process.env.SB_SHOTS, '8-device.png'), Buffer.from(after, 'base64'));
      fs.writeFileSync(path.join(process.env.SB_SHOTS, '9-running.png'), Buffer.from((await use('screenshot')).data, 'base64'));
    }
    await use('device_type', { text: 'Hi 1' });
    await use('device_key', { key: 'enter' });
    await use('device_tap', { x: 100, y: 200, to_x: 300, to_y: 400 });
    await refuse('device_tap', { x: 480, y: 0 }, /outside/);
    await refuse('device_tap', { x: 1, y: 1, to_x: 5 }, /both/);
    assert.ok((await use('build', { device: 'axim-x50v' })).ok, 'builds while the program runs');
    await use('stop');
    assert.equal((await use('get_state')).running, null);
  });

  await t.test('runs on a Palm', async (t) => {
    await refuse('build', { device: 'tungsten-e2' }, /src\/palm|not installed|Ubuntu/);
    if (!roms) {
      await refuse('run', { device: 'tungsten-e2' }, /Set up emulator/);
      return t.skip('SB_PALM_ROMS is not set');
    }
    const parent = path.join(dir, 'palm');
    fs.mkdirSync(parent);
    await use('create_project', { parent, name: 'Pet', devices: ['tungsten-e2', 'axim-x50v'] });
    assert.equal((await use('run', { device: 'tungsten-e2' })).running.program, 'Pet.prc');
    const picture = async () => (await use('device_screen')).data;
    const save = async (name) => { if (process.env.SB_SHOTS) fs.writeFileSync(path.join(process.env.SB_SHOTS, name), Buffer.from(await picture(), 'base64')); };
    const before = await picture();
    assert.equal(await picture(), before, 'the screen stays the same without a tap');
    for (const x of [100, 200, 250]) await use('device_tap', { x, y: 200 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.notEqual(await picture(), before, 'the program counted the taps');
    await save('p1-palm.png');
    await refuse('device_type', { text: 'a' }, /does not work/);
    await refuse('device_key', { key: 'tab' }, /no "tab" key/);
    await refuse('device_tap', { x: 322, y: 0 }, /outside/);
    await use('device_tap', { x: 28, y: 350 });
    await new Promise((resolve) => setTimeout(resolve, 1200));
    await save('p2-home.png');
    await use('device_key', { key: 'down' });
    await use('device_tap', { x: 60, y: 100, to_x: 200, to_y: 200 });
    await save('p3-down.png');
    // Running again replaces the program, and running on another device closes this one.
    await use('run', { device: 'tungsten-e2' });
    if (process.env.SB_CERF) assert.equal((await use('run', { device: 'axim-x50v' })).running.program, 'Pet.exe');
    await use('stop');
    assert.equal((await use('get_state')).running, null);
    await use('open_project', { folder: root });
  });

  await t.test('creates, moves and shows files', async () => {
    assert.equal((await use('write_file', { path: 'src/wince/other.c', text: '/* one */\n/* two */\n' })).created, true);
    assert.equal((await use('write_file', { path: 'src/wince/other.c', text: '/* one */\n/* 2 */\n' })).saved, true);
    assert.equal(onDisk('src/wince/other.c'), '/* one */\n/* 2 */\n');
    assert.equal((await use('read_file', { path: 'src/wince/other.c', first_line: 2, last_line: 2 })).text, '/* 2 */');
    await use('create_folder', { path: 'art' });
    assert.equal((await use('rename', { path: 'art', name: 'icons' })).path, 'icons');
    assert.equal((await use('open_file', { path: 'src/wince/other.c', line: 2 })).on_screen.line, 2);
    await use('close_file', { path: 'src/wince/other.c' });
    await refuse('write_file', { path: '../out.c', text: 'x' }, /outside the project/);
    await refuse('write_file', { path: 'src/app.c:hidden', text: 'x' }, /valid name/);
    await refuse('read_file', { path: 'C:/Windows/win.ini' }, /outside the project/);
    await refuse('read_file', {}, /missing/);
  });

  await t.test('notices changes made on disk', async () => {
    fs.writeFileSync(path.join(root, 'src/app.h'), '/* outside */\n');
    assert.equal((await use('read_file', { path: 'src/app.h' })).text, '/* outside */\n');
    await use('open_file', { path: 'src/app.h' });
    fs.writeFileSync(path.join(root, 'src/app.h'), '/* changed */\n');
    assert.equal((await use('edit_file', { path: 'src/app.h', old_text: 'changed', new_text: 'kept' })).saved, true);
    assert.equal(onDisk('src/app.h'), '/* kept */\n');
  });

  await t.test('sees and changes the window', async () => {
    assert.equal((await use('show_device', { device: 'hp-660lx' })).device_panel, 'hp-660lx');
    await use('set_theme', { theme: 'dark' });
    const state = await use('get_state');
    assert.equal(state.theme, 'dark');
    assert.equal(state.device_panel, 'hp-660lx');
    const picture = await use('screenshot');
    await use('show_device', {});
    const without = await use('screenshot');
    assert.notEqual(without.data, picture.data);
    await use('show_device', { device: 'hp-660lx' });
    const again = await use('screenshot');
    assert.notEqual(again.data, without.data);
    assert.equal(picture.mimeType, 'image/png');
    if (process.env.SB_SHOTS) fs.writeFileSync(path.join(process.env.SB_SHOTS, '5-agent.png'), Buffer.from(again.data, 'base64'));
    await use('open_project', { folder: path.join(root, 'src') });
    assert.equal((await use('get_state')).open_files.length, 0);
  });

  await t.test('needs the key', async () => {
    const { address } = JSON.parse(fs.readFileSync(linkFile));
    const text = await new Promise((resolve, reject) => {
      const socket = net.connect(address, () => socket.write(JSON.stringify({ key: 'wrong', tool: 'get_state' }) + '\n'));
      let received = '';
      socket.on('data', (chunk) => { received += chunk; });
      socket.on('close', () => resolve(received));
      socket.on('error', reject);
    });
    assert.deepEqual(JSON.parse(text), { error: 'Wrong key.' });
  });

  await t.test('every tool was tried', () => {
    // A successful delete is left out: it would put test files in the real Recycle Bin.
    assert.deepEqual(definitions.map((tool) => tool.name).filter((name) => !used.has(name)), []);
  });
});
