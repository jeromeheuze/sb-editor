// Builds projects with the scripts in toolchain/. On Windows they run in WSL.
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const devices = require('../devices.json');
const project = require('./project');

const SCRIPTS = path.join(__dirname, '../../toolchain');
const BUILD_LIMIT = 3 * 60 * 1000;
const SETUP_LIMIT = 20 * 60 * 1000;
const MAX_LOG = 20000;
const NEEDS_UBUNTU = 'Building needs Ubuntu in WSL. Run "wsl --install -d Ubuntu" in PowerShell, then try again.';

let busy = false;

// The default WSL system may be Docker's or Podman's, so Ubuntu is picked by name.
async function findUbuntu() {
  try {
    const { stdout } = await promisify(execFile)('wsl.exe', ['--list', '--quiet'], { env: { ...process.env, WSL_UTF8: '1' }, windowsHide: true, timeout: 20000 });
    const names = stdout.split(/\r?\n/).map((name) => name.trim());
    return names.find((name) => name === 'Ubuntu') ?? names.find((name) => name.startsWith('Ubuntu')) ?? null;
  } catch {
    return null;
  }
}

async function run(script, args, limit) {
  const windows = process.platform === 'win32';
  const ubuntu = windows && (await findUbuntu());
  if (windows && !ubuntu) throw new Error(NEEDS_UBUNTU);
  return new Promise((resolve, reject) => {
    const env = { ...process.env, WSL_UTF8: '1', WSLENV: [process.env.WSLENV, 'SB_TOOLCHAIN', 'SB_BUILD_CACHE'].filter(Boolean).join(':') };
    const child = windows
      ? spawn('wsl.exe', ['--distribution', ubuntu, '--cd', SCRIPTS, '--exec', 'bash', `./${script}`, ...args], { env, windowsHide: true })
      : spawn('bash', [path.join(SCRIPTS, script), ...args], { env });
    let output = '';
    let late = false;
    const timer = setTimeout(() => { late = true; child.kill(); }, limit);
    child.stdin.on('error', () => {});
    child.stdin.end();
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8');
      stream.on('data', (text) => { output += text; });
    }
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (late) reject(new Error('It took too long, so it was stopped.'));
      else resolve({ code, output: output.replaceAll('\r\n', '\n') });
    });
  });
}

async function alone(action) {
  if (busy) throw new Error('The build tools are already running. Wait for them to finish.');
  busy = true;
  try {
    return await action();
  } finally {
    busy = false;
  }
}

// Turns compiler output into a list. Paths become relative to the project.
function findProblems(output) {
  const source = output.match(/^SB-SOURCE (.*)$/m)?.[1];
  const problems = [];
  for (const line of output.split('\n')) {
    const placed = line.match(/^(.+?):(\d+):(\d+): (?:fatal )?(error|warning): (.*)$/);
    const other = line.match(/^(?:\S*\/)?(?:ld\.lld|lld|clang|llvm-rc): (error|warning): (.*)$/);
    if (placed) {
      const [, file, row, column, severity, message] = placed;
      if (source && file.startsWith(source)) {
        problems.push({ path: `src/${file.slice(source.length)}`, line: Number(row), column: Number(column), severity, message });
      } else {
        problems.push({ path: null, line: null, column: null, severity, message: `${message} (${file}:${row})` });
      }
    } else if (other) {
      problems.push({ path: null, line: null, column: null, severity: other[1], message: other[2] });
    }
  }
  return problems;
}

// Where each system's own code sits, and what a build makes.
const PLATFORMS = {
  palmos: { source: 'src/palm', main: 'PilotMain', system: 'Palm OS', outputs: ['prc'] },
  wince: { source: 'src/wince', main: 'WinMain', system: 'Windows CE', outputs: ['exe', 'cab'] },
};

async function hasSource(root, folder) {
  try {
    return (await project.list(root, folder)).some((entry) => entry.name.endsWith('.c'));
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

function build(root, id) {
  return alone(async () => {
    const device = devices.find((other) => other.id === id);
    if (!device?.build) throw new Error(`SB Editor cannot build for ${device ? `the ${device.shortName}` : 'that device'} yet.`);
    const { source, main, system, outputs } = PLATFORMS[device.build.platform] ?? PLATFORMS.wince;
    if (!(await hasSource(root, source))) throw new Error(`There is no C file in ${source}. A ${system} program needs one with ${main} in it. New projects for the ${device.shortName} start with one.`);
    const folder = `build/${id}`;
    await project.resolveInside(root, folder);
    const name = await project.programName(root);
    const { arch, version, platform } = device.build;
    const began = Date.now();
    const { code, output } = await run('build.sh', [root, name, id, arch, version, platform, ...(platform === 'palmos' ? [await project.palmCreator(root)] : [])], BUILD_LIMIT);
    if (code === 3) return { ok: false, device: id, needs_setup: true, problems: [], files: [], log: '' };
    if (!output.includes('SB-STARTED')) throw new Error(`Ubuntu in WSL did not start. ${output.trim().slice(0, 300)}`);
    const files = [];
    if (code === 0) {
      for (const file of outputs.map((kind) => `${folder}/${name}.${kind}`)) {
        files.push({ path: file, bytes: (await fs.stat(path.join(root, file))).size });
      }
    }
    const log = output.split('\n').filter((line) => !/^SB-|^\[ *\d+%\]|^gmake/.test(line)).join('\n').trim();
    return { ok: code === 0, device: id, seconds: Math.round((Date.now() - began) / 100) / 10, files, problems: findProblems(output), log: log.slice(-MAX_LOG) };
  });
}

const setup = () => alone(async () => {
  const { code, output } = await run('setup.sh', [], SETUP_LIMIT);
  if (code !== 0) throw new Error(`The build tools were not installed. ${output.trim().slice(-400)}`);
});

module.exports = { build, setup, findProblems };
