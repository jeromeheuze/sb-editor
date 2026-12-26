// File access for the open project. Every path from the window is relative to the project folder
// and is checked here, so the window can never reach files outside it.
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const devices = require('../devices.json');

const CONFIG = 'sb.json';
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_LISTED = 2000;
const HIDDEN = new Set(['.git', 'node_modules']);
const BAD_NAME = /[<>:"/\\|?*\x00-\x1f]|[. ]$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

function isInside(root, target) {
  const rel = path.relative(root, target);
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

async function resolveInside(root, rel) {
  const target = path.resolve(root, String(rel));
  if (!isInside(root, target)) throw new Error('That path is outside the project.');
  // Follow links on the part that exists, so a link cannot lead out of the project.
  const realRoot = await fs.realpath(root);
  let existing = target;
  for (;;) {
    try {
      if (!isInside(realRoot, await fs.realpath(existing))) throw new Error('That path links outside the project.');
      return target;
    } catch (error) {
      if (error.code !== 'ENOENT' || existing === root) throw error;
      existing = path.dirname(existing);
    }
  }
}

function checkName(name) {
  const clean = String(name).trim();
  if (!clean || BAD_NAME.test(clean)) throw new Error(`"${clean}" is not a valid name.`);
  return clean;
}

function checkDevices(ids) {
  return devices.map((device) => device.id).filter((id) => ids.includes(id));
}

async function list(root, rel) {
  const entries = await fs.readdir(await resolveInside(root, rel), { withFileTypes: true });
  return entries
    .filter((entry) => !HIDDEN.has(entry.name) && (entry.isFile() || entry.isDirectory()))
    .map((entry) => ({ name: entry.name, folder: entry.isDirectory() }))
    .sort((a, b) => b.folder - a.folder || a.name.localeCompare(b.name));
}

// The path as it is spelled on disk, so one file never has two names.
async function canonical(root, rel) {
  const target = await resolveInside(root, String(rel).replaceAll('\\', '/'));
  let result = path.relative(root, target);
  try {
    result = path.relative(await fs.realpath(root), await fs.realpath(target));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (!result) throw new Error('That is the project folder itself.');
  return result.split(path.sep).join('/');
}

async function tree(root) {
  const found = [];
  const walk = async (folder) => {
    for (const entry of await list(root, folder)) {
      if (found.length >= MAX_LISTED) return;
      const rel = folder ? `${folder}/${entry.name}` : entry.name;
      found.push(entry.folder ? `${rel}/` : rel);
      if (entry.folder) await walk(rel);
    }
  };
  await walk('');
  return { files: found, complete: found.length < MAX_LISTED };
}

// Modified time, or null when the file does not exist.
async function modified(root, rel) {
  try {
    return (await fs.stat(await resolveInside(root, rel))).mtimeMs;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function read(root, rel) {
  const file = await resolveInside(root, rel);
  const stat = await fs.stat(file);
  if (stat.size > MAX_BYTES) throw new Error('This file is larger than 5 MB, so it was not opened.');
  const bytes = await fs.readFile(file);
  if (bytes.includes(0)) throw new Error('This is not a text file, so it was not opened.');
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    return { text, modified: stat.mtimeMs };
  } catch {
    // Opening it anyway would damage the text on save. Old Japanese source is often Shift-JIS.
    throw new Error('This file is not UTF-8 text (it may be Shift-JIS), so it was not opened.');
  }
}

// `expected` is the modified time the window last saw, or null to write regardless.
async function write(root, rel, text, expected) {
  const file = await resolveInside(root, rel);
  const current = await modified(root, rel);
  if (expected !== null && current !== null && current !== expected) return { conflict: true };
  if (current === null) {
    path.relative(root, file).split(path.sep).forEach(checkName);
    await fs.mkdir(path.dirname(file), { recursive: true });
  }
  await fs.writeFile(file, text, 'utf8');
  return { modified: (await fs.stat(file)).mtimeMs };
}

async function create(root, folder, name, isFolder) {
  const rel = path.join(folder, checkName(name));
  const target = await resolveInside(root, rel);
  try {
    if (isFolder) await fs.mkdir(target);
    else await fs.writeFile(target, '', { flag: 'wx' });
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error(`"${name}" already exists.`);
    throw error;
  }
  return rel.split(path.sep).join('/');
}

async function rename(root, rel, name) {
  const from = await resolveInside(root, rel);
  const toRel = path.join(path.dirname(rel), checkName(name));
  const to = await resolveInside(root, toRel);
  const sameFile = from.toLowerCase() === to.toLowerCase();
  if (!sameFile && (await modified(root, toRel)) !== null) throw new Error(`"${name}" already exists.`);
  await fs.rename(from, to);
  return toRel.split(path.sep).join('/');
}

async function readConfig(root) {
  let text;
  try {
    text = await fs.readFile(path.join(root, CONFIG), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
  let config;
  try {
    config = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('sb.json is not valid JSON.');
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('sb.json must hold an object.');
  return config;
}

async function info(root) {
  const base = { root, name: path.basename(root) || root, devices: [] };
  try {
    const config = await readConfig(root);
    return {
      ...base,
      name: typeof config.name === 'string' && config.name ? config.name : base.name,
      devices: checkDevices(Array.isArray(config.devices) ? config.devices : []),
    };
  } catch (error) {
    return { ...base, problem: error.message };
  }
}

// The project's name as a file name that build scripts and old devices can handle.
// Palm OS allows 31 characters.
async function programName(root) {
  return (await info(root)).name.replace(/[^A-Za-z0-9 _-]/g, '').replace(/ +/g, ' ').slice(0, 31).trim() || 'App';
}

// Palm OS tells programs apart by a code of four characters. It comes from the name, unless sb.json
// has a "palmCreator". Codes in lower case belong to Palm, so this one starts with a capital.
async function palmCreator(root) {
  const { palmCreator: chosen } = await readConfig(root);
  if (chosen !== undefined) {
    if (!/^[A-Za-z0-9]{4}$/.test(chosen) || /^[a-z0-9]{4}$/.test(chosen)) throw new Error('"palmCreator" in sb.json must be four letters or digits, with at least one capital.');
    return chosen;
  }
  const hash = crypto.createHash('sha256').update(await programName(root)).digest();
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return letters[hash[0] % 26] + [1, 2, 3].map((index) => letters[hash[index] % letters.length]).join('');
}

async function setDevice(root, id, on) {
  if (!devices.some((device) => device.id === id)) throw new Error('Unknown device.');
  const config = await readConfig(root);
  const chosen = new Set(Array.isArray(config.devices) ? config.devices : []);
  if (on) chosen.add(id);
  else chosen.delete(id);
  const next = { name: path.basename(root), ...config, devices: [...chosen] };
  await fs.writeFile(await resolveInside(root, CONFIG), JSON.stringify(next, null, 2) + '\n');
  return info(root);
}

async function createProject(parent, name, ids) {
  const clean = checkName(name);
  const root = path.join(parent, clean);
  try {
    await fs.mkdir(root);
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error(`"${clean}" already exists in that folder.`);
    throw error;
  }
  const files = {
    [CONFIG]: JSON.stringify({ name: clean, devices: checkDevices(ids) }, null, 2) + '\n',
    'AGENTS.md': agentGuide(clean),
    'CLAUDE.md': '@AGENTS.md\n',
    'src/app.h': STARTER_H,
    'src/app.c': STARTER_C,
    '.gitignore': 'build/\n',
  };
  if (devices.some((device) => ids.includes(device.id) && device.system.startsWith('Windows'))) files['src/wince/main.c'] = starterWince(clean);
  if (devices.some((device) => ids.includes(device.id) && device.system.startsWith('Palm'))) files['src/palm/main.c'] = starterPalm(clean);
  for (const [file, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), text);
  }
  return root;
}

const agentGuide = (name) => `# ${name}

An app for vintage handhelds, made with SB Editor. Notes for AI helpers:

- \`sb.json\` lists the devices this app is for. SB Editor's \`list_devices\` tool gives their specs.
- If the SB Editor tools are available, use them to change files, so the user sees each change and can undo it.
- Write plain C89. These compilers and devices are old.
- Keep shared logic in \`src/app.c\` free of Windows CE and Palm OS calls. Windows CE code goes in
  \`src/wince/\`, where \`main.c\` holds \`WinMain\`. Palm OS code goes in \`src/palm/\`, where \`main.c\` holds \`PilotMain\`.
- Palm programs are built with Grimpalm (https://github.com/grimace-sdk/grimpalm). It has part of the Palm OS functions and a
  small C library without \`sprintf\`, so read its README before using others. Coordinates are 160 x 160 unless you ask for more.
- Memory is small and processors are slow. Avoid large buffers and needless work.
- Screens differ in size and shape, so do not hard-code one layout.
- Build with SB Editor's \`build\` tool after a change, and fix what it reports. Results go to \`build/\`. It works for the
  devices that have \`build\` in \`list_devices\`.
- A build that passes does not prove the app works. Try it with \`run\`, look at it with \`device_screen\`, and use it with
  \`device_tap\`, \`device_type\` and \`device_key\`. The emulator can differ from the real device, so say which one you used.
`;

const STARTER_H = `#ifndef APP_H
#define APP_H

/* Logic shared by every device. Keep Windows CE and Palm OS calls out of here. */

typedef struct {
    int taps;
} App;

void app_init(App *app);
void app_tap(App *app);

#endif
`;

const STARTER_C = `#include "app.h"

void app_init(App *app)
{
    app->taps = 0;
}

void app_tap(App *app)
{
    app->taps++;
}
`;

const starterWince = (name) => `#include <windows.h>
#include "app.h"

static App app;

static void paint(HWND window)
{
    PAINTSTRUCT ps;
    RECT area;
    WCHAR text[32];
    HDC dc = BeginPaint(window, &ps);

    GetClientRect(window, &area);
    wsprintfW(text, L"Taps: %d", app.taps);
    DrawTextW(dc, text, -1, &area, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
    EndPaint(window, &ps);
}

static LRESULT CALLBACK on_message(HWND window, UINT message, WPARAM wparam, LPARAM lparam)
{
    switch (message) {
    case WM_PAINT:
        paint(window);
        return 0;
    case WM_LBUTTONDOWN:
        app_tap(&app);
        InvalidateRect(window, NULL, TRUE);
        return 0;
    case WM_KEYDOWN:
        if (wparam == VK_ESCAPE)
            DestroyWindow(window);
        return 0;
    case WM_DESTROY:
        PostQuitMessage(0);
        return 0;
    }
    return DefWindowProcW(window, message, wparam, lparam);
}

int WINAPI WinMain(HINSTANCE instance, HINSTANCE previous, LPWSTR command_line, int show)
{
    static const WCHAR class_name[] = L"${name}";
    WNDCLASSW window_class = {0};
    HWND window;
    MSG message;

    /* Closing a window on Windows Mobile only hides it, so show it again if it is running. */
    window = FindWindowW(class_name, NULL);
    if (window) {
        SetForegroundWindow((HWND)((ULONG)window | 1));
        return 0;
    }

    window_class.lpfnWndProc = on_message;
    window_class.hInstance = instance;
    window_class.hbrBackground = (HBRUSH)GetStockObject(WHITE_BRUSH);
    window_class.lpszClassName = class_name;
    if (!RegisterClassW(&window_class))
        return 1;

    app_init(&app);
    window = CreateWindowExW(0, class_name, class_name, WS_VISIBLE | WS_SYSMENU,
                             CW_USEDEFAULT, CW_USEDEFAULT, CW_USEDEFAULT, CW_USEDEFAULT,
                             NULL, NULL, instance, NULL);
    if (!window)
        return 1;

    while (GetMessageW(&message, NULL, 0, 0) > 0) {
        TranslateMessage(&message);
        DispatchMessageW(&message);
    }
    return (int)message.wParam;
}
`;

const starterPalm = (name) => `#include <PalmOS.h>
#include "app.h"

static App app;

/* There is no sprintf here, so write the number by hand. Returns the text's length. */
static Int16 taps_text(char *text)
{
    static const char label[] = "Taps: ";
    char digits[12];
    int value = app.taps;
    int count = 0;
    Int16 length = 0;

    while (label[length]) {
        text[length] = label[length];
        length++;
    }
    do {
        digits[count++] = (char)('0' + value % 10);
        value /= 10;
    } while (value);
    while (count)
        text[length++] = digits[--count];
    return length;
}

static void draw(void)
{
    char text[20];

    WinDrawChars(text, taps_text(text), 60, 75);
}

UInt32 PilotMain(UInt16 command, MemPtr parameters, UInt16 flags)
{
    EventType event;
    FormType *form;

    (void)parameters;
    (void)flags;
    if (command != sysAppLaunchCmdNormalLaunch)
        return 0;

    app_init(&app);
    form = FrmNewForm(1000, "${name.replace(/[^\x20-\x7e]/g, '').slice(0, 31).trim() || 'App'}", 0, 0, 160, 160, false, 0, 0, 0);
    FrmSetActiveForm(form);
    FrmDrawForm(form);
    draw();

    do {
        EvtGetEvent(&event, evtWaitForever);
        if (SysHandleEvent(&event))
            continue;
        /* The title takes the top 15 lines. The writing area starts at 160. */
        if (event.eType == penDownEvent && event.screenY > 15 && event.screenY < 160) {
            app_tap(&app);
            draw();
        }
    } while (event.eType != appStopEvent);

    FrmCloseAllForms();
    return 0;
}
`;

module.exports = { canonical, tree, list, modified, read, write, create, rename, info, programName, palmCreator, setDevice, createProject, resolveInside };
