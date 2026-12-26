// Runs built programs on an emulated device. cerf.js handles Windows CE and palm.js Palm OS.
// Only one device runs at a time, so taps and pictures always mean that one.
const devices = require('../devices.json');
const cerf = require('./cerf');
const palm = require('./palm');

const kinds = { cerf, cloudpilot: palm };
let current = null;
let starting = false;

function kindFor(id) {
  const kind = kinds[devices.find((device) => device.id === id)?.run?.with];
  if (!kind) throw new Error('SB Editor cannot run programs for that device yet.');
  return kind;
}

async function start(id, settings, root, onExit) {
  if (starting) throw new Error('The emulator is already starting.');
  const kind = kindFor(id);
  starting = true;
  try {
    if (current && current !== kind && current.status()) await current.stop();
    current = kind;
    return await kind.start(settings, root, id, onExit);
  } finally {
    starting = false;
  }
}

const status = () => current?.status() ?? null;

function running() {
  if (!status()) throw new Error('No program is running in the emulator. Run one first.');
  return current;
}

module.exports = {
  kindFor,
  start,
  status,
  stop: async () => running().stop(),
  screen: async () => running().screen(),
  tap: async (where) => running().tap(where),
  type: async (text) => running().type(text),
  key: async (name) => running().key(name),
  closeWindow: () => palm.closeWindow(),
};
