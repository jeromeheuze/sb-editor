const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('sb', {
  call: async (channel, ...args) => {
    const result = await ipcRenderer.invoke(channel, ...args);
    if (result.error) throw new Error(result.error);
    return result.value;
  },
  onCommand: (run) => ipcRenderer.on('command', (event, name) => run(name)),
  onAgent: (run) => ipcRenderer.on('agent', async (event, id, tool, args) => {
    let result;
    try {
      result = { value: await run(tool, args) };
    } catch (error) {
      result = { error: error.message };
    }
    ipcRenderer.send('agent:done', id, result);
  }),
  onEmulator: (run) => ipcRenderer.on('emulator', (event, status) => run(status)),
  onChanged: (run) => ipcRenderer.on('changed', () => run()),
});
