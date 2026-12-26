# Working on SB Editor

Read `README.md` first for the layout.

- Run `npm test` after a change. It opens the real window, with its own temporary settings.
- All file access goes through `src/main/project.js`, which keeps paths inside the project.
- When you add something a user can do, add an AI tool for it in `src/agent-tools.js` and `src/renderer/agent.js`,
  and use it in `test/agent.test.js`. That test fails if a tool is never tried.
- AI tools must never open a dialog, because an AI cannot answer it. Return an error that says what to do.
- Setting up the build tools is left to the user, because it downloads software. The `build` tool says so.
- To let a device build, give it a `build` entry in `src/devices.json` and a test in `test/build.test.js`.
- To let a device run, give it a `run` entry in `src/devices.json`. `with` is `cerf` or `cloudpilot`.
- To test running for real, set `SB_CERF` to the full path of a `cerf.exe` that is set up, then run `npm test`. It closes a device
  that SB Editor started before. Without `SB_CERF`, that part is skipped.
- In the same way, set `SB_PALM_ROMS` to a folder with `...Tungsten-E2_nor.rom` and `...Tungsten-E2_nand.img` to test the Palm.
  That downloads CloudpilotEmu into a temporary folder.
- ROM files are copyrighted. Never add one to this repository.
- Never lose unsaved work without asking.
- CERF is for non-commercial use and CloudpilotEmu is GPLv3. Run them as separate programs, do not bundle them.
