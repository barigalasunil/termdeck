'use strict';

/**
 * The launch-screen logo: a hand of three cards, drawn on a small pixel grid
 * and printed with half-block characters. The image files in assets/ are the
 * full-size drawing of the same hand.
 */

const COLORS = { face: '#eeeeee', back: '#d70000', pip: '#262626' };

const MARK = { width: 20, height: 14, card: { width: 10, height: 14 } };

/** Back to front, the order in which the cards are dealt. */
const CARDS = [
  { x: 10, color: COLORS.back },
  { x: 5, color: COLORS.back },
  { x: 0, color: COLORS.face },
];

/** A `T` in the corner, where a playing card has its rank. */
const INDEX = [[1, 1], [2, 1], [3, 1], [2, 2], [2, 3], [2, 4]];
/** The pip is a terminal cursor. */
const PIP = [5, 6, 7].flatMap((x) => [7, 8, 9, 10, 11].map((y) => [x, y]));

const GLYPHS = {
  T: ['11111', '00100', '00100', '00100', '00100', '00100'],
  E: ['1111', '1000', '1110', '1000', '1000', '1111'],
  R: ['1110', '1001', '1001', '1110', '1010', '1001'],
  M: ['10001', '11011', '10101', '10001', '10001', '10001'],
  D: ['1110', '1001', '1001', '1001', '1001', '1110'],
  C: ['0111', '1000', '1000', '1000', '1000', '0111'],
  K: ['1001', '1010', '1100', '1010', '1001', '1001'],
};

const emptyGrid = (width, height) => Array.from({ length: height }, () => Array(width).fill(null));

/**
 * The hand as a grid of colours (null = transparent). `lift` says how many rows
 * each card is above its place, back to front; null leaves the card out.
 */
function markGrid({ lift = [0, 0, 0], pip = true } = {}) {
  const { width, height } = MARK.card;
  const grid = emptyGrid(MARK.width, MARK.height);
  const put = (x, y, value) => {
    if (y >= 0 && y < MARK.height && x >= 0 && x < MARK.width) grid[y][x] = value;
  };
  CARDS.forEach((card, index) => {
    if (lift[index] == null) return;
    for (let y = 0; y < height; y += 1) {
      // The extra column is the gap to the card behind.
      for (let x = 0; x <= width; x += 1) {
        const corner = (x === 0 || x === width - 1) && (y === 0 || y === height - 1);
        put(card.x + x, y - lift[index], corner || x === width ? null : card.color);
      }
    }
  });
  if (lift[2] != null) {
    INDEX.forEach(([x, y]) => put(x, y - lift[2], COLORS.back));
    if (pip) PIP.forEach(([x, y]) => put(x, y - lift[2], COLORS.pip));
  }
  return grid;
}

/** TERMDECK as a 6-pixel-high grid. */
function wordmarkGrid() {
  const rows = Array.from({ length: 6 }, () => []);
  [...'TERMDECK'].forEach((letter, index) => {
    if (index) rows.forEach((row) => row.push(null));
    GLYPHS[letter].forEach((bits, y) => {
      for (const bit of bits) rows[y].push(bit === '1' ? 'default' : null);
    });
  });
  return rows;
}

/** Render a pixel grid as blessed-tagged half-block lines (two pixels a row). */
function gridToTags(grid) {
  const lines = [];
  for (let y = 0; y < grid.length; y += 2) {
    let line = '';
    for (let x = 0; x < grid[y].length; x += 1) {
      const top = grid[y][x];
      const bottom = grid[y + 1] ? grid[y + 1][x] : null;
      if (!top && !bottom) line += ' ';
      else if (top === bottom) line += `{${top}-fg}\u2588{/}`;
      else if (!bottom) line += `{${top}-fg}\u2580{/}`;
      else if (!top) line += `{${bottom}-fg}\u2584{/}`;
      else line += `{${top}-fg}{${bottom}-bg}\u2580{/}`;
    }
    lines.push(line);
  }
  return lines;
}

/** Milliseconds until all three cards are down. */
const DEAL_MS = 720;

/** The mark at `elapsed` ms: the cards drop in one by one. */
function markFrame(elapsed) {
  const lift = CARDS.map((_, index) => {
    const t = (elapsed - index * 160) / 260;
    if (t <= 0) return null;
    if (t >= 1) return 0;
    return Math.round(10 * (1 - t) ** 3);
  });
  // Then the cursor blinks.
  return markGrid({ lift, pip: elapsed < DEAL_MS || Math.floor((elapsed - DEAL_MS) / 400) % 2 === 0 });
}

module.exports = { COLORS, MARK, DEAL_MS, markGrid, wordmarkGrid, gridToTags, markFrame };
