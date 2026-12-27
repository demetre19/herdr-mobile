import { describe, expect, it } from 'vitest';
import { CLEARED_ROW, collapseHoles, mergeScrollback, type Scrollback } from '$lib/scrollback';
import type { RenderedTerminalRow } from '$lib/terminal';

const row = (text: string): RenderedTerminalRow => ({
  html: `<span class="ansi-line">${text}</span>`,
  text, columns: text.length, fixedGrid: false, wideGrid: false, separator: false,
});
const lines = (from: number, to: number, word = 'message') =>
  Array.from({ length: to - from }, (_, index) => row(`${word} line ${from + index}`));
const texts = (state: Scrollback) => state.rows.map((entry) => entry.text);
const start = (rows: RenderedTerminalRow[]): Scrollback => ({ rows, archived: 0 });
const compacted = [row(''), row('Server compacted 202K to 76K'), row(''), row('prompt box')];

describe('mergeScrollback', () => {
  it('keeps rows the relay cropped while output streams', () => {
    const state = mergeScrollback(start(lines(0, 100)), lines(40, 130));
    expect(texts(state)).toEqual(texts(start(lines(0, 130))));
    expect(state.archived).toBe(0);
  });

  it('keeps the conversation when compaction clears the terminal', () => {
    const state = mergeScrollback(start(lines(0, 300)), compacted);
    expect(texts(state).slice(0, 300)).toEqual(texts(start(lines(0, 300))));
    expect(state.rows[300]).toBe(CLEARED_ROW);
    expect(state.rows.slice(301)).toEqual(compacted);
  });

  it('streams new output under the kept conversation without repeating it', () => {
    let state = mergeScrollback(start(lines(0, 300)), compacted);
    for (let count = 1; count <= 200; count += 1) {
      state = mergeScrollback(state, [...compacted.slice(0, 2), ...lines(0, count, 'reply'), row(`status ${count}`)]);
    }
    expect(state.rows).toHaveLength(301 + 2 + 200 + 1);
    expect(state.rows.filter((entry) => entry === CLEARED_ROW)).toHaveLength(1);
    expect(texts(state).filter((text) => text.startsWith('status'))).toEqual(['status 200']);
  });

  it('drops the marker when the clear was only half of a repaint', () => {
    const history = lines(0, 300);
    for (const partial of [5, 60, 120]) {
      const wiped = mergeScrollback(start(history), history.slice(0, partial));
      const repainted = mergeScrollback(wiped, history);
      expect(texts(repainted)).toEqual(texts(start(history)));
      expect(repainted.archived).toBe(0);
    }
  });

  it('does not duplicate a repaint that changed scattered rows', () => {
    const edited = lines(0, 300).map((entry, index) => (index % 9 ? entry : row(`edited row ${index}`)));
    expect(texts(mergeScrollback(start(lines(0, 300)), edited))).toEqual(edited.map((entry) => entry.text));
  });

  it('merges recent turns that compaction paints again', () => {
    const state = mergeScrollback(start(lines(0, 300)), [row('Server compacted 202K'), ...lines(240, 300)]);
    expect(texts(state).filter((text) => text === 'message line 270')).toHaveLength(1);
    expect(texts(state)).toContain('message line 10');
  });

  it('keeps cleared history across a width change and a second clear', () => {
    let state = mergeScrollback(start(lines(0, 100)), compacted);
    state = mergeScrollback(state, lines(0, 80, 'rewrapped'), true);
    expect(texts(state)).toContain('message line 50');
    state = mergeScrollback(state, compacted);
    expect(texts(state)).toContain('message line 50');
    expect(texts(state)).toContain('rewrapped line 50');
  });

  it('treats a short screen redrawing itself as a redraw', () => {
    const state = mergeScrollback(start(lines(0, 20)), lines(0, 6, 'menu'));
    expect(texts(state)).toEqual(texts(start(lines(0, 6, 'menu'))));
  });
});

describe('collapseHoles', () => {
  const blanks = (count: number) => Array.from({ length: count }, () => row(''));
  it('closes a screenful of nothing but keeps ordinary spacing', () => {
    const rows = [row('Server compacted'), ...blanks(28), row('status'), ...blanks(2), row('prompt')];
    expect(collapseHoles(rows).map((entry) => entry.text)).toEqual(['Server compacted', '', '', 'status', '', '', 'prompt']);
  });
  it('leaves painted and separator rows alone', () => {
    const band = { ...row(''), html: '<span class="ansi-line" style="background:#111"></span>' };
    const rows = Array.from({ length: 8 }, () => band);
    expect(collapseHoles(rows)).toBe(rows);
  });
});
