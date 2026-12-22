<p align="center">
  <img src="./assets/banner.svg" alt="TermDeck: every local project, one terminal" width="820">
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/termdeck-cli"><img src="https://img.shields.io/npm/v/termdeck-cli?style=flat-square&color=87d787&labelColor=303030" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/termdeck-cli"><img src="https://img.shields.io/npm/dm/termdeck-cli?style=flat-square&color=ffd75f&labelColor=303030" alt="npm downloads"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/npm/l/termdeck-cli?style=flat-square&color=87afd7&labelColor=303030" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/node-16%2B-dadada?style=flat-square&labelColor=303030" alt="Node 16 or newer">
</p>

TermDeck puts all your local projects on one terminal screen. Pick one, press a key, and its dev server runs, its logs stream in, its changes get committed, or a coding agent opens in its folder.

```bash
npm install -g termdeck-cli
termdeck
```

<p align="center">
  <img src="./assets/demo.gif" alt="TermDeck launching, starting two dev servers and streaming their logs" width="900">
</p>

No projects handy? `termdeck --demo` opens it with sample data.

## What it does

- **Finds your projects.** Point it at one folder. Anything inside with a `.git` or `package.json` is added, now and on every later launch.
- **Runs dev servers.** Several at once, with logs in one pane. It opens the browser when the server is ready and restarts a crashed one up to 3 times.
- **Shows git at a glance.** Branch, last commit and changed files for the selected project, and a `*` in the list next to anything uncommitted.
- **Commits and pushes.** `g` suggests a message, you edit it, `enter` stages everything, commits and pushes.
- **Opens coding agents.** Claude Code, Codex, OpenCode, Freebuff or Kilocode, in a new terminal window in the right folder.
- **Tracks status.** Mark projects `live`, `exp`, `pend` or `scrap`, then filter by any of them.

## Keys

Press `?` in the app to see these at any time.

| Move | | Project | |
| --- | --- | --- | --- |
| <kbd>↑</kbd> <kbd>↓</kbd> | pick a project | <kbd>r</kbd> | run the dev server |
| <kbd>tab</kbd> | next pane | <kbd>shift</kbd>+<kbd>x</kbd> | stop it |
| <kbd>1</kbd> to <kbd>6</kbd> | all, live, exp, pend, unknown, scrap | <kbd>e</kbd> | open in your editor |
| <kbd>/</kbd> | search by name (regex), <kbd>esc</kbd> clears | <kbd>g</kbd> | commit and push |
| <kbd>F5</kbd> | rescan for new projects | <kbd>s</kbd> | change status |

| Agents | | Output | |
| --- | --- | --- | --- |
| <kbd>c</kbd> | Claude Code | <kbd>PgUp</kbd> <kbd>PgDn</kbd> | scroll |
| <kbd>x</kbd> | Codex | <kbd>home</kbd> | oldest line |
| <kbd>o</kbd> | OpenCode | <kbd>shift</kbd>+<kbd>g</kbd> | follow the newest line |
| <kbd>f</kbd> | Freebuff | <kbd>z</kbd> | zoom to full size |
| <kbd>k</kbd> | Kilocode | <kbd>q</kbd> | quit, stopping every server |

The mouse works too: click projects, buttons and filters, and scroll the panes.

## First launch

A short setup asks where your projects live, which folders to include and what status each one has. The package manager (`npm`, `pnpm` or `yarn`) and dev port are detected for you.

## Options

| Flag | |
| --- | --- |
| `--scan` | pick more projects to add |
| `--setup` | run the setup again |
| `--reset` | delete the config, then run the setup |
| `--list` | print your projects and exit |
| `--demo` | open with sample projects |
| `--no-splash` | skip the launch animation |
| `--no-open` | do not open the browser when a server is ready |
| `--no-auto-restart` | do not restart crashed servers |
| `--no-update` | do not check npm for a newer version |

## Configuration

Settings live in `~/.termdeck-config.json`. Every project can override the defaults:

```json
{
  "name": "my-app",
  "path": "D:\\Code\\my-app",
  "status": "live",
  "port": 5173,
  "devCommand": "pnpm dev",
  "editorCommand": "cursor .",
  "agents": { "claude": "claude --continue" }
}
```

| Environment variable | |
| --- | --- |
| `TERMDECK_CONFIG` | use a different config file |
| `TERMDECK_TERMINAL` | terminal to open for editors and agents, such as `kitty` |
| `TERMDECK_NO_SPLASH` | set to `1` to always skip the launch animation |
| `TERMDECK_BASIC_COLORS` | set to `1` if colours look wrong in an old Windows console |

## Questions

**Does it update itself?** Yes. On launch it checks npm and, if there is a newer version, installs it in the background. `--no-update` turns that off.

**Why is an agent's output missing from the output pane?** Capturing it needs the `tee` command, which Windows does not include. The agent still opens normally in its own window.

**How do I remove it?** `npm uninstall -g termdeck-cli`, then delete `~/.termdeck-config.json` if you do not want to keep your settings.

## Development

```bash
git clone https://github.com/barigalasunil/termdeck.git
cd termdeck
npm install
npm start -- --demo
```

| Command | |
| --- | --- |
| `npm test` | unit and integration tests |
| `npm run smoke` | drives the real dashboard in a headless terminal |
| `npm run brand` | rebuilds the SVG logo files from `src/brand.js` |

The logo, the launch animation and the SVG files all come from one pixel grid in `src/brand.js`, so a change there shows up everywhere.

## License

[MIT](./LICENSE), by [Sunil](https://github.com/barigalasunil).
