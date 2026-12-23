'use strict';

/**
 * The dashboard. computeLayout() turns the terminal size into rows and columns
 * and applyLayout() pushes them into the widgets, at boot and on every resize.
 */

const path = require('path');
const blessed = require('blessed');

const { DevServerManager } = require('./devServer');
const { openInNewTerminal } = require('./terminal');
const { LogView } = require('./logView');
const { MODERN_STATUSES, loadConfig, loadConfigFromPath, displayPath, saveConfig, autoDiscoverProjects, projectFolders, projectsIn, addProjectFolder, removeProjectFolder, hideProject, unhideProject } = require('./config');
const { escapeBraces, truncate, timestamp, timeAgo } = require('./util');
const { getGitInfoAsync, detectStack, generateCommitMessage, commitAndPush } = require('./projectManager');
const { launchAgent, tailAgentLog, stopAllAgents, activeTails } = require('./agentManager');
const { startMonitoring, stopMonitoring, stopAllMonitoring } = require('./processMonitor');
const { wordmarkGrid, gridToTags } = require('./brand');
const { showSplash } = require('./splash');

// blessed fills its colour cache with 8-colour values while loading, which
// would turn every 256-colour value into one of eight. Start it empty.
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

// Named colours come from the user's own terminal theme, so termdeck looks like
// it belongs there. Colour only ever means state: running, changed, failed.
const THEME = {
  bg: 'default',
  text: 'default',
  textDim: '#8a8a8a',
  border: '#585858',
  error: 'lightred',
};

const STATUS_FG = {
  live: 'green',
  exp: 'yellow',
  pend: 'cyan',
  scrap: '#767676',
  unknown: 'lightred',
};

/** Full words shown in the details pane. */
const STATUS_FULL = { live: 'live', exp: 'experimental', pend: 'pending', scrap: 'scrapped' };

/** Agent buttons name the agent explicitly instead of a bare key hint. */
const AGENT_LABELS = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  freebuff: 'Freebuff',
  kilocode: 'Kilocode',
};

/** Colours for the project-name prefix in the output pane. */
const PROJECT_COLORS = ['cyan', 'magenta', 'green', 'yellow', 'lightblue', 'lightmagenta'];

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
  ['/', 'search'], ['p', 'folders'], ['D', 'remove'], ['z', 'zoom'], ['F5', 'rescan'], ['q', 'quit'],
];
const HINTS = FOOTER_KEYS.map(([key, label]) => `${key} ${label}`).join('  ');

/** Everything the `?` overlay lists. Keep in step with README.md. */
const HELP_SECTIONS = [
  ['Move', [['\u2191 \u2193', 'pick a project'], ['tab', 'next pane'], ['1-6', 'filter by status'], ['/', 'search (regex)'], ['F5', 'rescan for projects'], ['p', 'folders, auto refresh']]],
  ['Project', [['r', 'run dev server'], ['X', 'stop dev server'], ['e', 'open in editor'], ['g', 'commit and push'], ['s', 'change status'], ['D / del', 'take off the list']]],
  ['Agents', [['c', 'Claude Code'], ['x', 'Codex'], ['o', 'OpenCode'], ['f', 'Freebuff'], ['k', 'Kilocode']]],
  ['Output', [['PgUp PgDn', 'scroll'], ['Home', 'oldest line'], ['G / End', 'follow newest'], ['z', 'zoom in / out']]],
];

