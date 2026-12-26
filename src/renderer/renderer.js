import * as monaco from 'monaco-editor/editor.js';
import 'monaco-editor/features/register.all.js';
import 'monaco-editor/languages/definitions/register.all.js';
import './style.css';
import devices from '../devices.json';
import { agentTools } from './agent.js';

const $ = (id) => document.getElementById(id);
const { call, onAgent, onCommand, onChanged, onEmulator } = window.sb;
const TAB_COLORS = ['red', 'amber', 'violet', 'blue'];

let project = null;
let active = null;
let deviceId = null;
let building = false;
let running = null;
let lastBuild = null;
let files = [];
let nextId = 1;
const expanded = new Set();

// ---------- Small helpers ----------

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children);
  return node;
}

let messageTimer;
function showError(error) {
  $('message').textContent = error.message;
  $('message').hidden = false;
  clearTimeout(messageTimer);
  messageTimer = setTimeout(() => { $('message').hidden = true; }, 7000);
}

// Runs an action from a click, key or menu, and shows what went wrong if it fails.
const attempt = (action) => async (...args) => {
  try {
    return await action(...args);
  } catch (error) {
    showError(error);
  }
};

const baseName = (path) => path.split('/').pop();
const parentOf = (path) => path.split('/').slice(0, -1).join('/');
const isUnder = (path, folder) => path === folder || path.startsWith(folder + '/');

function languageFor(path) {
  const name = baseName(path).toLowerCase();
  return monaco.languages.getLanguages().find((language) =>
    language.extensions?.some((extension) => name.endsWith(extension)))?.id ?? 'plaintext';
}

// ---------- Editor ----------

self.MonacoEnvironment = { getWorker: () => new Worker('editor.worker.js') };

const colors = (dark) => (dark
  ? { paper: '#161f38', ink: '#e6ebf8', muted: '#a3afcd', grid: '#212c4b', pick: '#34457a', red: 'ff8069', green: '8fcf90', blue: '8fb0ff', violet: 'c9a2f0', amber: 'f0bf5a' }
  : { paper: '#fbfcfe', ink: '#1b2747', muted: '#56627f', grid: '#eaeff6', pick: '#c9d7f2', red: 'c9331f', green: '3f7340', blue: '2c4c9c', violet: '6b3f94', amber: '8f5e00' });

for (const dark of [false, true]) {
  const c = colors(dark);
  monaco.editor.defineTheme(dark ? 'sb-dark' : 'sb-light', {
    base: dark ? 'vs-dark' : 'vs',
    inherit: true,
    rules: [
      { token: 'comment', foreground: c.green },
      { token: 'keyword', foreground: c.blue, fontStyle: 'bold' },
      { token: 'keyword.directive', foreground: c.violet },
      { token: 'string', foreground: c.red },
      { token: 'number', foreground: c.amber },
    ],
    colors: {
      'editor.background': c.paper,
      'editor.foreground': c.ink,
      'editorLineNumber.foreground': c.muted,
      'editorLineNumber.activeForeground': c.ink,
      'editor.lineHighlightBackground': c.grid,
      'editor.lineHighlightBorder': c.grid,
      'editor.selectionBackground': c.pick,
      'editorCursor.foreground': '#' + c.red,
    },
  });
}

const darkQuery = matchMedia('(prefers-color-scheme: dark)');
const themeName = () => (darkQuery.matches ? 'sb-dark' : 'sb-light');
darkQuery.addEventListener('change', () => monaco.editor.setTheme(themeName()));

const editor = monaco.editor.create($('editor'), {
  model: null,
  theme: themeName(),
  automaticLayout: true,
  fontFamily: '"Cascadia Mono", Consolas, "MS Gothic", monospace',
  fontSize: 14,
  minimap: { enabled: false },
  rulers: [80],
  scrollBeyondLastLine: false,
  fixedOverflowWidgets: true,
});
editor.onDidChangeCursorPosition(showStatus);

// ---------- Open files ----------

const isUnsaved = (file) => file.missing || file.model.getAlternativeVersionId() !== file.savedVersion;

