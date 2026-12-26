// The parts of running programs that work without an emulator. test/agent.test.js runs real ones.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cerf = require('../src/main/cerf');
const emulator = require('../src/main/emulator');
const palm = require('../src/main/palm');
const project = require('../src/main/project');

test('the log says whether the program started', () => {
  assert.equal(cerf.launchResult('[GUEST] autorun entries 0x00000001\n'), null);
  assert.deepEqual(cerf.launchResult('cerf_guest: autorun result 0x00000001\n'), { ok: true });
  assert.match(cerf.launchResult('cerf_guest: autorun result 0x80090006\n').error, /not signed/);
  assert.match(cerf.launchResult('cerf_guest: autorun result 0x00000002\n').error, /0x00000002/);
});

test('sets up CERF and refuses what cannot run', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-emulator-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const exe = path.join(dir, 'cerf.exe');
  const add = (name, config) => {
    fs.mkdirSync(path.join(dir, 'devices', name), { recursive: true });
    fs.writeFileSync(path.join(dir, 'devices', name, 'cerf-user.json'), config);
  };
  await assert.rejects(cerf.setup(path.join(dir, 'launcher.exe')), /cerf\.exe/);
  await assert.rejects(cerf.setup(exe), /no device/);
  add('broken', '{');
  add('other', '{"board":{"id":"jornada_720"}}');
  await assert.rejects(cerf.setup(exe), /no device/);

  add('My Axim', '{"board":{"id":"dell_axim_x50v"},"rom":{"primary":"a.img"},"guest_additions":{"dpi":96}}');
  assert.deepEqual(await cerf.setup(exe), ['Axim X50V']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'devices', 'My Axim', 'cerf-user.json'))), {
    board: { id: 'dell_axim_x50v' }, rom: { primary: 'a.img' }, guest_additions: { dpi: 96, allow_untrusted_apps: true }, hud: 'none',
  });
  assert.equal(fs.readFileSync(path.join(dir, 'devices', 'other', 'cerf-user.json'), 'utf8'), '{"board":{"id":"jornada_720"}}');

  const root = await project.createProject(dir, 'Hello', ['axim-x50v']);
  await assert.rejects(emulator.start('hp-660lx', { cerf: exe }, root), /cannot run/);
  await assert.rejects(emulator.start('axim-x50v', { cerf: exe }, root), /Build the program first/);
  fs.mkdirSync(path.join(root, 'build', 'axim-x50v'), { recursive: true });
  fs.writeFileSync(path.join(root, 'build', 'axim-x50v', 'Hello.exe'), '');
  // A device the user opened in CERF is left alone.
  const status = path.join(dir, 'devices', 'My Axim', 'cerf-status.json');
  fs.writeFileSync(status, JSON.stringify({ pid: process.pid, heartbeat_unix: Date.now() / 1000 }));
  await assert.rejects(emulator.start('axim-x50v', { cerf: exe }, root), /already open in CERF/);
  // This cerf.exe does not exist, so nothing can start. An old status file does not get in the way.
  fs.writeFileSync(status, JSON.stringify({ pid: process.pid, heartbeat_unix: 1 }));
  await assert.rejects(emulator.start('axim-x50v', { cerf: exe }, root), /did not start/);
  assert.equal(emulator.status(), null);
  await assert.rejects(emulator.screen(), /No program is running/);
});

test('sorts out the Palm ROM files', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-palm-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const make = (name, megabytes) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, '');
    fs.truncateSync(file, megabytes * 1024 * 1024);
    return file;
  };
  const nor = make('a.rom', 8);
  const nand = make('b.img', 33);
  assert.deepEqual(await palm.findRoms([nand, nor]), { nor, nand });
  await assert.rejects(palm.findRoms([nor]), /two Tungsten E2 files/);
  await assert.rejects(palm.findRoms([nor, make('c.rom', 8)]), /two Tungsten E2 files/);
  assert.equal(await palm.isReady({ base: dir, palm: { nor, nand } }), false);
  assert.equal(await palm.isReady({ base: dir }), false);
});
