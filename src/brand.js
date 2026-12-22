'use strict';

/**
 * The termdeck brand, as pixels.
 *
 * The mark is a deck of three project cards, one per status colour (live, exp,
 * pend), with a shell prompt on the front card. Everything is drawn on one
 * small pixel grid so the terminal splash (half-block characters) and the
 * SVG/PNG files (see scripts/build-brand.js) are the exact same picture.
 */

const COLORS = {
  ink: '#121212',
  live: '#87d787',
  exp: '#ffd75f',
  pend: '#87afd7',
  text: '#dadada',
};

const MARK = { width: 18, height: 16, card: { width: 12, height: 10 } };

/** Back to front, the order in which the cards are dealt. */
const CARDS = [
  { key: 'pend', x: 6, y: 0 },
  { key: 'exp', x: 3, y: 3 },
  { key: 'live', x: 0, y: 6 },
];

/** Prompt pixels, relative to the front card. */
const CHEVRON = [
  [2, 2], [3, 2], [3, 3], [4, 3], [4, 4], [5, 4], [3, 5], [4, 5], [2, 6], [3, 6],
];
const CURSOR = [[7, 7], [8, 7], [9, 7]];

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
 * The mark as a grid of colour strings (null = transparent).
 * @param {object} [options]
 * @param {number[]} [options.lift]  rows each card sits above its resting place
 *   (null hides the card), back to front — used by the deal animation
 * @param {boolean} [options.prompt] draw the chevron
 * @param {boolean} [options.cursor] draw the cursor
 */
function markGrid({ lift = [0, 0, 0], prompt = true, cursor = true } = {}) {
  const grid = emptyGrid(MARK.width, MARK.height);
  const { width, height } = MARK.card;
  const put = (x, y, value) => {
    if (y >= 0 && y < MARK.height && x >= 0 && x < MARK.width) grid[y][x] = value;
  };

  CARDS.forEach((card, index) => {
    if (lift[index] == null) return;
    const top = card.y - lift[index];
    // One transparent pixel above and to the right keeps the cards apart.
    for (let y = -1; y < height; y += 1) {
      for (let x = 0; x <= width; x += 1) {
        const edge = y < 0 || x === width;
        const corner = (x === 0 || x === width - 1) && (y === 0 || y === height - 1);
        if (corner && !edge) {
          // Rounded corner: clear it only where it would touch the card behind.
          if (y === 0 || x === width - 1) put(card.x + x, top + y, null);
        } else put(card.x + x, top + y, edge ? null : COLORS[card.key]);
      }
    }
  });

  if (lift[2] != null) {
    const front = CARDS[2];
    const ink = (pixels) => pixels.forEach(([x, y]) => put(front.x + x, front.y - lift[2] + y, COLORS.ink));
    if (prompt) ink(CHEVRON);
    if (cursor) ink(CURSOR);
  }
  return grid;
}

/** TERMDECK as a 6-pixel-high grid, second word in the accent colour. */
function wordmarkGrid({ color = COLORS.text, accent = COLORS.live, split = 4 } = {}) {
  const rows = Array.from({ length: 6 }, () => []);
  [...'TERMDECK'].forEach((letter, index) => {
    if (index) rows.forEach((row) => row.push(null));
    GLYPHS[letter].forEach((bits, y) => {
      for (const bit of bits) rows[y].push(bit === '1' ? (index < split ? color : accent) : null);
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

/** Milliseconds until every card is on the table and the prompt is showing. */
const DEAL_MS = 720;

/** The mark at `elapsed` ms: cards drop in one by one, then the cursor blinks. */
function markFrame(elapsed) {
  const lift = CARDS.map((_, index) => {
    const t = (elapsed - index * 160) / 260;
    if (t <= 0) return null;
    if (t >= 1) return 0;
    return Math.round(8 * (1 - t) ** 3);
  });
  return markGrid({
    lift,
    prompt: elapsed >= 620,
    cursor: elapsed >= DEAL_MS && Math.floor((elapsed - DEAL_MS) / 400) % 2 === 0,
  });
}

/** One-line loader: the same three cards, shuffling. */
function spinnerFrame(tick) {
  const keys = ['live', 'exp', 'pend'];
  return keys.map((key, index) => (index === tick % 3 ? `{${COLORS[key]}-fg}\u25b0{/}` : '{#585858-fg}\u25b1{/}')).join('');
}

module.exports = { COLORS, MARK, CARDS, CHEVRON, CURSOR, DEAL_MS, markGrid, wordmarkGrid, gridToTags, markFrame, spinnerFrame };
