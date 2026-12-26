# SB Editor

A code editor for vintage PDAs and keyboard handhelds, from [secondboot.dev](https://secondboot.dev).

This is the first shell: projects, a file tree, tabs, saving, a device picker, AI access and the first builds.
It builds Windows CE programs for the Dell Axim X50V. The other devices come later.

## Run it

Needs Git and Node.js. Only tested on Windows 11.

```powershell
git clone https://github.com/jeromeheuze/sb-editor.git
cd sb-editor
npm install
npm start
```

`npm test` drives the real window and checks file handling.

## Build a program

Building needs Ubuntu in WSL (`wsl --install -d Ubuntu`). Then choose Tools > Set up build tools once. It downloads
[Grimace](https://github.com/grimace-sdk/grimace), its compiler and CMake into your Ubuntu home folder, at fixed versions.

Open the device's tab and press Build, or press Ctrl+Shift+B. Click an error to jump to it. The results go to `build/axim-x50v/`:

- the `.exe` runs on its own: copy it to the device and tap it
- the `.cab` installs the program and adds it to the Programs menu

Shared code goes in `src/` and Windows CE code in `src/wince/`. Any `.rc` files in `src/wince/` are included, and `app.ico` there
becomes the icon. The programs have not been tried on a real Axim or in an emulator yet.

## Use it with an AI

An AI can see the window and do what you can do in it: open projects, read and edit files, save, rename, delete,
build, pick devices and take screenshots. It works through MCP. For Claude Code, run this in the `sb-editor` folder:

```powershell
claude mcp add --scope user sb-editor -- node "$PWD\mcp.js"
```

The Tools menu can also copy that command. Run `npm start` once first. After that, the AI starts the editor if it is closed.

- Changes appear in the editor, and Ctrl+Z undoes them. The bottom bar shows the AI's last action.
- If you have unsaved edits in a file, the AI's change is added but not saved.
- Deleting uses the Recycle Bin and does not ask you first.
- File tools stay inside the open project, but the AI can open any folder as the project.
- Access is on by default. Turn it off in Tools > Allow AI access.
- Nothing is opened to the network. The app listens on a local pipe, and the key is in `.sb-editor` in your home folder.

New projects get an `AGENTS.md` that tells any AI how to write for these devices.

## How it fits together

- `src/main/main.js`: the window, menus, dialogs and settings.
- `src/main/project.js`: all file access. Paths are checked here, so the window cannot reach outside the project.
- `src/main/build.js`: runs the scripts in `toolchain/` in WSL and reads the compiler's errors.
- `src/main/preload.js`: the only link between the window and the main process.
- `src/renderer/`: the interface, with the Monaco editor inside.
- `mcp.js`: the MCP server an AI tool starts. It passes requests to the app.
- `src/agent-tools.js`: the list of AI tools. `src/main/agent.js` receives requests and `src/renderer/agent.js` runs them.
- `src/devices.json`: the devices and their specs. Add a device here. The specs come from the secondboot.dev devices page.

## Projects

A project is a folder with an `sb.json` file:

```json
{
  "name": "Hello",
  "devices": ["axim-x50v", "tungsten-e2"]
}
```

Only UTF-8 text files open for now. Older Japanese source is often Shift-JIS, and saving that as UTF-8 would damage it.

## License

[MIT](LICENSE)
