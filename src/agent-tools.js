// The tools an AI can use. mcp.js offers them, src/renderer/agent.js and src/main/agent.js run them.
const devices = require('./devices.json');

const ids = devices.map((device) => device.id);
const runnable = devices.filter((device) => device.run).map((device) => device.id);
const buildable = devices.filter((device) => device.build).map((device) => device.id);
const path = { type: 'string', description: 'Path inside the project, such as src/app.c' };
const spot = (description) => ({ type: 'integer', minimum: 0, description });
const flag = (description) => ({ type: 'boolean', description });

function tool(name, description, properties = {}, required = [], hints = {}) {
  return { name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false }, annotations: { openWorldHint: false, ...hints } };
}
const readOnly = { readOnlyHint: true };
const destructive = { destructiveHint: true };

module.exports = [
  tool('get_state', 'What the editor shows now: project, open files, unsaved files, cursor, selected text, device panel and theme. Start here.', {}, [], readOnly),
  tool('screenshot', 'A picture of the editor window.', {}, [], readOnly),
  tool('list_devices', 'The supported handhelds with system, processor, memory, screen size, build tool and emulator. SB Editor can build for the ones that have "build".', {}, [], readOnly),

  tool('open_project', 'Open a folder as the project. Fails if files are unsaved, unless discard_unsaved is true.', {
    folder: { type: 'string', description: 'Full path of the folder' },
    discard_unsaved: flag("Throw away the user's unsaved changes. Ask the user first."),
  }, ['folder'], destructive),
  tool('create_project', 'Make a new project folder with a C starter, then open it.', {
    parent: { type: 'string', description: 'Full path of the folder to make it in' },
    name: { type: 'string' },
    devices: { type: 'array', items: { type: 'string', enum: ids } },
    discard_unsaved: flag("Throw away the user's unsaved changes. Ask the user first."),
  }, ['parent', 'name', 'devices'], destructive),
  tool('set_project_device', 'Turn a device on or off for this project.', { device: { type: 'string', enum: ids }, on: { type: 'boolean' } }, ['device', 'on']),

  tool('list_files', 'Every file and folder in the project. Folders end with /.', {}, [], readOnly),
  tool('read_file', 'Read a text file. Shows unsaved edits if it is open in the editor.', {
    path,
    first_line: { type: 'integer', minimum: 1 },
    last_line: { type: 'integer', minimum: 1 },
  }, ['path'], readOnly),
  tool('edit_file', 'Replace one piece of text in a file. The user can undo it with Ctrl+Z. It is saved, unless the user already had unsaved edits in that file.', {
    path,
    old_text: { type: 'string', description: 'Must appear exactly once in the file' },
    new_text: { type: 'string' },
  }, ['path', 'old_text', 'new_text']),
  tool('write_file', 'Create a file, or replace all of its text. Saved and undoable in the same way as edit_file.', { path, text: { type: 'string' } }, ['path', 'text']),
  tool('create_folder', 'Create a folder inside an existing one.', { path }, ['path']),
  tool('rename', 'Give a file or folder a new name in the same place.', { path, name: { type: 'string' } }, ['path', 'name']),
  tool('delete', 'Move a file or folder to the Recycle Bin. Fails if it holds unsaved edits, unless discard_unsaved is true.', {
    path,
    discard_unsaved: flag("Throw away the user's unsaved changes. Ask the user first."),
  }, ['path'], destructive),

  tool('build', 'Build the project from the files on disk. Returns errors and warnings with file and line, and the .exe and .cab, or the .prc, when it works. Takes about 10 seconds. It does not run the program: use run for that.', { device: { type: 'string', enum: buildable } }, ['device']),

  tool('run', 'Build the project, then start it on an emulated device. Replaces the program that was running. Takes about 20 seconds. It returns once the program has started, so look at device_screen to see whether it works.', { device: { type: 'string', enum: runnable } }, ['device']),
  tool('stop', 'Close the emulated device and the program on it.', {}, []),
  tool('device_screen', 'A picture of the emulated device\'s screen, at its real size. Its pixels are the coordinates for device_tap. On a Palm it also shows the writing area and the buttons below the screen, and you can tap those too. The house is Home.', {}, [], readOnly),
  tool('device_tap', 'Tap the emulated screen with the stylus. Give to_x and to_y to drag instead.', {
    x: spot('Pixels from the left'),
    y: spot('Pixels from the top'),
    hold: flag('Tap and hold, which opens a menu in many programs'),
    to_x: spot('Where a drag ends'),
    to_y: spot('Where a drag ends'),
  }, ['x', 'y']),
  tool('device_type', 'Type text on the emulated device, at most 60 characters. A program gets no keys until it has been tapped once. Not available on a Palm.', { text: { type: 'string' } }, ['text']),
  tool('device_key', 'Press one key on the emulated device. On Windows CE, a program gets no keys until it has been tapped once. A Palm only has up, down, left, right and enter, which is the middle of the navigator.', { key: { type: 'string', enum: ['enter', 'escape', 'backspace', 'tab', 'space', 'up', 'down', 'left', 'right'] } }, ['key']),

  tool('open_file', 'Show a file to the user, at a line if given.', { path, line: { type: 'integer', minimum: 1 } }, ['path']),
  tool('save', 'Save one file, or every unsaved file when no path is given.', {
    path,
    overwrite: flag('Replace changes another program made on disk'),
  }),
  tool('close_file', 'Close a tab. Fails if it is unsaved, unless discard_unsaved is true.', {
    path,
    discard_unsaved: flag("Throw away the user's unsaved changes. Ask the user first."),
  }, ['path'], destructive),
  tool('run_command', 'Undo or redo in the file on screen, or open its find or replace box.', { command: { type: 'string', enum: ['undo', 'redo', 'find', 'replace'] } }, ['command']),
  tool('show_device', 'Open the panel for a device, or close it when no device is given.', { device: { type: 'string', enum: ids } }),
  tool('set_theme', 'Change the look of the editor.', { theme: { type: 'string', enum: ['system', 'light', 'dark'] } }, ['theme']),
];