// Opens a tab without switching to it.
async function loadFile(path) {
  let file = files.find((other) => other.path === path);
  if (!file) {
    const { text, modified } = await call('file:read', path);
    file = files.find((other) => other.path === path);
    if (!file) {
      const uri = monaco.Uri.from({ scheme: 'project', path: `/${nextId++}/${path}` });
      const model = monaco.editor.createModel(text, languageFor(path), uri);
      file = { path, model, modified, savedVersion: model.getAlternativeVersionId(), missing: false, saving: false, view: null };
      model.onDidChangeContent(showFiles);
      model.onDidChangeEOL?.(showFiles);
      files.push(file);
      showMarkers();
      showFiles();
    }
  }
  return file;
}

async function openFile(path) {
  activate(await loadFile(path));
  editor.focus();
}

function activate(file) {
  if (active && active !== file) active.view = editor.saveViewState();
  active = file;
  editor.setModel(file?.model ?? null);
  if (file?.view) editor.restoreViewState(file.view);
  $('editor').hidden = !file;
  $('welcome').hidden = Boolean(file);
  showFiles();
  markCurrent();
}

function showFiles() {
  const focused = document.activeElement?.closest?.('#tabs [role="tab"]') !== null && $('tabs').contains(document.activeElement);
  $('tabs').replaceChildren(...files.map((file) => {
    const tab = el('button', { type: 'button', role: 'tab', title: file.path, textContent: baseName(file.path) });
    tab.setAttribute('aria-selected', String(file === active));
    tab.tabIndex = file === active ? 0 : -1;
    if (isUnsaved(file)) tab.setAttribute('aria-label', `${baseName(file.path)}, unsaved`);
    tab.onclick = () => activate(file);
    const close = el('button', { type: 'button', className: 'close', textContent: '\u00d7', title: 'Close', 'aria-label': `Close ${baseName(file.path)}` });
    close.onclick = attempt(() => closeFile(file));
    const holder = el('div', { className: 'open-file', role: 'presentation' }, tab, close);
    holder.classList.toggle('active', file === active);
    holder.classList.toggle('unsaved', isUnsaved(file));
    return holder;
  }));
  const current = $('tabs').querySelector('.active');
  current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (focused) current?.querySelector('[role="tab"]').focus();
  call('window:unsaved', files.filter(isUnsaved).map((file) => file.path)).catch(showError);
  showStatus();
}

$('tabs').addEventListener('keydown', (event) => {
  const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
  if (!step || event.target.role !== 'tab') return;
  event.preventDefault();
  activate(files[(files.indexOf(active) + step + files.length) % files.length]);
});

function showStatus() {
  const position = editor.getPosition();
  $('status-file').textContent = active ? active.path : '';
  $('status-info').textContent = active && position
    ? `Line ${position.lineNumber}, column ${position.column}   ${active.model.getEOL() === '\r\n' ? 'CRLF' : 'LF'}   ${active.model.getLanguageId()}`
    : '';
}

// Returns false when the file was left unsaved. An AI cannot answer a dialog, so with ask off
// a conflict is an error instead.
async function save(file, { ask = true, overwrite = false } = {}) {
  if (!file) return false;
  if (file.saving) {
    if (ask) return false;
    throw new Error(`${file.path} is already being saved. Try again.`);
  }
  file.saving = true;
  try {
    const version = file.model.getAlternativeVersionId();
    const text = file.model.getValue(undefined, true);
    let result = await call('file:write', file.path, text, overwrite ? null : file.modified);
    if (result.conflict) {
      if (!ask) throw new Error(`${file.path} was changed on disk by another program, so it was not saved. Your change is in the editor.`);
      if (!(await call('ask:overwrite', baseName(file.path)))) return false;
      result = await call('file:write', file.path, text, null);
    }
    file.modified = result.modified;
    file.savedVersion = version;
    file.missing = false;
  } finally {
    file.saving = false;
  }
  showFiles();
  if (file.path === 'sb.json') await refreshProject();
  return true;
}

async function saveAll() {
  for (const file of files.filter(isUnsaved)) {
    if (!(await save(file))) return false;
  }
  return true;
}

