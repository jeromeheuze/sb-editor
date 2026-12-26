// File access for the open project. Every path from the window is relative to the project folder
// and is checked here, so the window can never reach files outside it.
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
  await fs.mkdir(path.join(root, 'src'));
  const files = {
    [CONFIG]: JSON.stringify({ name: clean, devices: checkDevices(ids) }, null, 2) + '\n',
    'AGENTS.md': agentGuide(clean),
    'CLAUDE.md': '@AGENTS.md\n',
    'src/app.h': STARTER_H,
    'src/app.c': STARTER_C,
  };
  for (const [file, text] of Object.entries(files)) await fs.writeFile(path.join(root, file), text);
  return root;
}

const agentGuide = (name) => `# ${name}

An app for vintage handhelds, made with SB Editor. Notes for AI helpers:

- \`sb.json\` lists the devices this app is for. SB Editor's \`list_devices\` tool gives their specs.
- If the SB Editor tools are available, use them to change files, so the user sees each change and can undo it.
- Write plain C89. These compilers and devices are old.
- Keep shared logic in \`src/app.c\` free of Windows CE and Palm OS calls. Put screen code in a file per system.
- Memory is small and processors are slow. Avoid large buffers and needless work.
- Screens differ in size and shape, so do not hard-code one layout.
- There is no build step yet. Do not say that something builds or runs until it has been tried.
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

module.exports = { canonical, tree, list, modified, read, write, create, rename, info, setDevice, createProject, resolveInside };
