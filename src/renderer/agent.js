// Runs an AI's requests in the window, so the user sees each change and can undo it.
import devices from '../devices.json';

export function agentTools(app) {
  const { call } = app;

  const needProject = () => {
    if (!app.project()) throw new Error('No project is open. Use open_project or create_project.');
  };
  // One spelling per file, so src\APP.C and src/app.c share a tab.
  const real = (path) => {
    needProject();
    return call('file:canonical', path);
  };
  const find = (path) => app.files().find((file) => file.path === path);

  const mayDiscard = (files, allowed) => {
    const unsaved = files.filter(app.isUnsaved).map((file) => file.path);
    if (unsaved.length && !allowed) throw new Error(`Unsaved changes in ${unsaved.join(', ')}. Save them, or ask the user before discarding them.`);
  };

  const change = async (file, edit) => {
    const hadEdits = app.isUnsaved(file);
    file.model.pushStackElement();
    file.model.pushEditOperations([], [edit], () => null);
    file.model.pushStackElement();
    if (hadEdits) return { path: file.path, saved: false, note: 'The user had unsaved edits in this file, so it was changed but not saved.' };
    await app.save(file, { ask: false });
    return { path: file.path, saved: true };
  };

  // Opens a file in a background tab with the newest text from disk.
  const load = async (path) => {
    const open = find(path);
    if (open) await app.syncFile(open);
    return open ?? app.loadFile(path);
  };

  const buildWith = async (action, device) => {
    needProject();
    const unsaved = app.files().filter(app.isUnsaved).map((file) => file.path);
    if (unsaved.length) throw new Error(`Unsaved changes in ${unsaved.join(', ')}. Save them first, so the build includes them.`);
    const result = await action(device);
    if (result.needs_setup) throw new Error('The build tools are not installed. Ask the user to choose Tools > Set up build tools.');
    return result;
  };

  return {
    get_state: () => app.state(),
    list_devices: () => devices.map(({ icon, ...device }) => device),

    open_project: async ({ folder, discard_unsaved }) => {
      mayDiscard(app.files(), discard_unsaved);
      await app.showProject(await call('project:open', folder));
      return app.state();
    },
    create_project: async ({ parent, name, devices: chosen, discard_unsaved }) => {
      mayDiscard(app.files(), discard_unsaved);
      await app.showProject(await call('project:create', parent, name, chosen));
      await app.openFile('src/app.c');
      return app.state();
    },
    set_project_device: async ({ device, on }) => {
      needProject();
      await app.setProjectDevice(device, on);
      return { devices: app.project().devices };
    },

    list_files: () => {
      needProject();
      return call('file:tree');
    },
    read_file: async ({ path, first_line = 1, last_line }) => {
      const name = await real(path);
      const open = find(name);
      if (open) await app.syncFile(open);
      const text = open ? open.model.getValue() : (await call('file:read', name)).text.replace(/^\uFEFF/, '');
      const lines = text.split(/\r\n|\r|\n/);
      return {
        path: name,
        unsaved: Boolean(open && app.isUnsaved(open)),
        total_lines: lines.length,
        text: lines.slice(first_line - 1, last_line).join('\n'),
      };
    },
    edit_file: async ({ path, old_text, new_text }) => {
      if (!old_text) throw new Error('old_text is empty.');
      const file = await load(await real(path));
      const { model } = file;
      const fit = (text) => text.replace(/\r\n|\r|\n/g, model.getEOL());
      const text = model.getValue();
      const start = text.indexOf(fit(old_text));
      if (start < 0) throw new Error('old_text was not found. Read the file again.');
      if (text.indexOf(fit(old_text), start + 1) >= 0) throw new Error('old_text appears more than once. Include more of the text around it.');
      const from = model.getPositionAt(start);
      const to = model.getPositionAt(start + fit(old_text).length);
      const range = { startLineNumber: from.lineNumber, startColumn: from.column, endLineNumber: to.lineNumber, endColumn: to.column };
      return change(file, { range, text: fit(new_text) });
    },
    write_file: async ({ path, text }) => {
      const name = await real(path);
      if (!find(name) && (await call('file:modified', name)) === null) {
        await call('file:write', name, text, null);
        await app.showTree();
        await app.loadFile(name);
        if (name === 'sb.json') await app.refreshProject();
        return { path: name, saved: true, created: true };
      }
      const file = await load(name);
      return change(file, { range: file.model.getFullModelRange(), text });
    },
    create_folder: async ({ path }) => {
      const parts = (await real(path)).split('/');
      const name = parts.pop();
      const created = await call('file:create', parts.join('/'), name, true);
      await app.showTree();
      return { path: created };
    },
    rename: async ({ path, name }) => ({ path: await app.moveEntry(await real(path), name) }),
    delete: async ({ path, discard_unsaved }) => {
      const name = await real(path);
      mayDiscard(app.files().filter((file) => app.isUnder(file.path, name)), discard_unsaved);
      await app.removeEntry(name, false);
      return { deleted: name };
    },

    build: ({ device }) => buildWith(app.build, device),
    run: async ({ device }) => {
      needProject();
      if (!(await call('emulator:ready', device))) throw new Error('The emulator for this device is not set up. Ask the user to open the device\'s tab and choose Tools > Set up emulator.');
      return buildWith(app.run, device);
    },
    stop: async () => {
      await call('emulator:stop');
      return { stopped: true };
    },
    device_tap: async (where) => {
      await call('emulator:tap', where);
      return where;
    },
    device_type: async ({ text }) => {
      await call('emulator:type', text);
      return { typed: text };
    },
    device_key: async ({ key }) => {
      await call('emulator:key', key);
      return { pressed: key };
    },

    open_file: async ({ path, line }) => {
      await app.openFile(await real(path));
      if (line) app.goToLine(line);
      return app.state();
    },
    save: async ({ path, overwrite = false }) => {
      const files = path ? [find(await real(path))] : app.files().filter(app.isUnsaved);
      if (path && !files[0]) throw new Error('That file is not open.');
      for (const file of files) await app.save(file, { ask: false, overwrite });
      return { saved: files.map((file) => file.path) };
    },
    close_file: async ({ path, discard_unsaved }) => {
      const file = find(await real(path));
      if (!file) throw new Error('That file is not open.');
      mayDiscard([file], discard_unsaved);
      app.dropFiles([file]);
      return { closed: file.path };
    },
    run_command: async ({ command }) => {
      if (!app.active()) throw new Error('No file is on screen.');
      await app.commands[command]();
      return app.state();
    },
    show_device: ({ device = null }) => {
      app.pickDevice(device);
      return { device_panel: device };
    },
    set_theme: async ({ theme }) => {
      await call('theme:set', theme);
      return { theme };
    },
  };
}
