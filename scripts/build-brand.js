'use strict';

/**
 * Writes the SVG brand files from the pixel grid in src/brand.js.
 *
 *   npm run brand
 */

const fs = require('fs');
const path = require('path');
const { COLORS, MARK, CARDS, CHEVRON, CURSOR, markGrid, wordmarkGrid } = require('../src/brand');

const ROOT = path.join(__dirname, '..');
const write = (file, text) => {
  const target = path.join(ROOT, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${text}\n`);
  process.stdout.write(`  wrote ${file}\n`);
};

/** Merge each colour into one path of horizontal runs, so there are no seams. */
function gridPaths(grid, ox = 0, oy = 0) {
  const byColor = new Map();
  grid.forEach((row, y) => {
    for (let x = 0; x < row.length; ) {
      const color = row[x];
      let end = x + 1;
      while (end < row.length && row[end] === color) end += 1;
      if (color) byColor.set(color, `${byColor.get(color) || ''}M${ox + x} ${oy + y}h${end - x}v1h-${end - x}z`);
      x = end;
    }
  });
  return [...byColor].map(([color, d]) => `<path fill="${color}" d="${d}"/>`).join('');
}

const pixels = (list, dx, dy) => list.map(([x, y]) => `M${dx + x} ${dy + y}h1v1h-1z`).join('');
const svg = (viewBox, width, height, body, title = 'TermDeck') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${width}" height="${height}" role="img" aria-label="${title}" shape-rendering="crispEdges">${body}</svg>`;

/** Each card as its own group, so CSS can deal them one at a time. */
function animatedMark(prefix) {
  const cards = CARDS.map((card, index) => {
    // Draw the full mark up to this card, then keep only this card's colour.
    const color = COLORS[card.key];
    const grid = markGrid({ prompt: false, cursor: false }).map((row) => row.map((c) => (c === color ? c : null)));
    return `<g class="${prefix}c ${prefix}c${index}">${gridPaths(grid)}</g>`;
  }).join('');
  const front = CARDS[2];
  return {
    body: `${cards}<path class="${prefix}p" fill="${COLORS.ink}" d="${pixels(CHEVRON, front.x, front.y)}"/><path class="${prefix}k" fill="${COLORS.ink}" d="${pixels(CURSOR, front.x, front.y)}"/>`,
    css:
      `@media (prefers-reduced-motion:no-preference){` +
      `.${prefix}c{animation:${prefix}deal 3.6s cubic-bezier(.2,.8,.2,1) infinite both}` +
      `.${prefix}c1{animation-delay:.16s}.${prefix}c2{animation-delay:.32s}` +
      `.${prefix}p{animation:${prefix}show 3.6s step-end infinite}` +
      `.${prefix}k{animation:${prefix}blink 3.6s step-end infinite}` +
      `@keyframes ${prefix}deal{0%{transform:translateY(-8px);opacity:0}9%,88%{transform:none;opacity:1}95%,100%{transform:translateY(3px);opacity:0}}` +
      `@keyframes ${prefix}show{0%{opacity:0}20%{opacity:1}90%{opacity:0}}` +
      `@keyframes ${prefix}blink{0%{opacity:0}24%{opacity:1}36%{opacity:0}48%{opacity:1}60%{opacity:0}72%{opacity:1}84%{opacity:0}}}`,
  };
}

const { width: W, height: H } = MARK;
const word = wordmarkGrid();
const WORD_SCALE = 1.9;
const WORD_W = (word[0].length * WORD_SCALE).toFixed(1);

// The mark alone, transparent.
write('assets/logo.svg', svg(`0 0 ${W} ${H}`, W * 16, H * 16, gridPaths(markGrid())));

// App icon: the mark on an ink tile.
const icon = svg('0 0 26 26', 512, 512, `<rect width="26" height="26" rx="5" fill="${COLORS.ink}" shape-rendering="auto"/>${gridPaths(markGrid(), 4, 5)}`);
write('assets/icon.svg', icon);
write('docs/favicon.svg', icon);

// Looping loader.
const loader = animatedMark('l');
write('assets/logo-loading.svg', svg(`-1 -9 ${W + 2} ${H + 13}`, 240, 348, `<style>${loader.css}</style>${loader.body}`, 'TermDeck loading'));

// README banner: mark, wordmark and a blinking cursor. It has its own
// background, so it reads the same on GitHub light and dark.
const BW = 128;
const BH = 34;
const banner = svg(
  `0 0 ${BW} ${BH}`, BW * 10, BH * 10,
  `<style>@media (prefers-reduced-motion:no-preference){.k{animation:k 1.1s step-end infinite}@keyframes k{50%{opacity:0}}}</style>` +
  `<rect width="${BW}" height="${BH}" rx="2" fill="${COLORS.ink}" shape-rendering="auto"/>` +
  `<g transform="translate(12 9)">${gridPaths(markGrid({ cursor: false }))}<path class="k" fill="${COLORS.ink}" d="${pixels(CURSOR, CARDS[2].x, CARDS[2].y)}"/></g>` +
  `<g transform="translate(38 9.5) scale(${WORD_SCALE})">${gridPaths(word)}</g>` +
  `<text x="38" y="26" fill="#9e9e9e" font-family="ui-monospace,SFMono-Regular,Menlo,Consolas,monospace" font-size="2.9" textLength="${WORD_W}" lengthAdjust="spacingAndGlyphs" shape-rendering="auto">every local project, one terminal</text>`
);
write('assets/banner.svg', banner);
