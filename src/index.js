#!/usr/bin/env node
'use strict';

/**
 * termdeck CLI.
 *
 * `termdeck`                launch the dashboard (runs setup on first use)
 * `termdeck --setup`        re-run the setup wizard
 * `termdeck --scan`         scan for projects and merge them into the config
 * `termdeck --reset`        delete the config file and run setup again
 * `termdeck --list`         print the configured projects and exit (no TUI)
 * `termdeck --demo`         launch with the shipped 14-project sample dataset
 * `termdeck --no-splash`    go straight to the dashboard, no launch animation
 * `termdeck --no-open`      do not auto-open the browser for dev servers
 * `termdeck --no-update`    skip the automatic background update check
 * `termdeck --no-auto-restart`  disable dev-server crash recovery for this session
 *
 * Every interactive launch silently re-scans the configured root directory and
 * adds any new project folders it finds (status `pend`, auto-detected port and
 * package manager) before the dashboard opens. See `autoDiscoverProjects`.
 */

const fs = require('fs');
const path = require('path');

const { getConfigPath, configExists, loadConfig, loadConfigFromPath, runSetupWizard, autoDiscoverProjects, saveConfig } = require('./config');

const DEMO_CONFIG_PATH = path.join(__dirname, '..', 'sample-config.json');

const HELP = `
  termdeck - a terminal dashboard for your local dev projects

  Usage
    $ termdeck [options]

  Options
    -h, --help        Show this help
    -V, --version     Show the version
    -s, --setup       Re-run the interactive setup wizard
        --scan        Scan for projects and merge them into the config
    -r, --reset       Delete the config file, then run setup again
    -l, --list        Print the configured projects and exit
        --demo        Launch with the shipped 14-project sample dataset
        --no-splash   Skip the launch animation
        --no-open     Do not open a browser when a dev server starts
        --no-update   Skip the automatic background update check
        --no-auto-restart  Disable dev-server crash recovery for this session

  Keys (inside the dashboard)
    up/down           Select a project
    r / X             Run / stop its dev server
    e                 Open the project in your editor
    g                 Commit and push
    s                 Change its status
    c x o f k         Claude Code, Codex, OpenCode, Freebuff, Kilocode
    tab / S-tab       Next / previous pane
    PgUp/PgDn, wheel  Scroll the output (G follows the newest line again)
    z                 Zoom the output pane to full size
    /                 Search by name (regex); esc clears it
    1-6               Filter: all / live / exp / pend / unknown / scrap
    F5                Rescan for new projects
    ?                 Show every key
    q                 Quit (stops every dev server it started)

  Discovery
    On every launch termdeck quietly re-scans the configured root and adds any
    new project folders (with .git or package.json) as pending projects.

  Config
    ${getConfigPath()}
    Override the location with the TERMDECK_CONFIG environment variable.
`;

function parseArgs(argv = []) {
  const args = { help: false, version: false, setup: false, reset: false, scan: false, list: false, demo: false, noOpen: false, noUpdate: false, noAutoRestart: false, noSplash: false };
  for (const raw of argv) {
    const arg = String(raw);
    switch (arg) {
      case '-h':
      case '--help':
        args.help = true;
        break;
      case '-V':
      case '--version':
        args.version = true;
        break;
      case '-s':
      case '--setup':
        args.setup = true;
        break;
      case '-r':
      case '--reset':
        args.reset = true;
        break;
      case '--scan':
        args.scan = true;
        break;
      case '--manage-roots':
        args.manageRoots = true;
        break;
      case '-l':
      case '--list':
        args.list = true;
        break;
      case '--demo':
        args.demo = true;
        break;
      case '--no-splash':
        args.noSplash = true;
        break;
      case '--no-open':
        args.noOpen = true;
        break;
      case '--no-update':
        args.noUpdate = true;
        break;
      case '--no-auto-restart':
        args.noAutoRestart = true;
        break;
      default:
        args.unknown = arg;
    }
  }
  return args;
}

function printProjects(config) {
  const lines = [`Config: ${getConfigPath()}`, `Root:   ${config.root}`, ''];
  const nameWidth = Math.max(...config.projects.map((p) => p.name.length), 4) + 2;
  lines.push(`  ${'NAME'.padEnd(nameWidth)}${'STATUS'.padEnd(14)}DESCRIPTION / PATH`);
  for (const project of config.projects) {
    lines.push(`  ${project.name.padEnd(nameWidth)}${project.status.padEnd(14)}${project.info}`);
    lines.push(`  ${' '.repeat(nameWidth)}${' '.repeat(14)}${project.path}`);
  }
  process.stdout.write(`${lines.join('\n')}\n`);
}

