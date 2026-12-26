# SB Editor

A code editor for vintage PDAs and keyboard handhelds, from [secondboot.dev](https://secondboot.dev).

This is the first shell: projects, a file tree, tabs, saving, a device picker, AI access and the first builds.
It builds programs for the Dell Axim X50V (Windows CE) and the Palm Tungsten E2 (Palm OS 5), and runs them in emulators.
The other devices come later.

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
[Grimace](https://github.com/grimace-sdk/grimace) for Windows CE, [Grimpalm](https://github.com/grimace-sdk/grimpalm) for Palm OS,
their compiler and CMake into your Ubuntu home folder, at fixed versions. If you set them up before Palm support was added, run it
again: it only adds what is missing.

Open the device's tab and press Build, or press Ctrl+Shift+B. Click an error to jump to it. The results go to `build/`:

- the `.exe` runs on its own: copy it to the device and tap it
- the `.cab` installs the program and adds it to the Programs menu
- the `.prc` is the Palm program: install it with HotSync

Shared code goes in `src/`, Windows CE code in `src/wince/` and Palm OS code in `src/palm/`. Any `.rc` files in `src/wince/` are included, and `app.ico` there
becomes the icon. For Palm OS the icons are `icon.png` and `icon-small.png` in `src/palm/`. The starter program runs in the emulator on Windows Mobile 5. It has not been tried on Windows Mobile 2003 SE
or on a real Axim yet.
The Palm starter runs in the emulator on Palm OS 5.4.7 and has not been tried on a real Tungsten E2 yet.

## Run a program

### On the Axim

Programs run in [CERF](https://github.com/gweslab/cerf), a separate Windows CE emulator that is free for non-commercial use.
Tested with CERF 10.3.1.

1. In CERF, add a Dell Axim X50V with Dell's ROM update image. You have to supply the image. Start it once and finish its setup screens.
2. In SB Editor, open the Axim's tab, choose Tools > Set up emulator and pick `cerf.exe`. This lets that device run unsigned programs, and hides
   the button panel CERF draws under the screen.

Then press Run or F5. SB Editor builds the program, starts the Axim and opens the program on it. That takes about 20 seconds.
Shift+F5 closes the Axim.

The Axim runs a copy of the `.exe`, so files a program saves next to itself are gone when the Axim closes.

### On the Tungsten E2

Programs run in [CloudpilotEmu](https://github.com/cloudpilot-emu/cloudpilot-emu), which is free software under the GPLv3.
Open the Tungsten E2's tab, choose Tools > Set up emulator, and pick the NOR and NAND files of a Tungsten E2 ROM. You have to supply
those. SB Editor downloads CloudpilotEmu 2.3.1 and keeps it apart from its own code.

Run opens the Palm in its own window. It starts fresh each time, so nothing a program saves is kept. Typing does not work there.

## Use it with an AI

An AI can see the window and do what you can do in it: open projects, read and edit files, save, rename, delete,
build, run programs, tap and type on the emulated device, see its screen, pick devices and take screenshots. It works through MCP. For Claude Code, run this in the `sb-editor` folder:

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
- `src/main/emulator.js`: runs programs on one emulated device at a time. `cerf.js` controls CERF through its automation pipe, and
  `palm.js` runs CloudpilotEmu in a window that cannot reach the network.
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

Palm OS tells programs apart by a code of four characters. SB Editor makes one from the project's name. To choose your own, for
example to keep it after a rename, add `"palmCreator": "SBtc"`.

Only UTF-8 text files open for now. Older Japanese source is often Shift-JIS, and saving that as UTF-8 would damage it.

## License

[MIT](LICENSE)