// Asks about unsaved files. Returns false when the user cancels.
async function settle(list) {
  const unsaved = list.filter(isUnsaved);
  if (!unsaved.length) return true;
  const choice = await call('ask:unsaved', unsaved.map((file) => file.path));
  if (choice === 'cancel') return false;
  if (choice === 'save') {
    for (const file of unsaved) if (!(await save(file))) return false;
  }
  return true;
}

function dropFiles(list) {
  const index = files.indexOf(active);
  files = files.filter((file) => !list.includes(file));
  if (list.includes(active)) {
    active = null;
    activate(files[Math.min(index, files.length - 1)] ?? null);
  } else {
    showFiles();
  }
  for (const file of list) file.model.dispose();
}

async function closeFile(file) {
  if (file && (await settle([file]))) dropFiles([file]);
}

// ---------- File tree ----------

let treeRun = 0;
async function showTree() {
  const run = ++treeRun;
  const build = async (folder) => {
    const list = el('ul');
    for (const entry of await call('file:list', folder)) {
      const path = folder ? `${folder}/${entry.name}` : entry.name;
      const button = el('button', { type: 'button', textContent: entry.name, title: path });
      button.dataset.path = path;
      if (entry.folder) button.setAttribute('aria-expanded', String(expanded.has(path)));
      const item = el('li', {}, button);
      if (entry.folder && expanded.has(path)) {
        // The folder may vanish while the tree is being read.
        item.append(await build(path).catch(() => ''));
      }
      list.append(item);
    }
    return list;
  };
  const list = await build('');
  if (run !== treeRun) return;
  const focused = $('tree').contains(document.activeElement) ? document.activeElement.dataset.path : null;
  const top = $('tree').scrollTop;
  $('tree').replaceChildren(list);
  $('tree').scrollTop = top;
  markCurrent();
  if (focused) treeButton(focused)?.focus();
}

const treeButton = (path) => [...$('tree').querySelectorAll('button')].find((button) => button.dataset.path === path);

function markCurrent() {
  for (const button of $('tree').querySelectorAll('button')) {
    if (button.dataset.path === active?.path) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }
}

$('tree').addEventListener('click', attempt(async (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  const { path } = button.dataset;
  if (!button.hasAttribute('aria-expanded')) return openFile(path);
  if (!expanded.delete(path)) expanded.add(path);
  await showTree();
}));

$('tree').addEventListener('contextmenu', attempt(async (event) => {
  event.preventDefault();
  const button = event.target.closest('button');
  const path = button?.dataset.path ?? '';
  const folder = !button || button.hasAttribute('aria-expanded') ? path : parentOf(path);
  const choice = await call('file:menu', !button);
  if (choice === 'new-file') await addEntry(folder, false);
  if (choice === 'new-folder') await addEntry(folder, true);
  if (choice === 'rename') await renameEntry(path);
  if (choice === 'delete') await deleteEntry(path);
}));

$('tree').addEventListener('keydown', attempt(async (event) => {
  const path = event.target.dataset?.path;
  if (path && event.key === 'F2') await renameEntry(path);
  if (path && event.key === 'Delete') await deleteEntry(path);
}));

// Shows a dialog and resolves to true when it was confirmed.
function askDialog(dialog) {
  return new Promise((resolve) => {
    dialog.returnValue = '';
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true });
    dialog.showModal();
  });
}

async function askName(title, button, value = '') {
  $('name-title').textContent = title;
  $('name-ok').textContent = button;
  $('name-input').value = value;
  const answer = askDialog($('name-dialog'));
  $('name-input').setSelectionRange(0, value.lastIndexOf('.') > 0 ? value.lastIndexOf('.') : value.length);
  return (await answer) ? $('name-input').value.trim() : null;
}

async function addEntry(folder, isFolder) {
  const place = folder ? ` in ${folder}` : '';
  const name = await askName(`${isFolder ? 'New folder' : 'New file'}${place}`, 'Create');
  if (!name) return;
  const path = await call('file:create', folder, name, isFolder);
  if (folder) expanded.add(folder);
  await showTree();
  if (isFolder) treeButton(path)?.focus();
  else await openFile(path);
}

