const { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, protocol, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const agent = require('./agent');
const builder = require('./build');
const project = require('./project');

const DIST = path.join(__dirname, '../../dist');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.ttf': 'font/ttf' };
const THEMES = ['system', 'light', 'dark'];

let win = null;
let root = null;
let watcher = null;
let unsaved = [];
let closing = false;
let settings = {};

app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
protocol.registerSchemesAsPrivileged([{ scheme: 'sb', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

function loadSettings() {
  try {
    settings = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) ?? {};
  } catch {
    settings = {};
  }
  if (!THEMES.includes(settings.theme)) settings.theme = 'system';
  if (typeof settings.agent !== 'boolean') settings.agent = true;
}

function saveSettings(changes) {
  Object.assign(settings, changes);
  try {
    fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
  } catch (error) {
    console.error('Could not save settings:', error.message);
  }
}

function send(channel, ...args) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
}

function watch() {
  watcher?.close();
  watcher = null;
  let timer;
  try {
    watcher = fs.watch(root, { recursive: true }, () => {
      clearTimeout(timer);
      timer = setTimeout(() => send('changed'), 150);
    });
    watcher.on('error', () => watcher?.close());
  } catch (error) {
    console.error('Could not watch the project folder:', error.message);
  }
}

async function openProject(folder) {
  if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw new Error('That folder no longer exists.');
  root = folder;
  saveSettings({ lastProject: folder });
  watch();
  return project.info(root);
}

function setTheme(theme) {
  if (!THEMES.includes(theme)) throw new Error('Unknown theme.');
  nativeTheme.themeSource = theme;
  saveSettings({ theme });
  buildMenu();
}

function setAgent(on) {
  saveSettings({ agent: on });
  if (on) agent.start(() => win);
  else agent.stop();
}

function needRoot() {
  if (!root) throw new Error('No project is open.');
  return root;
}

async function pickFolder(title) {
  const result = await dialog.showOpenDialog(win, { title, properties: ['openDirectory', 'createDirectory'] });
  return result.canceled ? null : result.filePaths[0];
}

// Returns 'save', 'discard' or 'cancel'.
async function askUnsaved(names) {
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    message: names.length === 1 ? `Save changes to ${names[0]}?` : `Save changes to ${names.length} files?`,
    detail: names.length === 1 ? 'Unsaved changes will be lost.' : names.join('\n'),
    buttons: ['Save', "Don't save", 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
  });
  return ['save', 'discard', 'cancel'][response];
}

const handlers = {
  'project:last': async () => {
    if (!settings.lastProject) return null;
    try {
      return await openProject(settings.lastProject);
    } catch {
      return null;
    }
  },
  'project:pick': async () => {
    const folder = await pickFolder('Open a project folder');
    return folder && openProject(folder);
  },
  'project:open': (folder) => openProject(path.resolve(String(folder))),
  'project:create': async (parent, name, ids) => openProject(await project.createProject(String(parent), name, ids)),
  'project:info': () => project.info(needRoot()),
  'project:device': (id, on) => project.setDevice(needRoot(), id, Boolean(on)),
  'folder:pick': () => pickFolder('Where should the project go?'),
  'folder:default': () => app.getPath('documents'),
  'file:canonical': (rel) => project.canonical(needRoot(), rel),
  'file:tree': () => project.tree(needRoot()),
  'file:list': (rel) => project.list(needRoot(), rel),
  'file:read': (rel) => project.read(needRoot(), rel),
  'file:modified': (rel) => project.modified(needRoot(), rel),
  'file:write': (rel, text, expected) => project.write(needRoot(), rel, String(text), expected),
  'file:create': (folder, name, isFolder) => project.create(needRoot(), folder, name, isFolder),
  'file:rename': (rel, name) => project.rename(needRoot(), rel, name),
  'file:trash': async (rel, ask) => {
    const target = await project.resolveInside(needRoot(), rel);
    if (target === path.resolve(root)) throw new Error('The project folder itself cannot be deleted here.');
    const { response } = !ask ? { response: 0 } : await dialog.showMessageBox(win, {
      type: 'warning',
      message: `Move ${path.basename(target)} to the Recycle Bin?`,
      detail: 'Any unsaved changes to it will be lost.',
      buttons: ['Move to Recycle Bin', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (response !== 0) return false;
    await shell.trashItem(target);
    return true;
  },
  'file:menu': (isRoot) =>
    new Promise((resolve) => {
      let choice = null;
      const item = (label, value) => ({ label, click: () => { choice = value; } });
      const items = [item('New file', 'new-file'), item('New folder', 'new-folder')];
      if (!isRoot) items.push({ type: 'separator' }, item('Rename', 'rename'), item('Delete', 'delete'));
      // The click can arrive just after the menu closes.
      Menu.buildFromTemplate(items).popup({ window: win, callback: () => setTimeout(() => resolve(choice), 50) });
    }),
  'ask:unsaved': (names) => askUnsaved(names),
  'ask:overwrite': async (name) => {
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      message: `${name} was changed by another program.`,
      detail: 'Saving now replaces those changes with yours.',
      buttons: ['Overwrite', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    return response === 0;
  },
  'build:run': (id) => builder.build(needRoot(), id),
  'build:setup': async () => {
    const { response } = await dialog.showMessageBox(win, {
      type: 'question',
      message: 'Set up the build tools?',
      detail: 'This downloads Grimace, its compiler and CMake (about 150 MB) from GitHub into Ubuntu in WSL. They take about 630 MB there.',
      buttons: ['Download and set up', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (response !== 0) return false;
    await builder.setup();
    return true;
  },
  'file:reveal': async (rel) => shell.showItemInFolder(await project.resolveInside(needRoot(), rel)),
  'window:unsaved': (names) => { unsaved = names; },
  'window:ready': () => { if (settings.agent) agent.start(() => win); },
  'theme:get': () => settings.theme,
  'theme:set': setTheme,
  'window:close': () => {
    closing = true;
    win.close();
  },
};

for (const [channel, handler] of Object.entries(handlers)) {
  // Errors go back as data, because Electron adds its own prefix to thrown ones.
  ipcMain.handle(channel, async (event, ...args) => {
    if (event.senderFrame !== win?.webContents.mainFrame) return { error: 'Not allowed.' };
    try {
      return { value: await handler(...args) };
    } catch (error) {
      return { error: error.message };
    }
  });
}

function buildMenu() {
  const command = (label, name, accelerator) => ({ label, accelerator, click: () => send('command', name) });
  // The editor handles these keys itself. The menu only shows them.
  const editorCommand = (label, name, accelerator) => ({ ...command(label, name, accelerator), registerAccelerator: false });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: 'File',
      submenu: [
        command('New project...', 'new-project', 'CmdOrCtrl+Shift+N'),
        command('Open folder...', 'open-folder', 'CmdOrCtrl+O'),
        { type: 'separator' },
        command('New file...', 'new-file', 'CmdOrCtrl+N'),
        command('Save', 'save', 'CmdOrCtrl+S'),
        command('Save all', 'save-all', 'CmdOrCtrl+Shift+S'),
        command('Close file', 'close-file', 'CmdOrCtrl+W'),
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        editorCommand('Undo', 'undo', 'CmdOrCtrl+Z'),
        editorCommand('Redo', 'redo', 'CmdOrCtrl+Y'),
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { type: 'separator' },
        editorCommand('Find', 'find', 'CmdOrCtrl+F'),
        editorCommand('Replace', 'replace', 'CmdOrCtrl+H'),
      ],
    },
    {
      label: 'View',
      submenu: [
        ...THEMES.map((theme) => ({
          label: { system: 'Match Windows theme', light: 'Light theme', dark: 'Dark theme' }[theme],
          type: 'radio',
          checked: settings.theme === theme,
          click: () => setTheme(theme),
        })),
        { type: 'separator' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { role: 'resetZoom' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' },
      ],
    },
    {
      label: 'Tools',
      submenu: [
        command('Build', 'build', 'CmdOrCtrl+Shift+B'),
        command('Set up build tools...', 'setup-build'),
        { type: 'separator' },
        { label: 'Allow AI access', type: 'checkbox', checked: settings.agent, click: (item) => setAgent(item.checked) },
        {
          label: 'Copy setup command for Claude Code',
          click: () => clipboard.writeText(`claude mcp add --scope user sb-editor -- node "${path.join(app.getAppPath(), 'mcp.js')}"`),
        },
      ],
    },
  ]));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 760,
    minHeight: 480,
    show: false,
    title: 'SB Editor',
    icon: path.join(__dirname, '../logo.png'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0a0f1d' : '#c3ccd9',
    // Keep drawing behind other windows, so an AI's screenshot is never out of date.
    webPreferences: { preload: path.join(__dirname, 'preload.js'), backgroundThrottling: false },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('close', async (event) => {
    if (closing || !unsaved.length) return;
    event.preventDefault();
    const choice = await askUnsaved(unsaved);
    if (choice === 'save') send('command', 'save-all-and-close');
    if (choice === 'discard') handlers['window:close']();
  });
  win.on('closed', () => {
    watcher?.close();
    win = null;
  });
  win.loadURL('sb://app/index.html');
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win?.isMinimized()) win.restore();
    win?.focus();
  });
  app.on('will-quit', () => agent.stop());
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(() => {
    protocol.handle('sb', async (request) => {
      const file = path.join(DIST, path.basename(new URL(request.url).pathname));
      try {
        return new Response(await fs.promises.readFile(file), {
          headers: { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' },
        });
      } catch {
        return new Response('Not found', { status: 404 });
      }
    });
    loadSettings();
    nativeTheme.themeSource = settings.theme;
    buildMenu();
    createWindow();
  });
}