/** What the output pane shows in --demo. */
const SAMPLE_LOG_LINES = [
  { stream: 'stdout', line: '> portfolio@1.4.0 dev' },
  { stream: 'stdout', line: '> next dev' },
  { stream: 'stdout', line: '- Local:  http://localhost:3000' },
  { stream: 'stdout', line: 'Compiled / in 1284ms' },
  { stream: 'stderr', line: 'Image "/me.jpg" has no width, layout may shift' },
  { stream: 'stdout', line: 'Compiled /projects in 311ms' },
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
  let overlay = null; // { onKey, draw, close }: the folders panel or a yes/no question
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
   * on F5 and on the auto refresh timer.
   * @returns {string[]|null} names of the projects that were added, null on failure
   */
  function rescan() {
    const fresh = configLoader();
    if (!fresh) return null;
    const keep = selectedProject();
    let added = [];
    if (!config.demoMode) {
      const discovered = autoDiscoverProjects(fresh);
      added = discovered.added;
      if (added.length) {
        fresh.projects = discovered.projects;
        try { saveConfig(fresh); } catch (_) { /* keep the in-memory list */ }
      }
    }
    ['root', 'devCommand', 'editorCommand', 'agentCommand', 'openBrowser', 'discoveryRoots', 'discoveryIntervalMinutes', 'hidden'].forEach((key) => { config[key] = fresh[key]; });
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

  let rescanTimer = null;
  function startAutoRefresh() {
    clearInterval(rescanTimer);
    rescanTimer = null;
    if (!config.discoveryIntervalMinutes) return; // off
    rescanTimer = setInterval(() => {
      // Not while the user is in the middle of something.
      if (overlay || gitModal || searchActive || splash) return;
      try { rescan(); } catch (_) { /* a background rescan must never crash the UI */ }
    }, config.discoveryIntervalMinutes * 60 * 1000);
    if (rescanTimer.unref) rescanTimer.unref();
  }
  if (config.discoveryIntervalMinutes == null) config.discoveryIntervalMinutes = 30;
  startAutoRefresh();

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
      selected: { inverse: true },
    },
  });
  pane(projectList, ' projects ');

  const card = blessed.box({ parent: screen, tags: true, scrollable: true, mouse: true, border: { type: 'line', fg: THEME.border } });
  pane(card, ' details ');
  card._label.style.fg = THEME.text;
  const gitNote = paneNote(card);

  const actionsShell = blessed.box({ parent: screen, height: 5, tags: true, border: { type: 'line', fg: THEME.border } });
  pane(actionsShell, ' actions ');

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
        focus: { inverse: true },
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
      button.setContent(` {bold}${key}{/bold} ${label}`);
    });
  }

  // Created after the buttons so tab order is list -> actions -> output.
  const logBox = blessed.list({
    parent: screen,
    tags: true,
    keys: true,
    mouse: true,
    invertSelected: false,
    border: { type: 'line', fg: THEME.border },
    style: { bg: THEME.bg, item: { fg: THEME.text, bg: THEME.bg }, selected: { fg: THEME.text, bg: THEME.bg } },
  });
  pane(logBox, ' output ');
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
    if (logView.paused) logNote.set(tint(STATUS_FG.exp, `paused${logView.pendingNew ? `, ${logView.pendingNew} new` : ''} \u00b7 G to follow`), ' output ');
    else logNote.set('', ' output ');
  }

  /** Light up the border and title of the pane that has the keyboard. */
  function updateFocus() {
    const active = currentPane();
    [[projectList, 'PROJECTS'], [actionsShell, 'ACTIONS'], [logBox, 'OUTPUT']].forEach(([el, name]) => {
      el.style.border.fg = active === name ? THEME.text : THEME.border;
      if (el._label) el._label.style.fg = active === name ? THEME.text : THEME.textDim;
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
      ? `{bold}TERMDECK{/bold}`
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
      box.style.inverse = chip.active;
      const key = layout.mainWidth + layout.listWidth >= 90 ? `${dim(chip.index + 1)} ` : '';
      const label = chip.active ? ` ${key ? `${chip.index + 1} ` : ''}${name} ${chip.count} ` : ` ${key}${tint(color, name)} ${dim(chip.count)} `;
      box.left = left;
      box.width = plainLength(label);
      box.setContent(label);
      if (!chip.hidden) left += box.width;
    });

    const room = Math.max(8, screen.cols - left - 3);
    let label;
    if (searchActive) label = `{bold}/{/bold} ${escapeBraces(searchBuffer)}{inverse} {/inverse}`;
    else if (status.search) label = `/ ${escapeBraces(status.search)}  ${dim('esc clears')}`;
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
    if (state && state.status === 'starting') return `starting${'.'.repeat(spinnerTick % 4).padEnd(3)} ${dim(`pid ${state.pid}, waiting for a URL`)}`;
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
      }, 400);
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
      card.setLabel(' details ');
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
    const fullLabel = modern ? STATUS_FULL[modern] || modern : 'no status';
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
    projectList.setLabel(` projects ${shown} `);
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
    footer.setContent(` {bold}${tint(THEME.text, escapeBraces(message))}{/bold}`);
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
      const tag = visible.startsWith('[') ? '' : `{${THEME.textDim}-fg}[termdeck]{/${THEME.textDim}-fg} `;
      logView.push(`${time} ${tag}${line}`);
      return;
    }
    const fg = colorFor(project);
    const prefix = `{${THEME.textDim}-fg}${timestamp()}{/${THEME.textDim}-fg} {${fg}-fg}${escapeBraces(truncate(project.name, 16))}{/${fg}-fg}`;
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
      style: { bg: THEME.bg, fg: THEME.text, border: { fg: THEME.text, bg: THEME.bg }, label: { fg: THEME.text, bg: THEME.bg } },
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
        focus: { fg: THEME.text, bg: '#303030' },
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
      appendLog(project, `shift+x stops it`, 'system');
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
      appendLog(project, `{${THEME.textDim}-fg}[termdeck]{/${THEME.textDim}-fg} project recovered, status set to {bold}EXPERIMENTAL{/bold}`, 'system');
      setStatus(`${project.name}: status recovered to EXPERIMENTAL`);
    } else {
      // Unknown / missing statuses enter the cycle at `exp` so a single press
      // gives the project a real status.
      const current = modernStatusOf(project) || 'exp';
      const index = MODERN_STATUSES.indexOf(current);
      const next = MODERN_STATUSES[(index + 1) % MODERN_STATUSES.length];
      project.status = next;
      appendLog(project, `{${THEME.textDim}-fg}[termdeck]{/${THEME.textDim}-fg} status changed to {bold}${next}{/bold}`, 'system');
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

  /** Save after a change made in the UI, then repaint everything that shows it. */
  function listChanged() {
    if (!config.demoMode) {
      try { saveConfig(config); } catch (err) { setStatus(`Could not save: ${err.message}`); }
    }
    rebuildPalette();
    refreshList();
    updateCard();
  }

  const popupStyle = () => ({ bg: THEME.bg, fg: THEME.text, border: { fg: THEME.text, bg: THEME.bg }, label: { fg: THEME.text, bg: THEME.bg } });

  /** A yes/no question. `done(true)` only for y or enter. */
  function confirm(question, detail, done) {
    const width = Math.min(screen.cols, Math.max(44, Math.min(76, Math.max(question.length, detail.length) + 10)));
    const wrapped = [question, detail].filter((text) => text.length > width - 8).length;
    const box = blessed.box({
      parent: screen, top: 'center', left: 'center', width, height: 7 + wrapped, tags: true,
      padding: { left: 2, right: 2, top: 1 }, border: { type: 'line' }, style: popupStyle(),
      content: `${escapeBraces(question)}\n${dim(escapeBraces(detail))}\n\n{bold}y{/bold} ${dim('yes')}   {bold}n{/bold} ${dim('no')}`,
    });
    const close = () => { overlay = null; box.destroy(); };
    overlay = {
      close,
      draw: () => { box.setFront(); screen.render(); },
      onKey(ch, key) {
        const yes = ch === 'y' || ch === 'Y' || key.name === 'enter';
        if (!yes && ch !== 'n' && ch !== 'N' && ch !== 'q' && key.name !== 'escape') return;
        close();
        done(yes);
        screen.render();
      },
    };
    projectList.focus();
    screen.render();
  }

  /** Take the selected project off the list. Its files stay where they are. */
  function removeProject() {
    const project = selectedProject();
    if (!project) return;
    if (servers.isRunning(project.path)) {
      setStatus(`${project.name} is running. Stop it first with X.`);
      return;
    }
    confirm(`Take ${project.name} off the list?`, 'The files stay on disk. p brings it back.', (yes) => {
      if (!yes || !hideProject(config, project)) return;
      listChanged();
      setStatus(`Removed ${project.name} from the list.`);
    });
  }

  const REFRESH_CHOICES = [0, 1, 5, 15, 30, 60];
  const refreshLabel = (minutes) => (minutes ? `every ${minutes === 1 ? 'minute' : `${minutes} minutes`}` : 'off');

  /** Folders that are scanned, the auto refresh interval, and removed projects. */
  function openFolders(startAt = 0) {
    let cursor = startAt;
    const box = blessed.box({ parent: screen, top: 'center', left: 'center', tags: true, padding: { left: 2, right: 2, top: 1 }, border: { type: 'line' }, style: popupStyle() });
    box.setLabel(' folders ');

    /** Every line of the panel; the ones with a `kind` can be selected. */
    function rows() {
      const hidden = config.hidden || [];
      const hint = (text) => ({ text, dim: true });
      return [
        hint('Projects are picked up from'),
        ...projectFolders(config).map((folder) => ({ kind: 'folder', folder, text: short(folder), note: `${projectsIn(config, folder).length} projects` })),
        { kind: 'add', text: '+ add a folder' },
        { text: '' },
        { kind: 'refresh', text: 'Auto refresh', note: refreshLabel(config.discoveryIntervalMinutes) },
        { text: '' },
        hint(hidden.length ? 'Taken off the list' : 'Nothing taken off the list'),
        ...hidden.map((project) => ({ kind: 'hidden', project, text: project.name, note: short(path.dirname(project.path)) })),
      ];
    }
    const short = (dir) => displayPath(dir, null);
    const KEYS = {
      folder: 'd stop using this folder',
      add: 'enter type a path',
      refresh: 'enter change',
      hidden: 'enter put back',
    };

    function draw() {
      const all = rows();
      const picks = all.filter((row) => row.kind);
      cursor = Math.max(0, Math.min(cursor, picks.length - 1));
      const width = Math.min(screen.cols, 72);
      const inner = width - 6;
      const height = Math.min(screen.rows, all.length + 6);
      const room = Math.max(1, height - 6);
      const at = all.indexOf(picks[cursor]);
      const from = Math.max(0, Math.min(at - Math.floor(room / 2), all.length - room));
      const lines = all.slice(from, from + room).map((row) => {
        if (row.dim) return dim(row.text);
        if (!row.kind) return '';
        const note = truncate(row.note || '', Math.max(12, Math.floor(inner / 2)));
        const text = truncate(row.text, inner - note.length - 3);
        const gap = ' '.repeat(Math.max(1, inner - text.length - note.length - 2));
        if (row === picks[cursor]) return `{inverse} ${escapeBraces(text)}${gap}${escapeBraces(note)} {/inverse}`;
        return ` ${escapeBraces(text)}${gap}${dim(escapeBraces(note))}`;
      });
      Object.assign(box, { width, height });
      box.setContent([...lines, '', dim(`${KEYS[picks[cursor].kind]}   esc close`)].join('\n'));
      box.setFront();
      screen.render();
      return picks[cursor];
    }

    function close() {
      overlay = null;
      box.destroy();
      projectList.focus();
    }
    const reopen = () => openFolders(cursor);

    function dropFolder(folder) {
      const inside = projectsIn(config, folder);
      const running = inside.find((p) => servers.isRunning(p.path));
      if (running) { setStatus(`${running.name} is running. Stop it first with X.`); return; }
      if (projectFolders(config).length < 2) { setStatus('This is the only folder. Add another one first.'); return; }
      close();
      confirm(`Stop using ${short(folder)}?`, `Its ${inside.length} projects leave the list. The files stay on disk.`, (yes) => {
        if (yes) {
          const result = removeProjectFolder(config, folder);
          listChanged();
          setStatus(result.error || `Removed ${result.removed} projects from the list.`);
        }
        reopen();
      });
    }

    function addFolder() {
      close();
      askPath((input) => {
        if (input != null) {
          const result = addProjectFolder(config, input);
          if (result.error) setStatus(result.error);
          else {
            listChanged();
            loadAllGit();
            setStatus(result.added.length ? `Added ${result.added.length}: ${result.added.join(', ')}` : 'Folder added, nothing new in it.');
          }
        }
        reopen();
      });
    }

    overlay = {
      close,
      draw,
      onKey(ch, key) {
        const picks = rows().filter((row) => row.kind);
        const row = picks[cursor];
        if (key.name === 'escape' || ch === 'q' || ch === 'p') { close(); screen.render(); return; }
        if (key.name === 'up' || ch === 'k') cursor -= 1;
        else if (key.name === 'down' || ch === 'j') cursor += 1;
        else if (row.kind === 'folder' && (ch === 'd' || ch === 'D' || key.name === 'delete')) { dropFolder(row.folder); return; }
        else if (key.name === 'enter' && row.kind === 'add') { addFolder(); return; }
        else if (key.name === 'enter' && row.kind === 'refresh') {
          const next = REFRESH_CHOICES.find((minutes) => minutes > config.discoveryIntervalMinutes);
          config.discoveryIntervalMinutes = next === undefined ? 0 : next;
          startAutoRefresh();
          listChanged();
        } else if (key.name === 'enter' && row.kind === 'hidden') {
          unhideProject(config, row.project);
          listChanged();
          refreshProjectGit(row.project);
          setStatus(`${row.project.name} is back on the list.`);
        } else return;
        draw();
      },
    };
    box.focus();
    draw();
  }

  /** One-line path prompt. Calls back with the text, or null on esc. */
  function askPath(done) {
    const width = Math.min(screen.cols, 72);
    const box = blessed.box({ parent: screen, top: 'center', left: 'center', width, height: 7, tags: true, border: { type: 'line' }, style: popupStyle() });
    box.setLabel(' add a folder ');
    const input = blessed.textbox({ parent: box, top: 1, left: 2, width: width - 6, height: 1, keys: true, mouse: true, style: { fg: THEME.text, bg: '#303030' } });
    blessed.text({ parent: box, top: 3, left: 2, tags: true, content: dim(`the folder that holds your projects, like ${process.platform === 'win32' ? 'D:\\Code' : '~/code'}`), style: { bg: THEME.bg } });
    let answered = false;
    const finish = (value) => {
      if (answered) return;
      answered = true;
      overlay = null;
      box.destroy();
      done(value);
      screen.render();
    };
    overlay = { onKey() {}, draw: () => { box.setFront(); screen.render(); }, close: () => { overlay = null; box.destroy(); } };
    input.on('submit', finish);
    input.on('cancel', () => finish(null));
    input.readInput();
    screen.render();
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
    const block = ([title, keys]) => [`{bold}${title}{/bold}`, ...keys.map(([key, label]) => `{bold}${key.padEnd(11)}{/bold}${dim(label)}`), ''];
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
      style: { bg: THEME.bg, fg: THEME.text, border: { fg: THEME.text, bg: THEME.bg }, label: { fg: THEME.text, bg: THEME.bg } },
      content: lines.join('\n'),
    });
    helpBox.setLabel(' keys ');
    screen.render();
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    if (splash) splash.close();
    clearInterval(rescanTimer);
    if (overlay) overlay.close();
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
    if (!searchActive && !helpBox && !overlay && !splash) action();
  });

  screen.key(['C-c'], quit);
  hotkey(['q'], quit);
  hotkey(['r', 'd'], startDevServer);
  hotkey(['S-x'], stopDevServer);
  hotkey(['f5'], rescanNow);
  hotkey(['p'], () => openFolders());
  hotkey(['S-d', 'delete'], removeProject);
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
    if (overlay) {
      overlay.onKey(ch, key);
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
    if (overlay) overlay.draw();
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
    const demoProject = projects[0] || { name: 'demo', path: 'demo' };
    for (const sample of SAMPLE_LOG_LINES) {
      appendLog(demoProject, sample.line, sample.stream);
    }
  }

  if (options.splash) {
    splash = showSplash(screen, {
      total: config.demoMode ? 0 : projects.length,
      label: config.demoMode ? 'sample projects' : 'reading git state',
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

  // One-shot boot note (e.g. "Added 2 new projects") from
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
    actions: { openFolders, removeProject, rescan, setFilter, openSearch, toggleHelp, openGitCommitModal, startDevServer, stopDevServer, openTool, reloadConfig, cycleStatus, quit, destroy, selectedProject },
  };
}

module.exports = { launchDashboard, computeLayout, terminalOptions, LAYOUT, HINTS, SAMPLE_LOG_LINES };