async function renameEntry(path) {
  const name = await askName(`Rename ${baseName(path)}`, 'Rename', baseName(path));
  if (!name || name === baseName(path)) return;
  treeButton(await moveEntry(path, name))?.focus();
}

async function moveEntry(path, name) {
  const next = await call('file:rename', path, name);
  const move = (old) => next + old.slice(path.length);
  for (const file of files.filter((other) => isUnder(other.path, path))) {
    file.path = move(file.path);
    monaco.editor.setModelLanguage(file.model, languageFor(file.path));
  }
  for (const folder of [...expanded].filter((other) => isUnder(other, path))) {
    expanded.delete(folder);
    expanded.add(move(folder));
  }
  showFiles();
  await showTree();
  return next;
}

const deleteEntry = (path) => removeEntry(path, true);

async function removeEntry(path, ask) {
  if (!(await call('file:trash', path, ask))) return;
  dropFiles(files.filter((file) => isUnder(file.path, path)));
  await showTree();
}

// ---------- Project ----------

async function showProject(info) {
  const changed = info.root !== project?.root;
  project = info;
  document.title = `${info.name} - SB Editor`;
  $('project').hidden = false;
  $('project-name').textContent = info.name;
  $('project-name').title = info.root;
  $('welcome-title').textContent = 'Pick a file to start editing.';
  $('welcome-text').textContent = 'Your project is on the left. Your devices are on the right.';
  $('welcome-actions').hidden = true;
  showDevice();
  if (info.problem) showError(new Error(info.problem));
  if (changed) {
    expanded.clear();
    dropFiles([...files]);
    expanded.add('src');
    if (!building) showBuild(null);
  }
  await showTree();
}

async function refreshProject() {
  const { root } = project;
  const info = await call('project:info');
  if (info.root !== root || project.root !== root) return;
  project = info;
  $('project-name').textContent = info.name;
  document.title = `${info.name} - SB Editor`;
  showDevice();
}

async function openFolder() {
  if (!(await settle(files))) return;
  const info = await call('project:pick');
  if (info) await showProject(info);
}

async function newProject() {
  if (!(await settle(files))) return;
  $('new-name').value = '';
  $('new-parent').value ||= await call('folder:default');
  $('new-error').hidden = true;
  // Keep the dialog open, with the reason, until the project is made.
  while (await askDialog($('new-dialog'))) {
    const ids = [...$('new-devices').querySelectorAll('input:checked')].map((box) => box.value);
    try {
      const info = await call('project:create', $('new-parent').value, $('new-name').value, ids);
      await showProject(info);
      await openFile('src/app.c');
      return;
    } catch (error) {
      $('new-error').textContent = error.message;
      $('new-error').hidden = false;
    }
  }
}

$('new-devices').append(...devices.map((device) =>
  el('label', {}, el('input', { type: 'checkbox', value: device.id, checked: true }), device.name)));
$('new-browse').onclick = attempt(async () => {
  const folder = await call('folder:pick');
  if (folder) $('new-parent').value = folder;
});

// Picks up changes made by other programs. Files with unsaved edits are left alone.
async function syncFile(file) {
  const { path } = file;
  const moved = () => !files.includes(file) || file.path !== path || file.saving;
  const modified = await call('file:modified', path);
  if (moved()) return;
  if (modified === null) {
    file.missing = true;
  } else if (modified !== file.modified && !isUnsaved(file)) {
    const fresh = await call('file:read', path);
    if (moved() || isUnsaved(file)) return;
    file.model.setValue(fresh.text);
    file.modified = fresh.modified;
    file.savedVersion = file.model.getAlternativeVersionId();
  } else if (file.missing) {
    file.missing = false;
  } else {
    return;
  }
  showFiles();
}

let checking = false;
let checkAgain = false;
async function checkDisk() {
  if (!project) return;
  if (checking) {
    checkAgain = true;
    return;
  }
  checking = true;
  try {
    await showTree();
    await refreshProject();
    for (const file of [...files]) await syncFile(file);
  } finally {
    checking = false;
    if (checkAgain) {
      checkAgain = false;
      attempt(checkDisk)();
    }
  }
}

