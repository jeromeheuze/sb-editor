// Where the app and mcp.js find each other. The home folder is used because some Windows apps,
// Claude's desktop app included, see a private copy of AppData.
const os = require('node:os');
const path = require('node:path');

const folder = process.env.SB_AGENT_DIR || path.join(os.homedir(), '.sb-editor');
module.exports = { folder, file: path.join(folder, 'agent.json') };
