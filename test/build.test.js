// Builds real programs. Skipped when the build tools are not installed.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const project = require('../src/main/project');
const { build, findProblems } = require('../src/main/build');

test('compiler output becomes a list', () => {
  const output = [
    'SB-SOURCE /home/x/src/',
    '/home/x/src/wince/main.c:4:9: warning: unused variable',
    '/home/x/src/app.c:1:10: fatal error: no such file',
    '/sdk/windows.h:3:1: error: broken',
    'ld.lld: error: undefined symbol: nope',
    '2 errors generated.',
  ].join('\n');
  const nowhere = { path: null, line: null, column: null, severity: 'error' };
  assert.deepEqual(findProblems(output), [
    { path: 'src/wince/main.c', line: 4, column: 9, severity: 'warning', message: 'unused variable' },
    { path: 'src/app.c', line: 1, column: 10, severity: 'error', message: 'no such file' },
    { ...nowhere, message: 'broken (/sdk/windows.h:3)' },
    { ...nowhere, message: 'undefined symbol: nope' },
  ]);
});

test('builds for the Tungsten E2', { timeout: 120000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-build-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const root = await project.createProject(dir, 'Tap & Test', ['tungsten-e2']);
  const first = await build(root, 'tungsten-e2');
  if (first.needs_setup) return t.skip('the build tools are not installed');
  assert.ok(first.ok, first.log);
  assert.deepEqual(first.problems, []);
  assert.deepEqual(first.files.map((file) => file.path), ['build/tungsten-e2/Tap Test.prc']);
  const prc = fs.readFileSync(path.join(root, first.files[0].path));
  assert.equal(prc.toString('latin1', 0, 9), 'Tap Test\0');
  assert.equal(prc.toString('latin1', 60, 68), `appl${await project.palmCreator(root)}`);

  const config = path.join(root, 'sb.json');
  fs.writeFileSync(config, JSON.stringify({ name: 'Tap', devices: [], palmCreator: 'abcd' }));
  await assert.rejects(build(root, 'tungsten-e2'), /palmCreator/);
  fs.writeFileSync(config, JSON.stringify({ name: 'Tap', devices: [], palmCreator: 'SBtc' }));
  fs.appendFileSync(path.join(root, 'src', 'palm', 'main.c'), 'int bad(void) { return nope; }\n');
  const broken = await build(root, 'tungsten-e2');
  assert.equal(broken.ok, false);
  assert.equal(broken.problems[0].path, 'src/palm/main.c');
  await assert.rejects(build(root, 'axim-x50v'), /WinMain/);
});

test('builds for the Axim X50V', { timeout: 120000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-build-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  // A name and a folder that would trip up careless scripts.
  const parent = path.join(dir, "it's $HOME; [日本]");
  fs.mkdirSync(parent);
  const root = await project.createProject(parent, 'Tap & Test', ['axim-x50v']);
  await assert.rejects(build(root, 'hp-660lx'), /cannot build/);

  const first = await build(root, 'axim-x50v');
  if (first.needs_setup) return t.skip('the build tools are not installed');
  assert.ok(first.ok, first.log);
  assert.deepEqual(first.problems, []);
  assert.deepEqual(first.files.map((file) => file.path), ['build/axim-x50v/Tap Test.exe', 'build/axim-x50v/Tap Test.cab']);

  const exe = fs.readFileSync(path.join(root, first.files[0].path));
  const pe = exe.readUInt32LE(0x3c);
  assert.equal(exe.toString('latin1', pe, pe + 4), 'PE\0\0');
  assert.ok([0x1c0, 0x1c2].includes(exe.readUInt16LE(pe + 4)), 'made for ARM');
  assert.equal(exe.readUInt16LE(pe + 24 + 68), 9, 'made for Windows CE');
  assert.ok(exe.readUInt16LE(pe + 24 + 48) * 100 + exe.readUInt16LE(pe + 24 + 50) <= 421, 'runs on CE 4.21');
  assert.ok(exe.includes(Buffer.from('CEUX', 'utf16le')), 'uses the full screen resolution');
  assert.equal(fs.readFileSync(path.join(root, first.files[1].path)).toString('latin1', 0, 4), 'MSCF');

  const source = path.join(root, 'src', 'app.c');
  const good = fs.readFileSync(source, 'utf8');
  fs.writeFileSync(source, good + 'int bad(void) { return nope; }\n');
  const broken = await build(root, 'axim-x50v');
  assert.equal(broken.ok, false);
  assert.deepEqual(broken.problems.map(({ path: file, line, severity }) => ({ file, line, severity })), [{ file: 'src/app.c', line: 12, severity: 'error' }]);

  fs.writeFileSync(source, 'void missing(void);\n' + good.replace('app->taps++;', 'missing();'));
  const unlinked = await build(root, 'axim-x50v');
  assert.equal(unlinked.ok, false);
  assert.match(unlinked.problems.map((problem) => problem.message).join(), /missing/);

  // A warning must come back on every build, not only the first.
  fs.writeFileSync(source, good + 'void odd(void) { int unused; }\n');
  for (let i = 0; i < 2; i++) {
    const warned = await build(root, 'axim-x50v');
    assert.ok(warned.ok, warned.log);
    assert.equal(warned.problems[0]?.severity, 'warning');
  }
  fs.rmSync(path.join(root, 'src', 'wince'), { recursive: true });
  await assert.rejects(build(root, 'axim-x50v'), /WinMain/);
});