// ---------- Devices ----------

function svg(icon) {
  const make = (tag, attributes) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    return node;
  };
  const node = make('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  node.append(make('path', { class: 'lcd', d: icon.lcd }), make('path', { d: icon.body }));
  return node;
}

async function setProjectDevice(id, on) {
  project = await call('project:device', id, on);
  showDevice();
}

function pickDevice(id) {
  deviceId = id;
  showDevice();
}

function showDevice() {
  const device = devices.find((other) => other.id === deviceId);
  for (const button of $('device-tabs').children) button.setAttribute('aria-expanded', String(button.dataset.id === deviceId));
  $('device').hidden = !device;
  if (!device) return;

  const parts = [svg(device.icon), el('h2', { textContent: device.name })];
  if (project) {
    const box = el('input', { type: 'checkbox', id: 'device-on', checked: project.devices.includes(device.id) });
    box.onchange = attempt(async () => {
      try {
        await setProjectDevice(device.id, box.checked);
      } finally {
        showDevice();
        $('device-on')?.focus();
      }
    });
    parts.push(el('label', {}, box, 'Use in this project'));
  }
  const screen = el('div', { className: 'screen', textContent: `${device.width} x ${device.height}` });
  const scale = Math.min(232 / device.width, 200 / device.height);
  screen.style.width = `${device.width * scale}px`;
  screen.style.height = `${device.height * scale}px`;
  const list = el('dl');
  const rows = { System: device.system, Processor: device.processor, Memory: device.memory, [device.build ? 'Build tool' : 'Build tool (planned)']: device.buildTool, Emulator: device.emulator };
  for (const [name, value] of Object.entries(rows)) list.append(el('dt', { textContent: name }), el('dd', { textContent: value }));
  if (project && device.build) {
    const button = el('button', { type: 'button', id: 'build-run', className: 'primary', textContent: building ? 'Building...' : 'Build', disabled: building });
    button.onclick = attempt(() => saveAndBuild(device.id));
    const row = el('div', { className: 'device-actions' }, button);
    if (device.run) {
      const run = el('button', { type: 'button', id: 'run', textContent: 'Run', disabled: building });
      run.onclick = attempt(() => saveAndRun(device.id));
      row.append(run);
    }
    if (running?.device === device.id) {
      const stop = el('button', { type: 'button', id: 'stop', textContent: 'Stop', disabled: building });
      stop.onclick = attempt(stopProgram);
      row.append(stop);
    }
    parts.push(row);
  }
  parts.push(screen, list);
  if (!device.build) parts.push(el('p', { className: 'note', textContent: 'SB Editor cannot build for this device yet.' }));
  $('device').replaceChildren(...parts);
}

$('device-tabs').append(...devices.map((device, index) => {
  const button = el('button', { type: 'button', textContent: device.shortName, 'aria-controls': 'device' });
  button.dataset.id = device.id;
  button.style.setProperty('--tab', `var(--${TAB_COLORS[index % TAB_COLORS.length]})`);
  button.onclick = () => pickDevice(deviceId === device.id ? null : device.id);
  return button;
}));

// ---------- Build ----------

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const shortName = (id) => devices.find((device) => device.id === id).shortName;

function goToLine(line, column = 1) {
  editor.setPosition({ lineNumber: Math.min(line, active.model.getLineCount()), column });
  editor.revealLineInCenter(editor.getPosition().lineNumber);
}

// Marks the last build's problems in the open files.
function showMarkers() {
  for (const { path, model } of files) {
    const mine = (lastBuild?.problems ?? []).filter((problem) => problem.path === path && problem.line <= model.getLineCount());
    monaco.editor.setModelMarkers(model, 'build', mine.map(({ line, column, severity, message }) => ({
      message,
      severity: monaco.MarkerSeverity[severity === 'error' ? 'Error' : 'Warning'],
      startLineNumber: line,
      startColumn: column,
      endLineNumber: line,
      endColumn: model.getWordAtPosition({ lineNumber: line, column })?.endColumn ?? column + 1,
    })));
  }
}

