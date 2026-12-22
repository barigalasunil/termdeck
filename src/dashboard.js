'use strict';

/**
 * The termdeck TUI.
 *
 *                                             ● 1 server   15:14:19
 *                 ▀█▀ █▀▀ █▀▄ █▄█ █▀▄ █▀▀ █▀▀ █▄▀
 *   1 all 14  2 live 6  3 exp 4 …                 / search projects
 *   ┌ PROJECTS 14 ────────┐┌ hyperion-core ─────────────── 3 changed ┐
 *   │▌● hyperion-core  12m││ LIVE  core platform API                 │
 *   │ ● atlas-engine    2h││ …                                       │
 *   │                     │└─────────────────────────────────────────┘
 *   │                     │┌ ACTIONS ────────────────────────────────┐
 *   │                     ││ r Run dev server   e Editor   g Commit  │
 *   │                     │└─────────────────────────────────────────┘
 *   │                     │┌ OUTPUT ───────────────────── following ┐
 *   │                     ││ takes every row that is left            │
 *   └─────────────────────┘└─────────────────────────────────────────┘
 *    r run  X stop  tab pane  / search  ? all keys  q quit       1/14
 *
 * computeLayout() turns the terminal size into exact rows and columns, and
 * applyLayout() pushes them into the widgets, both at boot and on resize.
 *
 * launchDashboard() returns a controller (widgets, servers, logView, actions,
 * updateStatus) that the headless smoke test and the auto-updater talk to.
 */

const path = require('path');
const blessed = require('blessed');
const contrib = require('blessed-contrib');

const { DevServerManager } = require('./devServer');
const { openInNewTerminal } = require('./terminal');
const { LogView } = require('./logView');
const { MODERN_STATUSES, loadConfig, loadConfigFromPath, displayPath, saveConfig, autoDiscoverProjects } = require('./config');
const { escapeBraces, truncate, timestamp, timeAgo } = require('./util');
const { getGitInfoAsync, detectStack, generateCommitMessage, commitAndPush } = require('./projectManager');
const { launchAgent, tailAgentLog, stopAllAgents, activeTails } = require('./agentManager');
const { startMonitoring, stopMonitoring, stopAllMonitoring } = require('./processMonitor');
const { wordmarkGrid, gridToTags, spinnerFrame } = require('./brand');
const { showSplash } = require('./splash');

// While loading, blessed computes its 8-colour fallback table through the same
// cache that colour lookups use, so every exact xterm-256 colour would come back
// as one of eight. Start from an empty cache instead.
blessed.colors._cache = {};

/** Rows reserved above and below the panes on a comfortably sized terminal. */
const LAYOUT = { headerHeight: 5, compactHeaderHeight: 2, footerHeight: 1 };

/**
 * Exact geometry for a terminal of `cols` x `rows`. The details and actions
 * panes only take what they need; the output pane gets everything else.
 */
function computeLayout(cols, rows) {
  const compact = rows < 30 || cols < 90;
  // Tall terminals get one blank row between the wordmark and the filters.
  const header = compact ? LAYOUT.compactHeaderHeight : LAYOUT.headerHeight + (rows >= 36 ? 1 : 0);
  const body = Math.max(12, rows - header - LAYOUT.footerHeight);
  const listWidth = Math.max(24, Math.min(50, Math.floor(cols * 0.34)));
  const actions = 5; // border + 3 rows of buttons
  const details = body >= 26 ? 10 : Math.max(4, Math.min(8, body - actions - 5));
  return {
    compact,
    header,
    body,
    listWidth,
    mainWidth: Math.max(20, cols - listWidth),
    details,
    actions,
    output: Math.max(3, body - details - actions),
  };
}

/* ------------------------------------------------------------------ *
 * Theme. Every value is an exact xterm-256 colour, so what is written here
 * is what the terminal paints: blessed rounds anything else to the nearest.
 * ------------------------------------------------------------------ */

const THEME = {
  bg: '#121212',        // screen and panes
  raised: '#303030',    // selected row, keycaps, focused button
  text: '#dadada',
  textDim: '#8a8a8a',   // labels, timestamps
  border: '#444444',
  accent: '#87d787',    // focused pane, active filter
  error: '#ff8787',
  tag: '#87d7d7',       // [termdeck] log tag
};

/** One colour per status, shared with the logo. */
const STATUS_FG = {
  live: '#87d787',
  exp: '#ffd75f',
  pend: '#87afd7',
  scrap: '#767676',
  unknown: '#ff8787',
};

/** Full uppercase words shown in the DETAILS pane. */
const STATUS_FULL = { live: 'LIVE', exp: 'EXPERIMENTAL', pend: 'PENDING', scrap: 'SCRAP' };

/** Agent buttons name the agent explicitly instead of a bare key hint. */
const AGENT_LABELS = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  freebuff: 'Freebuff',
  kilocode: 'Kilocode',
};

/** Colours for the project-name prefix in the output pane. */
const PROJECT_COLORS = ['#87afd7', '#87d787', '#ffd75f', '#d7afd7', '#ffaf87', '#87d7d7'];

/** Legacy status -> short modern label, used for dots, chips and cycling. */
const MODERN_OF = {
  Live: 'live',
  Experimental: 'exp',
  Working: 'pend',
  Pending: 'pend',
  live: 'live',
  exp: 'exp',
  pend: 'pend',
  scrap: 'scrap',
};

const { version: VERSION } = require('../package.json');
const SAMPLE_CONFIG_PATH = path.join(__dirname, '..', 'sample-config.json');

/** `[key, what it does]`, most useful first; the footer shows as many as fit. */
const FOOTER_KEYS = [
  ['?', 'all keys'], ['r', 'run'], ['X', 'stop'], ['e', 'editor'], ['g', 'commit'],
  ['tab', 'pane'], ['/', 'search'], ['z', 'zoom'], ['F5', 'rescan'], ['q', 'quit'],
];
const HINTS = FOOTER_KEYS.map(([key, label]) => `${key} ${label}`).join('  ');

/** Everything the `?` overlay lists. Keep in step with README.md. */
const HELP_SECTIONS = [
  ['Move', [['\u2191 \u2193', 'pick a project'], ['tab', 'next pane'], ['1-6', 'filter by status'], ['/', 'search (regex)'], ['F5', 'rescan for projects']]],
  ['Project', [['r', 'run dev server'], ['X', 'stop dev server'], ['e', 'open in editor'], ['g', 'commit and push'], ['s', 'change status']]],
  ['Agents', [['c', 'Claude Code'], ['x', 'Codex'], ['o', 'OpenCode'], ['f', 'Freebuff'], ['k', 'Kilocode']]],
  ['Output', [['PgUp PgDn', 'scroll'], ['Home', 'oldest line'], ['G / End', 'follow newest'], ['z', 'zoom in / out']]],
];