function needsTTY(what) {
  const interactive = process.stdin.isTTY && process.stdout.isTTY;
  if (interactive) return false;
  process.stderr.write(
    `termdeck needs an interactive terminal to ${what}.\n` +
      `Open a real terminal and run it again, or use \`termdeck --list\` to inspect the saved config.\n`
  );
  return true;
}

/**
 * @param {string[]} argv
 * @returns {Promise<number>} exit code (the dashboard keeps the event loop alive)
 */
async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);

  if (args.help) {
    process.stdout.write(HELP);
    return 0;
  }

  if (args.version) {
    // eslint-disable-next-line global-require
    process.stdout.write(`${require('../package.json').version}\n`);
    return 0;
  }

  if (args.reset) {
    const file = getConfigPath();
    if (configExists()) {
      fs.unlinkSync(file);
      process.stdout.write(`Removed ${file}\n`);
    } else {
      process.stdout.write(`No config file at ${file}\n`);
    }
  }

  const existing = args.reset ? null : loadConfig({ onWarn: (message) => process.stderr.write(`${message}\n`) });
  let config = args.demo
    ? loadConfigFromPath(DEMO_CONFIG_PATH, { onWarn: (message) => process.stderr.write(`${message}\n`) })
    : existing;

  if (args.demo && !config) {
    process.stderr.write(`Could not load the sample dataset at ${DEMO_CONFIG_PATH}.\n`);
    return 1;
  }

  if (args.list && !config) {
    process.stderr.write(`No config found at ${getConfigPath()}. Run \`termdeck --setup\` in a real terminal first.\n`);
    return 1;
  }

  if (args.setup || args.scan || args.reset || !config) {
    if (needsTTY('run the setup wizard')) return 1;
    config = await runSetupWizard({ existing });
  }

  if (!config.projects.length) {
    process.stderr.write('No projects configured. Run `termdeck --setup`.\n');
    return 1;
  }

  if (args.list) {
    printProjects(config);
    return 0;
  }

  if (needsTTY('render the dashboard')) return 1;

  // --scan remembers the scanned root alongside any others.
  config.discoveryRoots = config.discoveryRoots || [];
  if (args.scan && config.root && !config.discoveryRoots.includes(config.root)) {
    config.discoveryRoots.push(config.root);
    try { saveConfig(config); } catch (_) { /* best effort */ }
  }

  // Silent auto-discovery: shallow-scan the configured root on every launch
  // and fold any new project folders into the config. This is sync and fast
  // (one readdir + a couple of stats per folder, no git parsing), never
  // prompts, and never removes anything. The only feedback is a transient
  // footer toast when the dashboard comes up; failures are swallowed so a
  // bad root can never block the launch.
  let bootStatus = null;
  if (config.root && !config.demoMode) {
    try {
      const discovered = autoDiscoverProjects(config);
      if (discovered.added.length) {
        config.projects = discovered.projects;
        const names = discovered.added.map((p) => p.name).join(', ');
        const count = discovered.added.length;
        bootStatus = `\u2728 Discovered and added ${count} new project${count === 1 ? '' : 's'}: ${names}`;
        try {
          saveConfig(config);
        } catch (_) {
          /* the dashboard still runs with the in-memory config */
        }
      }
    } catch (_) {
      /* discovery must never block the launch */
    }
  }

  // Loaded lazily so `--help`, `--version` and `--list` stay fast and work
  // even when blessed has no usable terminal.
  // eslint-disable-next-line global-require
  const { launchDashboard } = require('./dashboard');
  const controller = launchDashboard(config, { autoOpen: !args.noOpen, autoRestart: !args.noAutoRestart, bootStatus, splash: !args.noSplash && !process.env.TERMDECK_NO_SPLASH });

  // Fire-and-forget auto-update: the registry check is capped at 2s and runs
  // in the background, and any banner is routed through the TUI footer so the
  // blessed screen is never corrupted by stray terminal output.
  // eslint-disable-next-line global-require
  const { runAutoUpdate } = require('./updater');
  runAutoUpdate({
    // The dashboard owns the terminal by now: a stray write would tear it.
    stdout: { write() {} },
    enabled: !args.noUpdate,
    onUpdating: (version) => controller.updateStatus(`Found v${version} — updating in the background…`),
  });

  return 0;
}

module.exports = { main, parseArgs, printProjects, HELP, getConfigPath };

// termdeck's bin entry point maps straight to this file, so running it directly
// means "run the CLI". When required as a module (tests, embedding), do nothing.
if (require.main === module) {
  main(process.argv.slice(2))
    .then((code) => {
      // The dashboard keeps the process alive; only surface real exit codes.
      if (typeof code === 'number' && code !== 0) process.exitCode = code;
    })
    .catch((err) => {
      const message = err && err.message ? err.message : String(err);
      process.stderr.write(`termdeck: ${message}\n`);
      process.exitCode = 1;
    });
}