function buildTitle({ ok, device, seconds, problems, needs_setup }) {
  if (needs_setup) return 'The build tools are not installed yet.';
  const errors = problems.filter((problem) => problem.severity === 'error').length;
  const warnings = problems.length - errors;
  if (ok) return `Built for ${shortName(device)} in ${seconds} s${warnings ? `, with ${plural(warnings, 'warning')}` : ''}`;
  return `Build for ${shortName(device)} failed${errors ? `: ${plural(errors, 'error')}` : ''}`;
}

function problemRow({ path, line, column, severity, message }) {
  const text = `${severity === 'error' ? 'Error' : 'Warning'}: ${message}`;
  if (!path) return el('li', { textContent: text });
  const button = el('button', { type: 'button' }, el('span', { className: 'where', textContent: `${path}:${line}` }), text);
  button.onclick = attempt(async () => {
    await openFile(path);
    goToLine(line, column);
  });
  return el('li', {}, button);
}

// Shows a build's result under the title, or its own. Hides the panel when given neither.
function showBuild(result, title = '') {
  lastBuild = result;
  showMarkers();
  $('build').hidden = !result && !title;
  $('build-title').textContent = title || (result ? buildTitle(result) : '');
  $('build-setup').hidden = !result?.needs_setup;
  $('build-reveal').hidden = !result?.ok;
  $('build-close').hidden = building;
  const problems = result?.problems ?? [];
  $('build-list').replaceChildren(
    ...problems.map(problemRow),
    ...(result?.files ?? []).map((file) => el('li', { textContent: `${file.path} (${(file.bytes / 1024).toFixed(1)} KB)` })),
  );
  // The full output only helps when the list does not explain the failure.
  const unclear = result && !result.ok && !result.needs_setup && !problems.some((problem) => problem.severity === 'error');
  $('build-log').hidden = !unclear;
  $('build-log').textContent = unclear ? result.log : '';
}

// Runs a build or the setup with the Build button turned off.
async function whileBuilding(title, action) {
  if (building) throw new Error('The build tools are already running. Wait for them to finish.');
  const root = project?.root;
  let result = null;
  building = true;
  showBuild(null, title);
  showDevice();
  try {
    result = await action();
    return result;
  } finally {
    building = false;
    // The user may have opened another project meanwhile.
    showBuild(result?.problems && project?.root === root ? result : null);
    showDevice();
  }
}

const build = (id) => whileBuilding(`Building for ${shortName(id)}...`, () => call('build:run', id));

// Builds, then starts the program in the emulator.
async function run(id) {
  let started = null;
  const result = await whileBuilding(`Building for ${shortName(id)}...`, async () => {
    const built = await call('build:run', id);
    if (!built.ok) return built;
    showBuild(null, `Starting the emulated ${shortName(id)}...`);
    try {
      started = await call('emulator:run', id);
    } finally {
      // After a failed start the device can still be open, and then Stop closes it.
      running = await call('emulator:status');
    }
    return built;
  });
  if (!started) return { ...result, running: null };
  if (lastBuild === result) showBuild(result, `${started.program} is running on the emulated ${shortName(id)}`);
  return { ...result, running: started };
}

async function saveAndRun(id) {
  if (!(await call('emulator:ready', id)) && !(await setupEmulator(id))) return;
  if (await saveAll()) await run(id);
}

// The device a menu command is for: the one on screen, or else the project's first that can do it.
function deviceFor(ability, verb) {
  const able = devices.filter((device) => device[ability]);
  const device = able.find((other) => other.id === deviceId) ?? able.find((other) => project?.devices.includes(other.id));
  if (!device) throw new Error(`SB Editor can only ${verb} the ${able.map((other) => other.shortName).join(' and the ')} so far. Open the tab of one of them first.`);
  return device.id;
}

async function runCommand() {
  if (!project) throw new Error('Open a project first.');
  await saveAndRun(deviceFor('run', 'run programs for'));
}

const stopProgram = () => call('emulator:stop');

async function setupEmulator(id) {
  const names = await call('emulator:setup', id);
  if (names && !building) showBuild(null, `The emulator is ready for the ${names.join(', ')}.`);
  return names;
}