/** Colour-coded demo log lines so the OUTPUT pane styling can be checked. */
const SAMPLE_LOG_LINES = [
  { stream: 'system', line: '{#87d787-fg}✓{/#87d787-fg} dev server ready on http://localhost:3000 — logs follow' },
  { stream: 'stdout', line: '[vite]  VITE v5.0.0 ready in 412 ms' },
  { stream: 'stdout', line: '✓  ➜  Local:   http://localhost:3000/' },
  { stream: 'stdout', line: '✓  ➜  Network: http://192.168.1.24:3000/' },
  { stream: 'stdout', line: '[vite]  hmr update /src/app/page.tsx 2.14s' },
  { stream: 'stderr', line: 'cache flush failed — retrying (1/3)' },
  { stream: 'stdout', line: '⚠  412 rate limited, backoff 800ms' },
  { stream: 'system', line: '{#87d7d7-fg}[claude]{/#87d7d7-fg} analysing query-plan regression' },
  { stream: 'system', line: '{#87d787-fg}✓{/#87d787-fg} cache flush recovered after retry' },
];

/**
 * Modern short status for a project, or `null` when the status is missing or
 * unrecognised (rendered as "[?] Unknown" instead of guessing).
 */
function modernStatusOf(project) {
  if (!project) return null;
  const raw = project.status;
  if (raw === null || raw === undefined || raw === '') return null;
  if (String(raw).toLowerCase() === 'unknown') return null;
  return MODERN_OF[raw] || null;
}

function statusFg(modern) {
  return STATUS_FG[modern] || STATUS_FG.unknown;
}

/**
 * @param {object} config   parsed config (real or the shipped demo dataset)
 * @param {object} [options]
 * @param {boolean} [options.autoOpen]  open the browser when a dev server reports a URL
 * @param {boolean} [options.autoRestart]  enable/disable dev-server crash recovery
 * @param {boolean} [options.splash]  play the launch screen
 * @param {object} [options.screenOptions] extra blessed screen options (headless tests)
 * @returns {object} controller (useful for tests)
 */
/**
 * blessed falls back to an 8-colour `windows-ansi` terminal on Windows, which
 * turned every border black and every pastel into a primary. Any console that
 * can run Node 16 speaks xterm-256color, so ask for that instead.
 * TERMDECK_BASIC_COLORS=1 brings the old behaviour back.
 */
function terminalOptions({ platform = process.platform, env = process.env } = {}) {
  if (platform !== 'win32' || env.TERM || env.TERMDECK_BASIC_COLORS) return {};
  return { terminal: 'xterm-256color', forceUnicode: true };
}

