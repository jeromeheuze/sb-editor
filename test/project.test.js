const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const project = require('../src/main/project');

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('paths cannot leave the project', async (t) => {
  const dir = temp(t);
  const root = path.join(dir, 'app');
  fs.mkdirSync(root);
  fs.mkdirSync(path.join(dir, 'app-other'));
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'x');
  for (const bad of ['../secret.txt', '..', path.join(dir, 'secret.txt'), '../app-other/x']) {
    await assert.rejects(project.read(root, bad), /outside/);
    await assert.rejects(project.write(root, bad, 'y', null), /outside/);
  }
  fs.symlinkSync(dir, path.join(root, 'link'), 'junction');
  await assert.rejects(project.read(root, 'link/secret.txt'), /outside/);
  await assert.rejects(project.write(root, 'link/new.txt', 'y', null), /outside/);
  await assert.rejects(project.create(root, '', '../x.c', false), /valid name/);
  await assert.rejects(project.create(root, '', 'a:b', false), /valid name/);
});

test('only UTF-8 text is opened', async (t) => {
  const root = temp(t);
  fs.writeFileSync(path.join(root, 'sjis.c'), Buffer.from([0x2f, 0x2f, 0x93, 0xfa, 0x96, 0x7b]));
  fs.writeFileSync(path.join(root, 'rom.bin'), Buffer.from([1, 0, 2]));
  fs.writeFileSync(path.join(root, 'ok.c'), '// 日本');
  await assert.rejects(project.read(root, 'sjis.c'), /Shift-JIS/);
  await assert.rejects(project.read(root, 'rom.bin'), /not a text file/);
  assert.equal((await project.read(root, 'ok.c')).text, '// 日本');
});

test('saving notices changes from other programs', async (t) => {
  const root = temp(t);
  const file = path.join(root, 'a.c');
  fs.writeFileSync(file, 'one');
  const { modified } = await project.read(root, 'a.c');
  fs.writeFileSync(file, 'two');
  fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
  assert.deepEqual(await project.write(root, 'a.c', 'mine', modified), { conflict: true });
  assert.equal(fs.readFileSync(file, 'utf8'), 'two');
  await project.write(root, 'a.c', 'mine', null);
  assert.equal(fs.readFileSync(file, 'utf8'), 'mine');
});

test('rename and create do not replace files', async (t) => {
  const root = temp(t);
  await project.create(root, '', 'a.c', false);
  await project.create(root, '', 'b.c', false);
  await assert.rejects(project.create(root, '', 'a.c', false), /already exists/);
  await assert.rejects(project.rename(root, 'a.c', 'b.c'), /already exists/);
  assert.equal(await project.rename(root, 'a.c', 'A.c'), 'A.c');
});

test('sb.json keeps settings it does not know', async (t) => {
  const root = temp(t);
  fs.writeFileSync(path.join(root, 'sb.json'), '{"name":"X","devices":["hp-660lx"],"later":1}');
  await project.setDevice(root, 'axim-x50v', true);
  await project.setDevice(root, 'hp-660lx', false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'sb.json'))), { name: 'X', devices: ['axim-x50v'], later: 1 });
  fs.writeFileSync(path.join(root, 'sb.json'), '{broken');
  assert.match((await project.info(root)).problem, /not valid JSON/);
  await assert.rejects(project.setDevice(root, 'hp-660lx', true), /not valid JSON/);
  assert.equal(fs.readFileSync(path.join(root, 'sb.json'), 'utf8'), '{broken');
});
