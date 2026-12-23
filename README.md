![termdeck: run your local projects from the keyboard](./assets/banner.svg)

termdeck is a terminal app that lists the projects on your machine and lets you start, commit and open any of them with one key.

```
npm install -g termdeck-cli
termdeck
```

![termdeck starting two dev servers](./assets/demo.gif)

The first time you run it, it asks which folder you keep your code in. Anything in there with a `.git` or a `package.json` can go in the list, and new ones are picked up by themselves. `termdeck --demo` shows it with made-up projects if you only want a look.

Dev servers run inside termdeck and share one log pane. The browser opens when a server is ready, and a server that crashes is started again up to three times. Quitting stops them all.

## Keys

`?` shows these in the app.

| Key | |
| --- | --- |
| `r` / `X` | run / stop the dev server |
| `e` | open in your editor |
| `g` | commit everything and push |
| `s` | change status (live, exp, pend, scrap) |
| `c` `x` `o` `f` `k` | open Claude Code, Codex, OpenCode, Freebuff or Kilocode in the project |
| `/` | find a project by name, `esc` to clear |
| `1` to `6` | show all, live, exp, pend, unknown, scrap |
| `z` | zoom the logs |
| `PgUp` `PgDn` `G` | scroll the logs, jump back to the newest line |
| `p` | choose folders, set auto refresh, put removed projects back |
| `D` | take a project off the list |
| `F5` | look for new projects |
| `q` | quit |

`g` runs `git add .`, so check the message before you press enter. It refuses if a new file looks like a secret (`.env`, `*.pem`, `id_rsa` and so on).

## Folders

Press `p` to add another folder, or stop using one. To switch to a different folder, add the new one and then press `d` on the old one. The same panel sets how often termdeck looks for new projects and refreshes git (every 30 minutes unless you change it).

`D` takes the selected project off the list and it won't be picked up again until you put it back from `p`. None of this touches the files on disk.

## Flags

```
--scan              add more projects
--setup             run the setup again
--reset             delete the config and start over
--list              print your projects and exit
--no-open           don't open the browser
--no-auto-restart   leave crashed servers stopped
--no-update         don't update from npm
--no-splash         skip the opening animation
```

By default termdeck checks npm when it starts and installs a newer version in the background. Use `--no-update` if you'd rather do that yourself.

## Config

It lives in `~/.termdeck-config.json`. Most of it is filled in for you, but each project can have its own commands:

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

`TERMDECK_CONFIG` points to a different file, and `TERMDECK_TERMINAL` picks the terminal that editors and agents open in. If colours look wrong in an old Windows console, set `TERMDECK_BASIC_COLORS=1`.

## Known gaps

- What agents print only shows in the log pane if you have `tee`, which Windows doesn't come with.
- The screen freezes while a push is running.

## Working on it

```
git clone https://github.com/barigalasunil/termdeck.git
cd termdeck
npm install
npm start -- --demo
```

`npm test` runs the tests, `npm run smoke` drives the real app in a fake terminal.

MIT, by [Sunil](https://github.com/barigalasunil).
