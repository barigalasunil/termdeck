'use strict';

/**
 * Launch screen: the three cards of the logo are dealt onto the table while
 * termdeck reads the git state of every project. The bar tracks that real work.
 *
 * It closes when the work is done (never before the deal animation has played),
 * after MAX_MS at the latest, or on any key. Whatever is still loading then
 * simply carries on behind the dashboard.
 */

const blessed = require('blessed');
const { COLORS, MARK, DEAL_MS, markFrame, wordmarkGrid, gridToTags } = require('./brand');

const FRAME_MS = 50;
const MIN_MS = DEAL_MS + 500;
const MAX_MS = 3000;
const BAR_WIDTH = 41;

function showSplash(screen, { total = 0, label = 'reading git state', version = '', onClose = () => {} } = {}) {
  const started = Date.now();
  let done = 0;
  let closed = false;

  const root = blessed.box({ parent: screen, top: 0, left: 0, width: '100%', height: '100%', style: { bg: COLORS.ink } });
  const roomy = screen.rows >= 20 && screen.cols >= 46;
  const markRows = MARK.height / 2;
  const height = (roomy ? markRows + 2 : 0) + 3 + 3;
  const stage = blessed.box({
    parent: root, top: 'center', left: 'center', width: BAR_WIDTH + 2, height, style: { bg: COLORS.ink },
  });
  const line = (top, rows, width) => blessed.box({
    parent: stage, top, left: 'center', width, height: rows, tags: true, style: { bg: COLORS.ink, fg: COLORS.text },
  });
  const mark = roomy ? line(0, markRows, MARK.width) : null;
  const wordTop = roomy ? markRows + 2 : 0;
  line(wordTop, 3, BAR_WIDTH).setContent(gridToTags(wordmarkGrid()).join('\n'));
  const bar = line(wordTop + 4, 1, BAR_WIDTH);
  const caption = line(wordTop + 5, 1, BAR_WIDTH);
  caption.style.fg = '#8a8a8a';

  function draw() {
    const elapsed = Date.now() - started;
    if (mark) mark.setContent(gridToTags(markFrame(elapsed)).join('\n'));
    const ratio = total ? Math.min(1, done / total) : 1;
    const filled = Math.round(BAR_WIDTH * Math.min(ratio, elapsed / DEAL_MS));
    bar.setContent(`{${COLORS.live}-fg}${'\u2501'.repeat(filled)}{/}{#444444-fg}${'\u2501'.repeat(BAR_WIDTH - filled)}{/}`);
    const left = total ? `${label} ${Math.min(done, total)}/${total}` : label;
    caption.setContent(left + `v${version}`.padStart(Math.max(1, BAR_WIDTH - left.length)));
    root.setFront();
    screen.render();
    if (elapsed >= MAX_MS || (elapsed >= MIN_MS && ratio >= 1)) close();
  }

  function close() {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    root.destroy();
    onClose();
  }

  const timer = setInterval(draw, FRAME_MS);
  draw();

  return { progress: () => { done += 1; }, close, get closed() { return closed; } };
}

module.exports = { showSplash, MIN_MS, MAX_MS };