function launchDashboard(config, options = {}) {
  const screen = blessed.screen({
    smartCSR: true,
    fullUnicode: true,
    title: 'termdeck',
    mouse: true,
    autoPadding: true,
    ...terminalOptions(),
    ...(options.screenOptions || {}),
  });

  const projects = config.projects;
  const runStates = new Map();
  const palette = new Map();
  const status = { message: null, timer: null, quitArmed: false, quitTimer: null, clock: null, chip: null, search: null, syncedAt: null };
  const gitInfo = new Map(); // project.path -> git snapshot (branch / hash / dirty)
  const stackInfo = new Map();
  const processStats = new Map(); // project.path -> {running, pid, memory, cpu}
  let monitoredPath = null; // project.path currently polled by processMonitor
  let searchActive = false;
  let searchBuffer = '';
  let gitModal = null;
  let helpBox = null;
  let zoomed = false; // the output pane covers the whole body
  let selecting = false; // true while code, not the user, moves the selection
  let splash = null;
  let destroyed = false;
  let spinnerTimer = null;
  let spinnerTick = 0;

  const colorFor = (project) => palette.get(project.path) || THEME.text;

  function rebuildPalette() {
    palette.clear();
    projects.forEach((project, index) => palette.set(project.path, PROJECT_COLORS[index % PROJECT_COLORS.length]));
  }
  rebuildPalette();

  const configLoader = config.demoMode ? () => loadConfigFromPath(SAMPLE_CONFIG_PATH, {}) : () => loadConfig({});

  /**
   * Re-read the config and look for project folders that appeared since. Runs
   * on F5 and every `discovery_interval_minutes`.
   * @returns {string[]|null} names of the projects that were added, null on failure
   */
  function rescan() {
    const fresh = configLoader();
    if (!fresh) return null;
    const keep = selectedProject();
    let added = [];
    if (!config.demoMode && fresh.root) {
      const discovered = autoDiscoverProjects(fresh);
      added = discovered.added;
      if (added.length) {
        fresh.projects = discovered.projects;
        try { saveConfig(fresh); } catch (_) { /* keep the in-memory list */ }
      }
    }
    ['root', 'devCommand', 'editorCommand', 'agentCommand', 'openBrowser'].forEach((key) => { config[key] = fresh[key]; });
    projects.splice(0, projects.length, ...fresh.projects);
    for (const key of [...runStates.keys()]) {
      if (!projects.some((p) => p.path === key)) runStates.delete(key);
    }
    rebuildPalette();
    status.syncedAt = new Date();
    refreshList();
    const index = keep ? filteredProjects().findIndex((p) => p.path === keep.path) : 0;
    projectList.select(Math.max(0, index));
    updateCard();
    loadAllGit({ force: true });
    return added.map((project) => project.name);
  }

  function rescanNow() {
    const added = rescan();
    if (!added) setStatus('Could not read the config file.');
    else if (added.length) setStatus(`Found ${added.length} new: ${added.join(', ')}`);
    else setStatus(`Rescanned ${projects.length} projects, nothing new.`);
  }

  const rescanTimer = setInterval(() => {
    try { rescan(); } catch (_) { /* a background rescan must never crash the UI */ }
  }, (config.discoveryIntervalMinutes || 30) * 60 * 1000);
  if (rescanTimer.unref) rescanTimer.unref();

  /* ---------------------------------------------------------------- *
   * Widgets. Sizes come from applyLayout(); nothing here is positioned.
   * ---------------------------------------------------------------- */

  let layout = computeLayout(screen.cols, screen.rows);
  const tint = (color, text) => `{${color}-fg}${text}{/${color}-fg}`;
  const dim = (text) => tint(THEME.textDim, text);
  const plainLength = (text) => String(text).replace(/\{[^{}]*\}/g, '').length;

  /** Shared look for a bordered pane. */
  function pane(el, label) {
    el.style.border = { type: 'line', fg: THEME.border, bg: THEME.bg };
    el.style.label = { fg: THEME.textDim, bg: THEME.bg };
    el.style.fg = THEME.text;
    el.style.bg = THEME.bg;
    el.setLabel(label);
    return el;
  }

  /**
   * Right-aligned note on a pane's top border. A direct screen child, because
   * blessed will not paint children at top:-1 of a scrollable pane.
   */
  function paneNote(parent) {
    const widget = blessed.text({ parent: screen, height: 1, tags: true, content: '', style: { fg: THEME.textDim, bg: THEME.bg } });
    let labelLength = 0;
    let text = '';
    const place = () => {
      const width = plainLength(text) + 2;
      widget.top = parent.top;
      widget.left = parent.left + parent.width - width - 2;
      widget.width = width;
      widget.hidden = !text || width + labelLength + 6 > parent.width;
      widget.setContent(` ${text} `);
    };
    return {
      place,
      hide: () => { widget.hidden = true; },
      set(next, label) {
        text = next;
        if (label != null) labelLength = plainLength(label);
        place();
      },
    };
  }

  const masthead = blessed.box({ parent: screen, top: 0, left: 0, width: '100%', tags: true, style: { bg: THEME.bg, fg: THEME.text } });
  const titleBox = blessed.box({ parent: masthead, left: 1, tags: true, style: { bg: THEME.bg, fg: THEME.text } });
  const activityLabel = blessed.text({ parent: masthead, right: 1, height: 1, tags: true, content: '', style: { bg: THEME.bg, fg: THEME.textDim } });

  const CHIP_ORDER = ['all', 'live', 'exp', 'pend', 'unknown', 'scrap'];
  const chipStrip = blessed.box({ parent: screen, left: 0, width: '100%', height: 1, tags: true, style: { bg: THEME.bg, fg: THEME.text } });
  const chipBoxes = CHIP_ORDER.map((key) => {
    const box = blessed.box({ parent: chipStrip, top: 0, height: 1, tags: true, mouse: true, style: { bg: THEME.bg, fg: THEME.textDim } });
    box.on('click', () => setFilter(key === 'all' ? null : key));
    return box;
  });
  const searchBox = blessed.box({ parent: chipStrip, top: 0, right: 1, height: 1, tags: true, mouse: true, style: { fg: THEME.textDim, bg: THEME.bg } });
  searchBox.on('click', () => openSearch());

  const projectList = blessed.list({
    parent: screen,
    left: 0,
    tags: true,
    keys: true,
    mouse: true,
    interactive: true,
    scrollable: true,
    items: [],
    border: { type: 'line', fg: THEME.border },
    scrollbar: { ch: ' ', style: { bg: THEME.border } },
    style: {
      bg: THEME.bg,
      item: { fg: THEME.text, bg: THEME.bg },
      selected: { bg: THEME.raised, fg: '#ffffff', bold: true },
    },
  });
  pane(projectList, ' PROJECTS ');

  const card = blessed.box({ parent: screen, tags: true, scrollable: true, mouse: true, border: { type: 'line', fg: THEME.border } });
  pane(card, ' DETAILS ');
  const gitNote = paneNote(card);

  const actionsShell = blessed.box({ parent: screen, height: 5, tags: true, border: { type: 'line', fg: THEME.border } });
  pane(actionsShell, ' ACTIONS ');

  const footer = blessed.box({ parent: screen, left: 0, width: '100%', height: 1, tags: true, style: { fg: THEME.textDim, bg: THEME.bg } });

  const buttons = {};
  const buttonSlots = [];

  /** `[wide label, narrow label]`; the narrow one is used on small terminals. */
  function addButton(name, key, labels, onPress) {
    const button = blessed.button({
      parent: actionsShell,
      height: 1,
      tags: true,
      mouse: true,
      clickable: true,
      autoFocus: false,
      style: {
        fg: THEME.text,
        bg: THEME.bg,
        focus: { bg: THEME.raised, fg: '#ffffff', bold: true },
        hover: { bg: THEME.raised },
      },
    });
    button.on('press', () => {
      let handled = false;
      try {
        handled = onPress() === true;
      } catch (err) {
        setStatus(`Error: ${err.message}`);
      } finally {
        if (!handled && !gitModal) {
          projectList.focus();
          screen.render();
        }
      }
    });
    buttons[name] = button;
    buttonSlots.push({ name, key, labels, button });
  }

  addButton('dev', 'r', ['Run dev server', 'Run dev'], () => startDevServer());
  addButton('editor', 'e', ['Open in editor', 'Editor'], () => openTool('editor'));
  addButton('git', 'g', ['Commit & push', 'Commit'], () => openGitCommitModal());
  addButton('claude', 'c', [AGENT_LABELS.claude, 'Claude'], () => openTool('claude'));
  addButton('codex', 'x', [AGENT_LABELS.codex], () => openTool('codex'));
  addButton('opencode', 'o', [AGENT_LABELS.opencode], () => openTool('opencode'));
  addButton('freebuff', 'f', [AGENT_LABELS.freebuff], () => openTool('freebuff'));
  addButton('kilocode', 'k', [AGENT_LABELS.kilocode], () => openTool('kilocode'));
  addButton('status', 's', ['Change status', 'Status'], () => cycleStatus());

  function drawButtons() {
    const width = Math.floor((layout.mainWidth - 4) / 3);
    const wide = width >= 18;
    buttonSlots.forEach(({ key, labels, button }, index) => {
      button.top = Math.floor(index / 3);
      button.left = 1 + (index % 3) * width;
      button.width = width;
      const label = wide ? labels[0] : labels[labels.length - 1];
      button.setContent(` {bold}${tint(THEME.accent, key)}{/bold} ${label}`);
    });
  }

  // Created after the buttons so tab order is list -> actions -> output.
  const logBox = contrib.log({
    parent: screen,
    tags: true,
    keys: true,
    mouse: true,
    border: { type: 'line', fg: THEME.border },
    style: { bg: THEME.bg, item: { fg: THEME.text, bg: THEME.bg }, selected: { fg: THEME.text, bg: THEME.bg } },
  });
  pane(logBox, ' OUTPUT ');
  const logNote = paneNote(logBox);

  const logRows = () => Math.max(1, layout.output - 2);
  let logTail = [];
  // LogView hands over its whole history; the list only ever gets the last
  // screenful, otherwise blessed leaves it parked on the oldest lines.
  const logWindow = {
    setItems(items) {
      logTail = items;
      logBox.setItems(items.slice(-logRows()));
      // Run long lines up to the pane edge instead of dropping the last word.
      logBox.items.filter((item) => item.wrap).forEach((item) => {
        item.wrap = false;
        item._clines = null; // rows are created wrapped: drop that layout and redo it
        item.parseContent();
      });
    },
    setLabel() {},
  };
  let logView = null; // the constructor already calls onChange
  logView = new LogView(logWindow, {
    maxLines: 800,
    flushInterval: 120,
    viewportHeight: logRows,
    onChange: () => {
      updateLogNote();
      if (!splash) screen.render();
    },
  });

  function updateLogNote() {
    if (!logView) return;
    if (logView.paused) logNote.set(tint(STATUS_FG.exp, `paused${logView.pendingNew ? `, ${logView.pendingNew} new` : ''} \u00b7 G to follow`), ' OUTPUT ');
    else logNote.set(dim('following'), ' OUTPUT ');
  }

  /** Light up the border and title of the pane that has the keyboard. */
  function updateFocus() {
    const active = currentPane();
    [[projectList, 'PROJECTS'], [actionsShell, 'ACTIONS'], [logBox, 'OUTPUT']].forEach(([el, name]) => {
      el.style.border.fg = active === name ? THEME.accent : THEME.border;
      if (el._label) el._label.style.fg = active === name ? THEME.accent : THEME.textDim;
    });
  }

  function applyLayout() {
    layout = computeLayout(screen.cols, screen.rows);
    if (zoomed) layout.output = layout.body;
    const { compact, header, body, listWidth, mainWidth, details, actions, output } = layout;
    masthead.height = header - 1;
    titleBox.top = compact ? 0 : 1;
    titleBox.height = compact ? 1 : 3;
    titleBox.width = compact ? 8 : 41;
    // Centred, unless the terminal is so narrow it would run into the clock.
    titleBox.left = screen.cols >= 80 ? Math.floor((screen.cols - titleBox.width) / 2) : 1;
    titleBox.setContent(compact
      ? `{bold}TERM${tint(THEME.accent, 'DECK')}{/bold}`
      : gridToTags(wordmarkGrid()).join('\n'));
    activityLabel.top = 0; // the row above the wordmark, so the two never collide
    chipStrip.top = header - 1;

    const place = (el, top, left, width, height) => Object.assign(el, { top, left, width, height });
    place(projectList, header, 0, listWidth, body);
    place(card, header, listWidth, mainWidth, details);
    place(actionsShell, header + details, listWidth, mainWidth, actions);
    if (zoomed) place(logBox, header, 0, screen.cols, output);
    else place(logBox, header + details + actions, listWidth, mainWidth, output);
    [projectList, card, actionsShell].forEach((el) => { el.hidden = zoomed; });
    footer.top = header + body;
    drawButtons();
    logWindow.setItems(logTail);
    gitNote.place();
    logNote.place();
    if (zoomed) gitNote.hide();
  }

  /* ---------------------------------------------------------------- *
   * Dev servers
   * ---------------------------------------------------------------- */

  const servers = new DevServerManager({
    devCommand: config.devCommand,
    autoOpenBrowser: options.autoOpen !== undefined ? options.autoOpen : config.openBrowser !== false,
    autoRestart: options.autoRestart !== undefined ? options.autoRestart : config.autoRestart !== false,
    fallbackPort: config.fallbackPort || 3000,
    onLog: (project, line, stream) => appendLog(project, line, stream),
    onState: (project, state) => {
      runStates.set(project.path, state);
      syncSpinner();
      refreshList();
      updateCard();
    },
    onExit: (project, info) => {
      if (info.restart) {
        setStatus(`${project.name} crashed, restarting (${info.attempt}/${info.max})\u2026`);
      } else {
        const detail = info.code === null || info.code === undefined ? `signal ${info.signal}` : `exit code ${info.code}`;
        appendLog(project, `{${THEME.textDim}-fg}dev server stopped (${detail}){/${THEME.textDim}-fg}`, 'system');
      }
      refreshList();
      updateCard();
    },
  });

  /* ---------------------------------------------------------------- *
   * Rendering helpers
   * ---------------------------------------------------------------- */

  function modernCounts() {
    const counts = { live: 0, exp: 0, pend: 0, scrap: 0, unknown: 0 };
    for (const project of projects) {
      const modern = modernStatusOf(project) || 'unknown';
      counts[modern] = (counts[modern] || 0) + 1;
    }
    return counts;
  }

  function chipData() {
    const counts = modernCounts();
    const activeKey = status.chip || 'all';
    return CHIP_ORDER.map((key, index) => {
      const count = key === 'all' ? projects.length : counts[key] || 0;
      return { key, index, count, active: key === activeKey, hidden: key !== 'all' && key !== activeKey && count <= 0 };
    });
  }

  function updateHeader() {
    const running = servers.runningCount;
    const tails = activeTails();
    const activity = [];
    if (running) activity.push(tint(STATUS_FG.live, `\u25cf ${running} server${running === 1 ? '' : 's'}`));
    if (tails) activity.push(tint(STATUS_FG.exp, `\u25cf ${tails} agent${tails === 1 ? '' : 's'}`));
    if (!activity.length) activity.push(dim('\u25cb nothing running'));
    activity.push(tint(THEME.text, h24Time()));
    const line = activity.join('   ');
    activityLabel.width = plainLength(line);
    activityLabel.setContent(line);

    let left = 1;
    chipData().forEach((chip) => {
      const box = chipBoxes[chip.index];
      const color = STATUS_FG[chip.key] || THEME.text;
      const name = layout.compact && chip.key === 'unknown' ? '?' : chip.key;
      box.hidden = chip.hidden;
      box.style.bg = chip.active ? THEME.raised : THEME.bg;
      const key = layout.mainWidth + layout.listWidth >= 90 ? `${dim(chip.index + 1)} ` : '';
      const label = ` ${key}${chip.active ? `{bold}${tint(color, name)}{/bold}` : tint(color, name)} ${dim(chip.count)} `;
      box.left = left;
      box.width = plainLength(label);
      box.setContent(label);
      if (!chip.hidden) left += box.width;
    });

    const room = Math.max(8, screen.cols - left - 3);
    let label;
    if (searchActive) label = `{bold}${tint(THEME.accent, '/')}{/bold} ${escapeBraces(searchBuffer)}${tint(THEME.accent, '\u2588')}`;
    else if (status.search) label = `${tint(THEME.accent, '/')} ${escapeBraces(status.search)}  ${dim('esc clears')}`;
    else label = `/ ${room > 20 ? 'search projects' : 'search'}`;
    const shown = plainLength(label.replace(/\{(open|close)\}/g, 'x'));
    searchBox.hidden = shown > room && !searchActive;
    searchBox.width = Math.min(room, shown);
    searchBox.setContent(label);
  }

  /** `15:14:19`, the header clock (log lines stay on the 12-hour clock). */
  function h24Time(date = new Date()) {
    return [date.getHours(), date.getMinutes(), date.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
  }

  /** Projects after the chip (status) + search (regex on name) filters. */
  function filteredProjects() {
    let list = projects;
    if (status.chip === 'unknown') {
      list = list.filter((project) => modernStatusOf(project) === null);
    } else if (status.chip) {
      list = list.filter((project) => modernStatusOf(project) === status.chip);
    }
    if (status.search) {
      let re = null;
      try {
        re = new RegExp(status.search, 'i');
      } catch (_) {
        re = null;
      }
      if (re) list = list.filter((project) => re.test(project.name));
    }
    return list;
  }

  function listItems() {
    const inner = layout.listWidth - 3; // borders + scrollbar
    const list = filteredProjects();
    const longest = Math.max(0, ...list.map((project) => project.name.length));
    const spare = inner - 3 - longest;
    return list.map((project) => {
      const state = runStates.get(project.path);
      const running = state && (state.status === 'running' || state.status === 'starting');
      const color = statusFg(modernStatusOf(project));
      let dot = tint(color, '\u25cf');
      if (running) dot = state.status === 'starting' ? tint(STATUS_FG.exp, '\u25b7') : tint(STATUS_FG.live, '\u25b6');

      const info = gitInfo.get(project.path);
      const dirty = info && info.dirty && (info.dirty.added || info.dirty.removed) ? '*' : '';
      const missing = project.missingSince != null;
      const when = missing ? 'missing' : `${dirty}${shortAgo(project.lastActivity || timeAgo(info && info.lastCommitAt))}`;
      const right = spare >= 0 || when.length + 12 < inner ? when : '';
      const name = truncate(project.name, Math.max(6, inner - 4 - right.length));
      const gap = ' '.repeat(Math.max(1, inner - 3 - name.length - right.length));
      return ` ${dot} ${escapeBraces(name)}${gap}${tint(missing ? THEME.error : THEME.textDim, escapeBraces(right))}`;
    });
  }

  /** `12m ago` -> `12m`: the column header already implies the "ago". */
  function shortAgo(text) {
    return String(text || '\u2014').replace(/ ago$/, '').replace('just now', 'now');
  }

  function devStateLine(project, state) {
    if (state && state.status === 'starting') return `${spinnerFrame(spinnerTick)} starting ${dim(`pid ${state.pid}, waiting for a URL`)}`;
    if (state && state.status === 'running') {
      return `${tint(STATUS_FG.live, '\u25b6 running')} ${escapeBraces(state.url || '')} ${dim(`pid ${state.pid}`)}`;
    }
    if (state && state.status === 'error') return tint(THEME.error, `failed: ${escapeBraces(truncate(state.error || 'could not start', 50))}`);
    const last = servers.lastExit.get(project.path);
    if (last) {
      const detail = last.stoppedByUs ? 'stopped' : last.code == null ? `ended by signal ${last.signal}` : `exited with code ${last.code}`;
      return dim(`${detail}, r runs it again`);
    }
    return dim('not running');
  }

  /** Animate the "starting" loader only while something is actually starting. */
  function syncSpinner() {
    const starting = [...runStates.values()].some((state) => state.status === 'starting');
    if (starting && !spinnerTimer) {
      spinnerTimer = setInterval(() => {
        spinnerTick += 1;
        const state = selectedProject() && runStates.get(selectedProject().path);
        if (state && state.status === 'starting') updateCard();
      }, 160);
      if (spinnerTimer.unref) spinnerTimer.unref();
    } else if (!starting && spinnerTimer) {
      clearInterval(spinnerTimer);
      spinnerTimer = null;
    }
  }

  function updateCard() {
    const project = selectedProject();
    if (!project) {
      const why = projects.length ? 'No projects match. Press 1 for all, or esc to clear the search.' : 'No projects yet. Run `termdeck --setup`.';
      card.setContent(` ${dim(why)}`);
      card.setLabel(' DETAILS ');
      gitNote.set('', '');
      screen.render();
      return;
    }

    const state = runStates.get(project.path) || { status: 'idle' };
    const modern = modernStatusOf(project);
    const inner = Math.max(24, layout.mainWidth - 4);
    const info = gitInfo.get(project.path);
    const stats = processStats.get(project.path);
    const none = '\u2014';

    const dirty = (info && info.dirty) || { added: 0, removed: 0 };
    const branch = (info && info.branch) || project.branch || none;
    const hash = (info && info.commitHash) || (project.lastCommit && project.lastCommit.hash) || '';
    const msg = (info && info.commitMsg) || (project.lastCommit && project.lastCommit.message) || '';
    const when = (info && timeAgo(info.lastCommitAt)) || project.lastActivity || '';

    const LABEL = 9;
    const room = inner - LABEL - 1;
    const field = (label, value) => ` ${dim(label.padEnd(LABEL))}${value}`;
    const plain = (value) => escapeBraces(truncate(String(value), room));
    const fullLabel = modern ? STATUS_FULL[modern] || modern.toUpperCase() : 'NO STATUS';
    const usage = stats && stats.memory ? `${stats.memory}, ${stats.cpu || none} CPU` : null;
    const commitRoom = Math.max(8, room - hash.length - when.length - 3);

    const about = project.info || (modern ? '' : 'press s to set one');
    const rows = [
      ` ${tint(statusFg(modern), `\u25cf {bold}${fullLabel}{/bold}`)}  ${escapeBraces(truncate(about, inner - fullLabel.length - 5))}`,
      field('Server', devStateLine(project, state)),
      field('Branch', tint(THEME.text, plain(branch))),
      field('Commit', hash || msg ? `${tint(STATUS_FG.exp, escapeBraces(hash))} ${escapeBraces(truncate(msg, commitRoom))} ${dim(when)}` : dim('no commits yet')),
      field('Path', plain(displayPath(project.path, config.root))),
      field('Stack', plain(stackLabel(project))),
      field('Port', `${project.port || none}${dim(`  via ${escapeBraces(project.packageManager || 'npm')}`)}`),
      field('Usage', usage ? escapeBraces(usage) : dim(none)),
    ];
    card.setContent(rows.join('\n'));

    const label = ` ${truncate(project.name, Math.max(10, inner - 20))} `;
    card.setLabel(`{bold}${tint(THEME.text, escapeBraces(label))}{/bold}`);
    const changed = dirty.added + dirty.removed;
    if (changed) gitNote.set(tint(STATUS_FG.exp, `${changed} changed`), label);
    else gitNote.set(info && info.branch ? dim('clean') : '', label);
    if (zoomed) gitNote.hide();

    screen.render();
  }

  function updateFooter() {
    if (status.message) return;
    const list = filteredProjects();
    const index = list.indexOf(selectedProject()) + 1;
    const synced = status.syncedAt ? `synced ${h24Time(status.syncedAt)}   ` : '';
    const position = `${synced}${index}/${list.length}`;
    let left = '';
    for (const [key, label] of FOOTER_KEYS) {
      const next = `${left} {bold}${tint(THEME.text, key)}{/bold} ${label} `;
      if (plainLength(next) + position.length + 3 > screen.cols) break;
      left = next;
    }
    const gap = ' '.repeat(Math.max(1, screen.cols - plainLength(left) - position.length - 1));
    footer.setContent(`${left}${gap}${position}`);
  }

  function currentPane() {
    const focused = screen.focused;
    if (focused === projectList) return 'PROJECTS';
    if (focused === logBox) return 'OUTPUT';
    if (focused && Object.values(buttons).includes(focused)) return 'ACTIONS';
    return 'OTHER';
  }

  function refreshList() {
    const selected = projectList.selected || 0;
    const items = listItems();
    // select() fires the same event as a key press; without the guard every
    // git result would re-select the row and ask for git state again.
    selecting = true;
    try {
      projectList.setItems(items);
      if (items.length) projectList.select(Math.min(selected, items.length - 1));
    } finally {
      selecting = false;
    }
    const shown = items.length === projects.length ? projects.length : `${items.length} of ${projects.length}`;
    projectList.setLabel(` PROJECTS ${shown} `);
    updateFocus();
    updateHeader();
    updateFooter();
    screen.render();
  }

  function selectedProject() {
    const list = filteredProjects();
    if (!list.length) return null;
    const index = Math.min(Math.max(projectList.selected || 0, 0), list.length - 1);
    return list[index];
  }

  function setStatus(message) {
    if (status.timer) clearTimeout(status.timer);
    status.message = message;
    footer.setContent(` ${tint(THEME.accent, '\u25b8')} {bold}${tint(THEME.text, escapeBraces(message))}{/bold}`);
    screen.render();

    status.timer = setTimeout(() => {
      status.message = null;
      updateFooter();
      screen.render();
    }, 6000);
    if (status.timer.unref) status.timer.unref();
  }

  /** Log lines from child processes are raw text -> escape blessed markup. */
  function appendLog(project, line, stream = 'stdout') {
    const time = `{${THEME.textDim}-fg}${timestamp()}{/${THEME.textDim}-fg}`;
    if (stream === 'system') {
      // Give generic notes a cyan [termdeck] tag; lines that already carry their
      // own [tag] keep it.
      const visible = String(line).replace(/^(?:\{[^{}]*\})*/, '').replace(/^\s+/, '');
      const tag = visible.startsWith('[') ? '' : `{${THEME.tag}-fg}[termdeck]{/${THEME.tag}-fg} `;
      logView.push(`${time} ${tag}${line}`);
      return;
    }
    const fg = colorFor(project);
    const prefix = `{${THEME.textDim}-fg}${timestamp()}{/${THEME.textDim}-fg} {${fg}-fg}${escapeBraces(truncate(project.name, 14))}{/${fg}-fg}`;
    const marker = stream === 'stderr' ? '{#ff8787-fg}\u2717{/#ff8787-fg} ' : '';
    logView.push(`${prefix} ${marker}${escapeBraces(line)}`);
  }

  /* ---------------------------------------------------------------- *
   * Actions
   * ---------------------------------------------------------------- */

  function getProjectStack(project) {
    if (!project) return '\u2014';
    if (project.stack) return project.stack;
    if (config.demoMode) return '\u2014';
    if (!stackInfo.has(project.path)) stackInfo.set(project.path, detectStack(project.path));
    return stackInfo.get(project.path) || '\u2014';
  }

  /** Stack shown as comma-separated names, even when config used dashes. Plain
   *  audit text — the row() helper escapes it for blessed markup. */
  function stackLabel(project) {
    return String(getProjectStack(project) || '\u2014').replace(/\s*-\s*/g, ', ');
  }

  function refreshProjectStack(project) {
    if (!project || config.demoMode || project.stack) return;
    const stack = detectStack(project.path);
    stackInfo.set(project.path, stack);
    if (selectedProject() === project) updateCard();
  }

  function openGitCommitModal() {
    const project = selectedProject();
    if (!project) return false;
    if (gitModal) {
      gitModal.textbox.focus();
      return true;
    }

    let generated;
    try {
      generated = generateCommitMessage(project.path);
    } catch (_) {
      generated = 'Update project files';
    }
    if (generated === null) {
      appendLog(project, `{${STATUS_FG.exp}-fg}⚠ No changes to commit.{/${STATUS_FG.exp}-fg}`, 'system');
      setStatus(`${project.name}: No changes to commit.`);
      return true;
    }

    const width = Math.max(32, Math.min(72, screen.cols - 4));
    const height = Math.max(10, Math.min(14, screen.rows - 4));
    const modal = blessed.box({
      parent: screen,
      top: 'center',
      left: 'center',
      width,
      height,
      tags: true,
      keys: true,
      border: { type: 'line' },
      style: { bg: THEME.bg, fg: THEME.text, border: { fg: THEME.accent, bg: THEME.bg }, label: { fg: THEME.accent, bg: THEME.bg } },
    });
    modal.setLabel(` Commit ${project.name} `);
    blessed.text({
      parent: modal,
      top: 1,
      left: 2,
      width: width - 4,
      height: 1,
      tags: true,
      content: 'enter commits and pushes, esc cancels',
      style: { fg: THEME.textDim },
    });
    const textbox = blessed.textbox({
      parent: modal,
      top: 3,
      left: 2,
      width: width - 4,
      height: Math.max(3, height - 7),
      keys: true,
      mouse: true,
      value: generated || 'Update project files',
      style: {
        fg: THEME.text,
        bg: THEME.bg,
        focus: { fg: THEME.text, bg: THEME.raised },
      },
    });
    blessed.text({
      parent: modal,
      bottom: 1,
      left: 2,
      width: width - 4,
      height: 1,
      tags: true,
      content: 'Stages everything in the folder. ctrl+r suggests a message again.',
      style: { fg: THEME.textDim },
    });

    // A chord, not a bare letter: every plain key has to stay typeable.
    const originalListener = textbox._listener;
    textbox._listener = function(ch, key) {
      if (key.full === 'C-r') {
        let next = null;
        try { next = generateCommitMessage(project.path); } catch (_) { /* keep the default */ }
        textbox.setValue(next || 'Update project files');
        screen.render();
        return;
      }
      return originalListener.call(this, ch, key);
    };

    function closeGitModal() {
      if (!gitModal) return;
      gitModal = null;
      try { modal.destroy(); } catch (_) {}
      try { projectList.focus(); } catch (_) {}
      try { screen.render(); } catch (_) {}
    }

    function finish(value) {
      closeGitModal();
      if (value == null) {
        setStatus(`${project.name}: Git commit cancelled.`);
        return;
      }
      const message = String(value).trim();
      if (!message) {
        appendLog(project, `{${STATUS_FG.exp}-fg}⚠ Commit message cannot be empty.{/${STATUS_FG.exp}-fg}`, 'system');
        setStatus(`${project.name}: Commit message cannot be empty.`);
        return;
      }
      setImmediate(() => runGitCommit(project, message));
    }

    textbox.on('submit', finish);
    textbox.on('cancel', () => finish(null));
    gitModal = { modal, textbox, close: closeGitModal };
    textbox.readInput();
    screen.render();
    return true;
  }

  function runGitCommit(project, message) {
    logView.followTail();
    appendLog(project, `{${STATUS_FG.live}-fg}[git]{/${STATUS_FG.live}-fg} committing and pushing…`, 'system');
    let result;
    try {
      result = commitAndPush(project.path, message, {
        onOutput: (line, stream) => appendLog(project, line, stream),
      });
    } catch (err) {
      appendLog(project, `{#ff8787-fg}✗ Git operation failed: ${escapeBraces(err.message)}{/#ff8787-fg}`, 'system');
      setStatus(`${project.name}: Git operation failed: ${err.message}`);
      refreshProjectGit(project, { force: true });
      return;
    }

    if (result.warning) {
      appendLog(project, `{${STATUS_FG.exp}-fg}⚠ ${escapeBraces(result.warning)}{/${STATUS_FG.exp}-fg}`, 'system');
      setStatus(`${project.name}: ${result.warning}`);
      return;
    }
    if (!result.ok) {
      appendLog(project, `{#ff8787-fg}✗ ${escapeBraces(result.error)}{/#ff8787-fg}`, 'system');
      setStatus(`${project.name}: ${result.error}`);
      refreshProjectGit(project, { force: true });
      return;
    }

    const fileCount = result.fileCount || 1;
    appendLog(
      project,
      `{${STATUS_FG.live}-fg}✓ [git] Committed and pushed ${fileCount} files: "${escapeBraces(result.message)}"{/${STATUS_FG.live}-fg}`,
      'system'
    );
    setStatus(`${project.name}: committed and pushed.`);
    refreshProjectGit(project, { force: true });
  }

  function startDevServer() {
    const project = selectedProject();
    if (!project) return;

    const existing = servers.get(project.path);
    if (existing) {
      logView.followTail();
      appendLog(project, `already running (pid ${existing.pid})`, 'system');
      setStatus(`${project.name}: dev server already running (pid ${existing.pid}).`);
      return;
    }

    setStatus(`Starting dev server for ${project.name}\u2026`);
    logView.followTail();
    const result = servers.start(project);

    if (!result.ok) {
      appendLog(project, `{#ff8787-fg}could not start: ${escapeBraces(result.error)}{/#ff8787-fg}`, 'system');
      setStatus(`Could not start ${project.name}: ${result.error}`);
    } else {
      appendLog(project, `logs streaming into the OUTPUT pane — press shift+x to stop`, 'system');
    }
    refreshList();
    updateCard();
  }

  function stopDevServer() {
    const project = selectedProject();
    if (!project) return;
    if (!servers.isRunning(project.path)) {
      setStatus(`${project.name}: no dev server is running.`);
      return false;
    }
    servers.stop(project.path);
    appendLog(project, `stopping dev server\u2026`, 'system');
    setStatus(`Stopped the dev server for ${project.name}.`);
    refreshList();
    updateCard();
    return true;
  }

  async function openTool(kind) {
    const project = selectedProject();
    if (!project) return;

    if (kind === 'editor') {
      const command = project.editorCommand || config.editorCommand;
      setStatus(`Opening editor for ${project.name} in a new terminal window\u2026`);
      appendLog(project, `opening editor in a new terminal: ${escapeBraces(command)}`, 'system');
      const result = await openInNewTerminal({ cwd: project.path, command });
      if (result.ok) {
        appendLog(project, `{${STATUS_FG.live}-fg}new ${escapeBraces(result.terminal)} window \u2192 ${escapeBraces(displayPath(project.path, config.root))}{/${STATUS_FG.live}-fg}`, 'system');
        setStatus(`Opened editor in a new terminal window.`);
      } else {
        appendLog(project, `{#ff8787-fg}could not open a terminal: ${escapeBraces(result.error)}{/#ff8787-fg}`, 'system');
        setStatus(`Could not open a terminal for ${project.name}.`);
      }
      return result;
    }

    // Agent: launch in a new terminal with log capture via tee where possible.
    const agentName = AGENT_LABELS[kind] || kind;
    appendLog(project, `{${STATUS_FG.exp}-fg}[${escapeBraces(kind)}]{/${STATUS_FG.exp}-fg} launching ${escapeBraces(agentName)} in a new terminal`, 'system');
    setStatus(`Launching ${agentName} for ${project.name}\u2026`);
    const result = await launchAgent(project, kind);
    if (result.ok) {
      appendLog(project, `{${STATUS_FG.live}-fg}${escapeBraces(agentName)} launched in new ${escapeBraces(result.terminal || 'terminal')} window \u2192 logs \u2192 ${escapeBraces(result.logFile || 'terminal only')}{/${STATUS_FG.live}-fg}`, 'system');
      setStatus(`Launched ${agentName} for ${project.name}.`);
      if (result.logFile) {
        tailAgentLog(project, kind, (line) => appendLog(project, line, 'stdout'));
      }
    } else {
      appendLog(project, `{#ff8787-fg}could not launch ${escapeBraces(agentName)}: ${escapeBraces(result.error)}{/#ff8787-fg}`, 'system');
      setStatus(`Could not launch ${agentName} for ${project.name}.`);
    }
    return result;
  }

  function cycleStatus() {
    const project = selectedProject();
    if (!project) return;
    // If project is missing, offer to remove the missing status (set it to exp)
    if (project.missingSince != null) {
      project.status = 'exp';
      project.missingSince = null;
      appendLog(project, `{${THEME.tag}-fg}[termdeck]{/${THEME.tag}-fg} project recovered, status set to {bold}EXPERIMENTAL{/bold}`, 'system');
      setStatus(`${project.name}: status recovered to EXPERIMENTAL`);
    } else {
      // Unknown / missing statuses enter the cycle at `exp` so a single press
      // gives the project a real status.
      const current = modernStatusOf(project) || 'exp';
      const index = MODERN_STATUSES.indexOf(current);
      const next = MODERN_STATUSES[(index + 1) % MODERN_STATUSES.length];
      project.status = next;
      appendLog(project, `{${THEME.tag}-fg}[termdeck]{/${THEME.tag}-fg} status changed to {bold}${next}{/bold}`, 'system');
      setStatus(`${project.name}: status \u2192 ${next}`);
    }
    if (!config.demoMode) {
      try { saveConfig(config); } catch (_) { /* best effort */ }
    }
    refreshList();
    updateCard();
  }

  function reloadConfig() {
    if (rescan()) setStatus(`Reloaded ${projects.length} projects.`);
    else setStatus('Could not reload the config file.');
  }

  function setFilter(chip) {
    status.chip = chip;
    projectList.select(0);
    refreshList();
    updateCard();
  }

  function openSearch() {
    searchActive = true;
    searchBuffer = status.search || '';
    projectList.focus(); // so space and enter cannot press a focused button
    updateHeader();
    screen.render();
  }

  function closeSearch(value) {
    searchActive = false;
    searchBuffer = '';
    status.search = value || null;
    projectList.select(0);
    projectList.focus();
    refreshList();
    updateCard();
  }

  /** Give the whole body to the output pane, for stack traces and long lines. */
  function toggleZoom() {
    zoomed = !zoomed;
    screen.realloc();
    applyLayout();
    if (zoomed) logBox.focus();
    else projectList.focus();
    refreshList();
    updateCard();
  }

  function toggleHelp() {
    if (helpBox) {
      helpBox.destroy();
      helpBox = null;
      screen.render();
      return;
    }
    projectList.focus();
    const twoUp = screen.cols >= 72;
    const block = ([title, keys]) => [`{bold}${tint(THEME.accent, title)}{/bold}`, ...keys.map(([key, label]) => `{bold}${key.padEnd(11)}{/bold}${dim(label)}`), ''];
    const pad = (text, width) => text + ' '.repeat(Math.max(0, width - plainLength(text)));
    let lines;
    if (twoUp) {
      const [a, b, c, d] = HELP_SECTIONS.map(block);
      const join = (l, r) => Array.from({ length: Math.max(l.length, r.length) }, (_, i) => `${pad(l[i] || '', 34)}${r[i] || ''}`);
      lines = [...join(a, b), ...join(c, d)];
    } else lines = HELP_SECTIONS.flatMap(block);
    helpBox = blessed.box({
      parent: screen,
      top: 'center',
      left: 'center',
      width: twoUp ? 70 : Math.min(40, screen.cols),
      height: Math.min(screen.rows, lines.length + 3),
      tags: true,
      scrollable: true,
      padding: { left: 2, right: 2, top: 1 },
      border: { type: 'line' },
      style: { bg: THEME.bg, fg: THEME.text, border: { fg: THEME.accent, bg: THEME.bg }, label: { fg: THEME.accent, bg: THEME.bg } },
      content: lines.join('\n'),
    });
    helpBox.setLabel(' KEYS ');
    screen.render();
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    if (splash) splash.close();
    clearInterval(rescanTimer);
    if (spinnerTimer) clearInterval(spinnerTimer);
    if (gitModal) gitModal.close();
    if (status.timer) clearTimeout(status.timer);
    if (status.quitTimer) clearTimeout(status.quitTimer);
    if (status.clock) clearInterval(status.clock);
    logView.destroy();
    servers.stopAll();
    stopAllMonitoring();
    try { stopAllAgents(); } catch (_) { /* cleanup only */ }
    try {
      screen.destroy();
    } catch (_) {
      /* already gone */
    }
  }

  function quit() {
    const running = servers.runningCount;
    if (running > 0 && !status.quitArmed) {
      status.quitArmed = true;
      setStatus(`Press q again to quit — ${running} dev server${running === 1 ? '' : 's'} will be stopped.`);
      status.quitTimer = setTimeout(() => {
        status.quitArmed = false;
        status.message = null;
        updateFooter();
        screen.render();
      }, 4000);
      return;
    }

    destroy();
    process.exit(0);
  }

  /* ---------------------------------------------------------------- *
   * Git / process-monitor refresh on selection
   * ---------------------------------------------------------------- */

  /** Read git state without blocking the UI; repaints when it arrives. */
  async function refreshProjectGit(project, { force = false } = {}) {
    if (!project || config.demoMode) return;
    refreshProjectStack(project);
    const info = await getGitInfoAsync(project.path, { force });
    if (destroyed) return;
    gitInfo.set(project.path, info);
    if (splash) return;
    refreshList();
    if (selectedProject() === project) updateCard();
  }

  /** Every project, a few at a time. `onEach` drives the launch-screen bar. */
  async function loadAllGit({ force = false, onEach = () => {} } = {}) {
    const queue = config.demoMode ? [] : projects.slice();
    const worker = async () => {
      while (queue.length && !destroyed) {
        try { await refreshProjectGit(queue.shift(), { force }); } catch (_) { /* shown as an em-dash */ }
        onEach();
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
  }

  function stopMonitor() {
    if (!monitoredPath) return;
    try { stopMonitoring(monitoredPath); } catch (_) { /* not critical */ }
    monitoredPath = null;
  }

  function refreshProcessMonitor(project) {
    stopMonitor();
    if (!project || config.demoMode) return;
    if (!project.port) { updateCard(); return; }
    startMonitoring(project, (stats) => {
      processStats.set(project.path, stats);
      if (selectedProject() === project) updateCard();
    }, { intervalMs: 2000 });
    monitoredPath = project.path;
  }

  /* ---------------------------------------------------------------- *
   * Wiring
   * ---------------------------------------------------------------- */

  const selectProject = (item, index) => {
    if (selecting) return;
    if (typeof index !== 'number') { updateCard(); return; }
    const list = filteredProjects();
    if (index >= list.length) return;
    selecting = true;
    try {
      const project = list[index];
      updateFooter();
      updateCard();
      refreshProjectGit(project);
      refreshProcessMonitor(project);
    } finally {
      selecting = false;
    }
  };

  projectList.on('select item', selectProject);
  projectList.on('select', selectProject);
  projectList.on('action', selectProject);
  projectList.on('cancel', () => updateCard());

  /** A hotkey that stays quiet while typing a search or reading an overlay. */
  const hotkey = (keys, action) => screen.key(keys, () => {
    if (!searchActive && !helpBox && !splash) action();
  });

  screen.key(['C-c'], quit);
  hotkey(['q'], quit);
  hotkey(['r', 'd'], startDevServer);
  hotkey(['S-x'], stopDevServer);
  hotkey(['f5'], rescanNow);
  hotkey(['e'], () => openTool('editor'));
  hotkey(['s'], cycleStatus);
  hotkey(['c'], () => openTool('claude'));
  hotkey(['x'], () => openTool('codex'));
  hotkey(['o'], () => openTool('opencode'));
  hotkey(['f'], () => openTool('freebuff'));
  hotkey(['k'], () => openTool('kilocode'));
  hotkey(['g'], openGitCommitModal);
  hotkey(['z'], toggleZoom);
  hotkey(['j'], () => projectList.down(1));
  hotkey(['tab'], () => screen.focusNext());
  hotkey(['S-tab'], () => screen.focusPrevious());
  hotkey(['S-g', 'end'], () => logView.followTail());
  hotkey(['pageup'], () => logView.page(-1));
  hotkey(['pagedown'], () => logView.page(1));
  hotkey(['S-pageup', 'home'], () => logView.scrollTop());

  screen.on('keypress', (ch, key) => {
    if (splash) {
      if (key.full !== 'C-c') splash.close();
      return;
    }
    if (helpBox) {
      if (ch === '?' || key.name === 'escape' || ch === 'q') toggleHelp();
      return;
    }
    if (searchActive) {
      if (key.name === 'escape') closeSearch(null);
      else if (key.name === 'return' || key.name === 'enter') closeSearch(searchBuffer);
      else if (key.name === 'backspace') searchBuffer = searchBuffer.slice(0, -1);
      else if (ch && ch.length === 1 && ch >= ' ') searchBuffer += ch;
      updateHeader();
      screen.render();
      return;
    }

    if (/^[1-6]$/.test(ch || '')) setFilter(ch === '1' ? null : CHIP_ORDER[Number(ch) - 1]);
    else if (ch === '/') openSearch();
    else if (ch === '?') toggleHelp();
    else if (key.name === 'escape' && status.search) closeSearch(null);
  });

  // The project list scrolls itself, so only the right-hand side moves the log.
  const overLog = (data) => !data || data.x === undefined || zoomed || data.x >= layout.listWidth;
  screen.on('wheelup', (data) => { if (overLog(data)) logView.scrollUp(3); });
  screen.on('wheeldown', (data) => { if (overLog(data)) logView.scrollDown(3); });
  screen.on('element focus', () => {
    updateFocus();
    updateFooter();
    if (!splash) screen.render();
  });
  screen.on('resize', () => {
    applyLayout();
    refreshList();
    updateCard();
  });

  const onFatal = (err) => {
    destroy();
    // eslint-disable-next-line no-console
    console.error('\ntermdeck crashed:', err && err.stack ? err.stack : err);
    process.exit(1);
  };
  process.once('uncaughtException', onFatal);
  const onSignal = () => {
    destroy();
    process.exit(0);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  /* ---------------------------------------------------------------- *
   * Boot
   * ---------------------------------------------------------------- */

  applyLayout();
  projectList.focus();
  refreshList();
  updateCard();
  appendLog({ name: 'termdeck', path: '__termdeck__' }, `ready, ${projects.length} projects from ${escapeBraces(displayPath(config.root, config.root))}`, 'system');
  appendLog({ name: 'termdeck', path: '__termdeck__' }, `pick a project, then {bold}r{/bold} runs it, {bold}e{/bold} opens your editor, {bold}?{/bold} lists every key`, 'system');
  if (config.demoMode) {
    const demoProject = projects[0] || { name: 'hyperion-core', path: 'demo' };
    for (const sample of SAMPLE_LOG_LINES) {
      appendLog(demoProject, sample.line, sample.stream);
    }
  }

  if (options.splash) {
    splash = showSplash(screen, {
      total: config.demoMode ? 0 : projects.length,
      label: config.demoMode ? 'dealing the demo deck' : 'reading git state',
      version: VERSION,
      onClose: () => {
        splash = null;
        if (destroyed) return;
        refreshList();
        updateCard();
      },
    });
  }
  loadAllGit({ onEach: () => { if (splash) splash.progress(); } });

  status.clock = setInterval(() => {
    if (splash) return;
    updateHeader();
    screen.render();
  }, 1000);
  if (status.clock.unref) status.clock.unref();

  // Trigger the first process-monitor tick for the initially-selected project.
  const bootMonitor = setTimeout(() => {
    const project = selectedProject();
    if (project) refreshProcessMonitor(project);
  }, 200);
  if (bootMonitor.unref) bootMonitor.unref();

  screen.render();

  // One-shot boot toast (e.g. "✨ Discovered and added 2 new projects") from
  // the launch flow's silent auto-discovery. Routed through setStatus so it
  // lands in the footer and clears itself like every other status message.
  if (options.bootStatus) {
    setStatus(options.bootStatus);
    appendLog({ name: 'termdeck', path: '__termdeck__' }, options.bootStatus, 'system');
  }

  return {
    screen,
    widgets: { header: titleBox, title: titleBox, statsBar: chipStrip, projectList, card, logBox, footer, buttons },
    servers,
    logView,
    runStates,
    gitInfo,
    processStats,
    filteredProjects,
    updateStatus: setStatus,
    layout: () => layout,
    actions: { rescan, setFilter, openSearch, toggleHelp, openGitCommitModal, startDevServer, stopDevServer, openTool, reloadConfig, cycleStatus, quit, destroy, selectedProject },
  };
}

module.exports = { launchDashboard, computeLayout, terminalOptions, LAYOUT, HINTS, SAMPLE_LOG_LINES };