// Tells the panel that the emulated device closed.
onEmulator((status) => {
  running = status;
  if (!building && lastBuild) showBuild(lastBuild);
  showDevice();
});

async function saveAndBuild(id) {
  if (await saveAll()) await build(id);
}

async function buildCommand() {
  if (!project) throw new Error('Open a project first.');
  await saveAndBuild(deviceFor('build', 'build for'));
}

async function setupBuild() {
  if (await whileBuilding('Setting up the build tools. This can take a few minutes...', () => call('build:setup'))) {
    showBuild(null, 'The build tools are ready.');
  }
}

$('build-setup').onclick = attempt(setupBuild);
$('build-close').onclick = () => showBuild(null);
$('build-reveal').onclick = attempt(() => call('file:reveal', lastBuild.files[0].path));

// ---------- Commands ----------

const editorAction = (id) => () => {
  if (!active) return;
  editor.focus();
  editor.trigger('menu', id, null);
};
// Undo from the menu also has to work in the dialogs' text boxes.
const undoAction = (id) => () => {
  if (document.querySelector('dialog[open]')) document.execCommand(id);
  else editorAction(id)();
};

const commands = {
  'new-project': newProject,
  'open-folder': openFolder,
  'new-file': () => (project ? addEntry(active ? parentOf(active.path) : '', false) : newProject()),
  save: () => save(active),
  'save-all': saveAll,
  'save-all-and-close': async () => { if (await saveAll()) await call('window:close'); },
  'close-file': () => closeFile(active),
  build: buildCommand,
  'setup-build': setupBuild,
  run: runCommand,
  stop: stopProgram,
  'setup-emulator': () => setupEmulator(deviceFor('run', 'run programs for')),
  undo: undoAction('undo'),
  redo: undoAction('redo'),
  find: editorAction('actions.find'),
  replace: editorAction('editor.action.startFindReplaceAction'),
};
const inDialog = new Set(['undo', 'redo', 'save-all-and-close']);

onCommand(attempt(async (name) => {
  if (document.querySelector('dialog[open]') && !inDialog.has(name)) return;
  await commands[name]?.();
}));
onChanged(attempt(checkDisk));
$('add-file').onclick = attempt(commands['new-file']);
$('start-new').onclick = attempt(newProject);
$('start-open').onclick = attempt(openFolder);

// ---------- AI access ----------

async function state() {
  const selection = editor.getSelection();
  return {
    project: project && { name: project.name, folder: project.root, devices: project.devices, problem: project.problem },
    open_files: files.map((file) => ({ path: file.path, unsaved: isUnsaved(file) })),
    on_screen: active && {
      path: active.path,
      language: active.model.getLanguageId(),
      line: editor.getPosition()?.lineNumber,
      column: editor.getPosition()?.column,
      selected_text: selection ? active.model.getValueInRange(selection) : '',
    },
    device_panel: deviceId,
    last_build: lastBuild && { device: lastBuild.device, ok: lastBuild.ok, problems: lastBuild.problems },
    running: await call('emulator:status'),
    open_dialog: document.querySelector('dialog[open] h2')?.textContent ?? null,
    theme: await call('theme:get'),
  };
}

const tools = agentTools({
  call, state, commands, isUnsaved, isUnder,
  project: () => project,
  files: () => files,
  active: () => active,
  loadFile, openFile, syncFile, save, dropFiles, showTree, moveEntry, removeEntry,
  showProject, refreshProject, setProjectDevice, pickDevice, goToLine, build, run,
});

// One request at a time, so two edits never mix.
let agentQueue = Promise.resolve();
onAgent((tool, args) => {
  const result = agentQueue.then(() => {
    $('status-ai').textContent = `AI: ${tool}${args.path ? ` ${args.path}` : ''}`;
    return tools[tool](args);
  });
  agentQueue = result.catch(() => {});
  return result;
});

showDevice();
attempt(async () => {
  try {
    const info = await call('project:last');
    if (info) await showProject(info);
  } finally {
    await call('window:ready');
  }
})();
