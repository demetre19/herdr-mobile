import type { RenderedTerminalRow } from './terminal';

/** Rows of proof an exact overlap needs before two frames count as continuous. */
const EXACT_ROWS = 12;
/** A frame must lose at least this many rows to count as a cleared screen. */
const CLEARED_ROWS = 40;
/** Shorter texts ("}", "---") repeat too often to locate a row. */
const DISTINCT_TEXT = 8;

export interface Scrollback {
  rows: RenderedTerminalRow[];
  /**
   * Leading rows kept from before the program cleared its terminal. The live
   * frame continues after them and never rewrites them, unless it turns out to
   * be a repaint of that same text.
   */
  archived: number;
}

export const CLEARED_ROW: RenderedTerminalRow = {
  html: '<span class="ansi-line terminal-cleared">Screen cleared — earlier output kept above</span>',
  text: '',
  columns: 0,
  fixedGrid: false,
  wideGrid: false,
  separator: true,
};

/**
 * Row of `rows` (at or after `from`) where `next` continues it verbatim, or -1.
 * Anchors on the first non-empty row: separators and blanks have no text, so
 * they would match anywhere in the history.
 */
function exactOverlap(rows: RenderedTerminalRow[], from: number, next: RenderedTerminalRow[]): number {
  let head = 0;
  while (head < next.length && !next[head].text) head += 1;
  if (head === next.length) return -1;
  let start = -1;
  let score = 0;
  for (let anchor = from + head; anchor < rows.length; anchor += 1) {
    if (rows[anchor].text !== next[head].text) continue;
    let match = 0;
    const probe = Math.min(rows.length - anchor + head, next.length, 256);
    while (match < probe && rows[anchor - head + match].text === next[match].text) match += 1;
    if (match > score) {
      score = match;
      start = anchor - head;
    }
  }
  return score >= Math.min(next.length, EXACT_ROWS) ? start : -1;
}

/**
 * The same question for a repaint whose rows were edited here and there: every
 * distinctive row votes for the offset it implies, and the offset wins only
 * when half of them agree. -1 when `next` is different text.
 */
function votedOverlap(rows: RenderedTerminalRow[], from: number, to: number, next: RenderedTerminalRow[]): number {
  const positions = new Map<string, number>();
  for (let index = from; index < to; index += 1) {
    const { text } = rows[index];
    if (text.trim().length < DISTINCT_TEXT) continue;
    positions.set(text, positions.has(text) ? -1 : index);
  }
  const votes = new Map<number, number>();
  let candidates = 0;
  let best = -1;
  let bestVotes = 0;
  for (let index = 0; index < next.length; index += 1) {
    const { text } = next[index];
    if (text.trim().length < DISTINCT_TEXT) continue;
    candidates += 1;
    const position = positions.get(text);
    if (position === undefined || position < 0) continue;
    const offset = Math.max(from, position - index);
    const count = (votes.get(offset) || 0) + 1;
    votes.set(offset, count);
    if (count > bestVotes) {
      bestVotes = count;
      best = offset;
    }
  }
  return bestVotes >= EXACT_ROWS && bestVotes * 2 >= candidates ? best : -1;
}

/**
 * Fold the relay's latest frame into the rows already on the phone. A frame
 * normally continues them; one that suddenly holds almost nothing means the
 * program wiped its terminal (an agent compacting its context does), and since
 * no other copy of that text exists the old rows stay above the new ones.
 *
 * `reflowed` marks a frame laid out at a different width: its rows cannot be
 * compared with the old ones, so it replaces the live part outright.
 */
export function mergeScrollback(
  previous: Scrollback,
  next: RenderedTerminalRow[],
  reflowed = false,
): Scrollback {
  const { rows, archived } = previous;
  const keep = (count: number, kept = archived): Scrollback => ({
    rows: count ? rows.slice(0, count).concat(next) : next,
    archived: kept,
  });
  if (reflowed) return keep(archived);

  const live = rows.length - archived;
  const exact = exactOverlap(rows, archived, next);
  // The wipe and the repaint that follows can arrive as separate frames. Once
  // the archived text is being painted again there is nothing to preserve.
  if (archived && (exact < 0 || next.length >= live * 2)) {
    const repainted = votedOverlap(rows, 0, archived, next);
    if (repainted >= 0 && archived - repainted <= next.length * 2) return keep(repainted, 0);
  }

  const start = exact >= 0 ? exact : votedOverlap(rows, archived, rows.length, next);
  const replaced = rows.length - (start < 0 ? archived : start);
  if (replaced >= CLEARED_ROWS && next.length * 2 < replaced) {
    return { rows: rows.concat(CLEARED_ROW, next), archived: rows.length + 1 };
  }
  return keep(start < 0 ? archived : start);
}

/** Blank rows in a row that count as a hole rather than spacing. */
const HOLE_ROWS = 6;
const HOLE_KEPT = 2;

/**
 * A program that wiped its screen leaves most of the desktop-sized grid empty
 * between its last output and its status bar: a full phone screen of nothing.
 */
export function collapseHoles(rows: RenderedTerminalRow[]): RenderedTerminalRow[] {
  const blank = (row: RenderedTerminalRow): boolean =>
    !row.separator && !row.text.trim() && !row.html.includes('style=');
  const out: RenderedTerminalRow[] = [];
  for (let index = 0; index < rows.length;) {
    let end = index;
    while (end < rows.length && blank(rows[end])) end += 1;
    const run = end - index;
    out.push(...rows.slice(index, index + (run >= HOLE_ROWS ? HOLE_KEPT : Math.max(run, 1))));
    index += Math.max(run, 1);
  }
  return out.length === rows.length ? rows : out;
}
