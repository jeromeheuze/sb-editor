// Drives the real window. System dialogs are answered by the test.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');

const shots = process.env.SB_SHOTS;
const command = (app, name) => app.evaluate(({ BrowserWindow }, value) => BrowserWindow.getAllWindows()[0].webContents.send('command', value), name);
const answer = (app, response) => app.evaluate(({ dialog }, value) => {
  globalThis.asked = [];
  dialog.showMessageBox = async (win, options) => { globalThis.asked.push(options.message); return { response: value }; };
}, response);
const asked = (app) => app.evaluate(() => globalThis.asked);

async function until(check, what, tries = 40) {
  for (let i = 0; i < tries; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`Timed out: ${what}`);
}

test('the window', { timeout: 60000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-app-'));
  const launch = async () => {
    const app = await _electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, '..'), `--user-data-dir=${path.join(dir, 'user')}`], env: { ...process.env, SB_AGENT_DIR: path.join(dir, 'agent'), SB_CERF: '' } });
    const page = await app.firstWindow();
    page.setDefaultTimeout(8000);
    page.on('pageerror', (error) => problems.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') problems.push(message.text()); });
    return { app, page };
  };
  const problems = [];
  let { app, page } = await launch();
  t.after(async () => {
    const gone = new Promise((resolve) => app.process().once('exit', resolve));
    app.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => {});
    await gone;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }); };
  const root = path.join(dir, 'Hello');
  const source = path.join(root, 'src', 'app.c');
  const unsavedTabs = page.locator('.open-file.unsaved');

  await t.test('new project', async () => {
    await page.getByRole('heading', { name: 'Make something for an old handheld.' }).waitFor();
    await shot('1-welcome');
    await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, dir);
    await page.getByRole('button', { name: 'New project' }).click();
    await page.getByRole('button', { name: 'Browse' }).click();
    await until(async () => (await page.locator('#new-parent').inputValue()) === dir, 'folder picked');
    await page.locator('#new-name').fill('bad:name');
    await page.getByRole('button', { name: 'Create project' }).click();
    await page.locator('#new-error').getByText('not a valid name').waitFor();
    await shot('2-new-project');
    await page.locator('#new-name').fill('Hello');
    await page.locator('#new-devices label', { hasText: 'HP 660LX' }).click();
    await page.getByRole('button', { name: 'Create project' }).click();
    await page.getByRole('tab', { name: 'app.c' }).waitFor();
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'sb.json'))).devices, ['sigmarion-iii', 'tungsten-e2', 'axim-x50v']);
    await page.locator('.mtk1').first().waitFor();
  });

  await t.test('edit, undo and save', async () => {
    const before = fs.readFileSync(source, 'utf8');
    await page.keyboard.type('// hi ');
    assert.equal(await unsavedTabs.count(), 1);
    // Each word is its own undo step.
    await until(async () => {
      await command(app, 'undo');
      return (await unsavedTabs.count()) === 0;
    }, 'undo clears the unsaved mark');
    await page.keyboard.type('// hi ');
    await command(app, 'save');
    await until(async () => (await unsavedTabs.count()) === 0, 'saved');
    assert.equal(fs.readFileSync(source, 'utf8'), '// hi ' + before);
  });

  await t.test('BOM and CRLF survive a save', async () => {
    fs.writeFileSync(path.join(root, 'dos.c'), '\ufeffint a;\r\nint b;\r\n');
    await page.locator('#tree').getByRole('button', { name: 'dos.c' }).click();
    await page.getByRole('tab', { name: 'dos.c' }).waitFor();
    await page.keyboard.type('x');
    await command(app, 'save');
    await until(async () => (await unsavedTabs.count()) === 0, 'saved');
    assert.equal(fs.readFileSync(path.join(root, 'dos.c'), 'utf8'), '\ufeffxint a;\r\nint b;\r\n');
  });

  await t.test('changes from other programs', async () => {
    fs.writeFileSync(path.join(root, 'dos.c'), 'fresh\n');
    await page.locator('.view-line', { hasText: 'fresh' }).waitFor();
    assert.equal(await unsavedTabs.count(), 0);
    await page.keyboard.type('mine ');
    fs.writeFileSync(path.join(root, 'dos.c'), 'theirs\n');
    await answer(app, 1);
    await command(app, 'save');
    await until(async () => (await asked(app)).length === 1, 'asked before overwriting');
    assert.equal(fs.readFileSync(path.join(root, 'dos.c'), 'utf8'), 'theirs\n');
    assert.equal(await unsavedTabs.count(), 1);
    await answer(app, 0);
    await command(app, 'save');
    await until(async () => (await unsavedTabs.count()) === 0, 'overwritten');
    assert.match(fs.readFileSync(path.join(root, 'dos.c'), 'utf8'), /mine/);
  });

  await t.test('add, rename and delete a file', async () => {
    await page.getByRole('button', { name: 'New file' }).click();
    await page.locator('#name-input').fill('menu.rc');
    await page.keyboard.press('Enter');
    await page.getByRole('tab', { name: 'menu.rc' }).waitFor();
    await page.locator('#tree').getByRole('button', { name: 'menu.rc' }).press('F2');
    await page.locator('#name-input').fill('menu.h');
    await page.keyboard.press('Enter');
    await page.getByRole('tab', { name: 'menu.h' }).waitFor();
    assert.ok(fs.existsSync(path.join(root, 'menu.h')) && !fs.existsSync(path.join(root, 'menu.rc')));
    // Stand in for the Recycle Bin, so tests leave nothing in it.
    await app.evaluate(({ shell }) => { shell.trashItem = async (file) => process.getBuiltinModule('fs').rmSync(file); });
    await answer(app, 0);
    await page.locator('#tree').getByRole('button', { name: 'menu.h' }).press('Delete');
    await until(async () => (await page.getByRole('tab', { name: 'menu.h' }).count()) === 0, 'tab closed');
    assert.ok(!fs.existsSync(path.join(root, 'menu.h')));
  });

  await t.test('devices', async () => {
    await page.getByRole('tab', { name: 'app.c' }).click();
    await page.getByRole('button', { name: '660LX', exact: true }).click();
    const box = page.getByRole('checkbox', { name: 'Use in this project' });
    assert.equal(await box.isChecked(), false);
    await box.check();
    await until(async () => fs.readFileSync(path.join(root, 'sb.json'), 'utf8').includes('hp-660lx'), 'device saved');
    await shot('3-light');
    await page.getByRole('button', { name: 'Axim X50V' }).click();
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForTimeout(300);
    await shot('4-dark');
    await page.emulateMedia({ colorScheme: null });
  });

  await t.test('build', async (t) => {
    const good = fs.readFileSync(source, 'utf8').replace('// hi ', '');
    const title = page.locator('#build-title');
    // Unsaved edits are saved first.
    await page.getByRole('tab', { name: 'app.c' }).click();
    await page.locator('.view-lines').click();
    await page.keyboard.press('Control+Home');
    await page.keyboard.type('int broken = nope;\n');
    await page.locator('#build-run').click();
    await title.filter({ hasText: /failed|not installed/ }).waitFor({ timeout: 20000 }).catch(async (error) => {
      if (await page.locator('#message', { hasText: 'Ubuntu' }).isVisible()) return;
      throw error;
    });
    if (!/failed/.test(await title.textContent())) return t.skip('the build tools are not installed');
    await page.locator('#tree').getByRole('button', { name: 'app.h' }).click();
    await page.locator('#build-list button', { hasText: 'nope' }).click();
    await until(async () => /Line 1, column 14/.test(await page.locator('#status-info').textContent()), 'jumped to the error');
    await page.locator('.squiggly-error').first().waitFor();
    await shot('6-build-failed');
    fs.writeFileSync(source, good);
    await page.locator('.view-line', { hasText: 'nope' }).waitFor({ state: 'detached' });
    await command(app, 'build');
    await until(async () => !/^Building/.test(await title.textContent()), 'build finished', 200);
    assert.match(await page.locator('#build').innerText(), /^Built for Axim X50V/);
    assert.equal(await page.locator('.squiggly-error').count(), 0);
    assert.ok(fs.existsSync(path.join(root, 'build/axim-x50v/Hello.exe')));
    await shot('7-build-ok');
    // Run asks for the emulator first. test/agent.test.js runs a program for real.
    await answer(app, 1);
    await page.locator('#run').click();
    await until(async () => (await asked(app)).length === 1, 'asked about the emulator');
    assert.deepEqual(await asked(app), ['Set up the emulator?']);
    assert.match(await title.textContent(), /^Built for/);
    // The tools are already there, so this only checks the menu, the question and the message.
    await answer(app, 0);
    await command(app, 'setup-build');
    await title.filter({ hasText: 'The build tools are ready.' }).waitFor({ timeout: 20000 });
    assert.deepEqual(await asked(app), ['Set up the build tools?']);
    await page.locator('#build-close').click();
    await title.waitFor({ state: 'hidden' });
  });

  await t.test('AI access can be turned off', async () => {
    const linkFile = path.join(dir, 'agent', 'agent.json');
    const toggle = () => app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find((item) => item.label === 'Tools').submenu.items.find((item) => item.label === 'Allow AI access').click());
    await until(async () => fs.existsSync(linkFile), 'on at first');
    await toggle();
    await until(async () => !fs.existsSync(linkFile), 'off');
    await toggle();
    await until(async () => fs.existsSync(linkFile), 'on again');
  });

  await t.test('closing with unsaved changes', async () => {
    await page.locator('.view-lines').click();
    await page.keyboard.type('zz');
    await until(async () => (await unsavedTabs.count()) === 1, 'unsaved');
    const close = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    await answer(app, 2);
    await close();
    await until(async () => (await asked(app)).length === 1, 'asked on close');
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
    await answer(app, 0);
    const closed = app.waitForEvent('close');
    await close().catch(() => {});
    await closed;
    assert.match(fs.readFileSync(source, 'utf8'), /zz/);
  });

  await t.test('the last project reopens', async () => {
    ({ app, page } = await launch());
    await page.getByRole('heading', { name: 'Hello' }).waitFor();
  });

  assert.deepEqual(problems, []);
});
