import type { TerminalScheme } from './config';

// Everything that depends on whether the phone's terminal pane is dark or
// light. The desktop pane may run the opposite scheme, so each entry also says
// which of its colors would vanish against this pane and need normalizing.
interface TerminalSchemeSpec {
  colors: Record<number, string>;
  headingAccent: string;
  // Replaces a row background painted for the opposite scheme.
  rowFallback: string;
  opposingBackground(color: string): boolean;
  // Neutral text that disappears entirely takes the pane's text color.
  vanishingText(channels: number[], spread: number): boolean;
  // Tinted text that merely fades is mixed toward the pane's text color.
  faintText(luminance: number): boolean;
}

const TERMINAL_SCHEMES: Record<TerminalScheme, TerminalSchemeSpec> = {
  dark: {
    colors: {
      30: '#555', 31: '#ff5f5f', 32: '#5fd75f', 33: '#ffd75f',
      34: '#5fafff', 35: '#d75fff', 36: '#1abc9c', 37: '#e5e5e5',
      90: '#777', 91: '#ff8080', 92: '#80ff80', 93: '#ffff80',
      94: '#80bfff', 95: '#ff80ff', 96: '#80ffff', 97: '#fff',
    },
    headingAccent: '#3daee9',
    rowFallback: 'rgb(61,64,64)',
    opposingBackground: isNearWhiteAnsiColor,
    vanishingText: (channels, spread) => Math.max(...channels) <= 96 && spread <= 30,
    faintText: (luminance) => luminance < 0.14,
  },
  // Catppuccin Latte's terminal palette, so a desktop on the matching light
  // scheme reads the same on the phone.
  light: {
    colors: {
      30: '#5c5f77', 31: '#d20f39', 32: '#40a02b', 33: '#df8e1d',
      34: '#1e66f5', 35: '#ea76cb', 36: '#179299', 37: '#acb0be',
      90: '#6c6f85', 91: '#de293e', 92: '#49af3d', 93: '#eea02d',
      94: '#456eff', 95: '#fe85d8', 96: '#2d9fa8', 97: '#bcc0cc',
    },
    headingAccent: '#1e66f5',
    rowFallback: 'rgb(204,208,218)',
    opposingBackground: isNearBlackAnsiColor,
    vanishingText: (channels, spread) => Math.min(...channels) >= 160 && spread <= 30,
    faintText: (luminance) => luminance > 0.6,
  },
};

// The renderer is pure over its text input; the active scheme is process-wide
// state set from the theme preference. Terminal views repaint their cached
// frame when it changes.
let scheme = TERMINAL_SCHEMES.dark;

export function setTerminalScheme(next: TerminalScheme): void {
  scheme = TERMINAL_SCHEMES[next];
  for (const cache of [wrapCache, backgroundCache, rowCache]) cache.clear();
}

const LINE_CACHE_GENERATION = 4096;

/**
 * A streaming frame repeats nearly every line of the one before it, so the
 * per-line work is memoized. Two generations bound the memory without
 * per-hit bookkeeping: a full young map becomes the old one, and lines still
 * on screen are promoted back on their next hit. Cached values are shared
 * between frames and must never be mutated.
 */
class LineCache<T> {
  #young = new Map<string, T>();
  #old = new Map<string, T>();

  get(key: string, make: () => T): T {
    let value = this.#young.get(key);
    if (value !== undefined) return value;
    value = this.#old.get(key) ?? make();
    if (this.#young.size >= LINE_CACHE_GENERATION) {
      this.#old = this.#young;
      this.#young = new Map();
    }
    this.#young.set(key, value);
    return value;
  }

  clear(): void {
    this.#young.clear();
    this.#old.clear();
  }
}

const wrapCache = new LineCache<readonly string[]>();
const backgroundCache = new LineCache<string>();
const rowCache = new LineCache<RenderedTerminalRow>();

export const TERMINAL_SEPARATOR_TOKEN = '\uE000HERDR_SEPARATOR\uE000';
export const TERMINAL_REPEATED_RUN_LIMIT = 24;
const TERMINAL_REPEATED_RUN_TRIGGER = 32;
const TERMINAL_GRAPHEME_SEGMENTER = typeof Intl !== 'undefined' && 'Segmenter' in Intl
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null;
const TERMINAL_EMOJI_PRESENTATION = /\p{Emoji_Presentation}/u;
const TERMINAL_HORIZONTAL_CELLS: Record<string, true> = { '─': true, '━': true, '═': true };

type TerminalBoxStroke = '' | 'light' | 'heavy' | 'double';
type TerminalBoxArc = 'down-right' | 'down-left' | 'up-right' | 'up-left';
type TerminalBoxCell = readonly [
  up: TerminalBoxStroke,
  right: TerminalBoxStroke,
  down: TerminalBoxStroke,
  left: TerminalBoxStroke,
  arc?: TerminalBoxArc,
];

const TERMINAL_BOX_CELLS: Record<string, TerminalBoxCell> = {
  '│': ['light', '', 'light', ''],
  '┃': ['heavy', '', 'heavy', ''],
  '┌': ['', 'light', 'light', ''],
  '┐': ['', '', 'light', 'light'],
  '└': ['light', 'light', '', ''],
  '┘': ['light', '', '', 'light'],
  '├': ['light', 'light', 'light', ''],
  '┤': ['light', '', 'light', 'light'],
  '┬': ['', 'light', 'light', 'light'],
  '┴': ['light', 'light', '', 'light'],
  '┼': ['light', 'light', 'light', 'light'],
  '┏': ['', 'heavy', 'heavy', ''],
  '┓': ['', '', 'heavy', 'heavy'],
  '┗': ['heavy', 'heavy', '', ''],
  '┛': ['heavy', '', '', 'heavy'],
  '┣': ['heavy', 'heavy', 'heavy', ''],
  '┫': ['heavy', '', 'heavy', 'heavy'],
  '┳': ['', 'heavy', 'heavy', 'heavy'],
  '┻': ['heavy', 'heavy', '', 'heavy'],
  '╋': ['heavy', 'heavy', 'heavy', 'heavy'],
  '╒': ['', 'double', 'light', ''],
  '╓': ['', 'light', 'double', ''],
  '╔': ['', 'double', 'double', ''],
  '╕': ['', '', 'light', 'double'],
  '╖': ['', '', 'double', 'light'],
  '╗': ['', '', 'double', 'double'],
  '╘': ['light', 'double', '', ''],
  '╙': ['double', 'light', '', ''],
  '╚': ['double', 'double', '', ''],
  '╛': ['light', '', '', 'double'],
  '╜': ['double', '', '', 'light'],
  '╝': ['double', '', '', 'double'],
  '╞': ['light', 'double', 'light', ''],
  '╟': ['double', 'light', 'double', ''],
  '╠': ['double', 'double', 'double', ''],
  '╡': ['light', '', 'light', 'double'],
  '╢': ['double', '', 'double', 'light'],
  '╣': ['double', '', 'double', 'double'],
  '╤': ['', 'double', 'light', 'double'],
  '╥': ['', 'light', 'double', 'light'],
  '╦': ['', 'double', 'double', 'double'],
  '╧': ['light', 'double', '', 'double'],
  '╨': ['double', 'light', '', 'light'],
  '╩': ['double', 'double', '', 'double'],
  '╪': ['light', 'double', 'light', 'double'],
  '╫': ['double', 'light', 'double', 'light'],
  '╬': ['double', 'double', 'double', 'double'],
  '╭': ['', 'light', 'light', '', 'down-right'],
  '╮': ['', '', 'light', 'light', 'down-left'],
  '╯': ['light', '', '', 'light', 'up-left'],
  '╰': ['light', 'light', '', '', 'up-right'],
  '╴': ['', '', '', 'light'],
  '╵': ['light', '', '', ''],
  '╶': ['', 'light', '', ''],
  '╷': ['', '', 'light', ''],
  '╸': ['', '', '', 'heavy'],
  '╹': ['heavy', '', '', ''],
  '╺': ['', 'heavy', '', ''],
  '╻': ['', '', 'heavy', ''],
  '╼': ['', 'heavy', '', 'light'],
  '╽': ['light', '', 'heavy', ''],
  '╾': ['', 'light', '', 'heavy'],
  '╿': ['heavy', '', 'light', ''],
  '║': ['double', '', 'double', ''],
};

interface TerminalBoxRendering {
  className: string;
  style: string;
}

function terminalBoxArmLayers(
  direction: 'up' | 'right' | 'down' | 'left' | 'vertical' | 'horizontal',
  stroke: TerminalBoxStroke,
): string[] {
  if (!stroke) return [];
  const vertical = direction === 'up' || direction === 'down' || direction === 'vertical';
  const wholeAxis = direction === 'vertical' || direction === 'horizontal';
  const edge = wholeAxis ? '50%' : direction === 'up' ? 'top' : direction === 'down' ? 'bottom' : direction;
  const length = wholeAxis ? '100%' : '50%';
  const extent = vertical ? `.75px ${length}` : `${length} 1px`;
  const layer = (position: string, size = extent) =>
    `linear-gradient(currentColor,currentColor) ${position}/${size} no-repeat`;
  if (stroke === 'double') {
    if (vertical) {
      return [
        layer(`calc(50% - .15em) ${edge}`),
        layer(`calc(50% + .15em) ${edge}`),
      ];
    }
    return [
      layer(`${edge} calc(50% - .15em)`),
      layer(`${edge} calc(50% + .15em)`),
    ];
  }
  const position = vertical ? `50% ${edge}` : `${edge} 50%`;
  const size = stroke === 'heavy'
    ? (vertical ? `2px ${length}` : `${length} 2px`)
    : extent;
  return [layer(position, size)];
}

const TERMINAL_BOX_RENDERINGS: Record<string, TerminalBoxRendering> = {};
for (const [character, [up, right, down, left, arc]] of Object.entries(TERMINAL_BOX_CELLS)) {
  if (arc) {
    TERMINAL_BOX_RENDERINGS[character] = {
      className: `terminal-cell-box terminal-cell-arc terminal-cell-arc-${arc}`,
      style: '',
    };
    continue;
  }
  const verticalLayers = up && up === down
    ? terminalBoxArmLayers('vertical', up)
    : [...terminalBoxArmLayers('up', up), ...terminalBoxArmLayers('down', down)];
  const horizontalLayers = right && right === left
    ? terminalBoxArmLayers('horizontal', right)
    : [...terminalBoxArmLayers('right', right), ...terminalBoxArmLayers('left', left)];
  const layers = [...verticalLayers, ...horizontalLayers];
  TERMINAL_BOX_RENDERINGS[character] = {
    className: 'terminal-cell-box',
    style: `background:${layers.join(',')}`,
  };
}

function isWideTerminalCodePoint(codePoint: number): boolean {
  return codePoint >= 0x1100 && (
    codePoint <= 0x115f
    || codePoint === 0x2329
    || codePoint === 0x232a
    || (codePoint >= 0x2e80 && codePoint <= 0xa4cf && codePoint !== 0x303f)
    || (codePoint >= 0xac00 && codePoint <= 0xd7a3)
    || (codePoint >= 0xf900 && codePoint <= 0xfaff)
    || (codePoint >= 0xfe10 && codePoint <= 0xfe19)
    || (codePoint >= 0xfe30 && codePoint <= 0xfe6f)
    || (codePoint >= 0xff00 && codePoint <= 0xff60)
    || (codePoint >= 0xffe0 && codePoint <= 0xffe6)
    || (codePoint >= 0x20000 && codePoint <= 0x3fffd)
  );
}

/**
 * Older WebViews ship no Intl.Segmenter. Constructing one at module scope
 * there throws during evaluation and the whole app renders nothing, so the
 * cluster walk degrades to code points: a combining mark then measures on its
 * own (width 0) instead of joining its base. Precision loss, not a blank app.
 */
function* terminalGraphemes(text: string): Generator<string> {
  if (TERMINAL_GRAPHEME_SEGMENTER) {
    for (const { segment } of TERMINAL_GRAPHEME_SEGMENTER.segment(text)) yield segment;
    return;
  }
  yield* text;
}

function terminalGraphemeWidth(grapheme: string): number {
  if (!grapheme || /^\p{Mark}+$/u.test(grapheme)) return 0;
  if (grapheme.includes('\uFE0F') || TERMINAL_EMOJI_PRESENTATION.test(grapheme)) return 2;
  const codePoint = grapheme.codePointAt(0) || 0;
  return isWideTerminalCodePoint(codePoint) ? 2 : 1;
}

function terminalCellsHtml(text: string, startingColumn: number): { html: string; column: number } {
  let column = startingColumn;
  let html = '';
  let plain = '';
  let plainCells = 0;
  let horizontal = '';
  let horizontalCells = 0;
  // Run widths multiply the probed cell advance, not ch: Safari can resolve
  // 1ch against different font metrics than the rendered glyph advance, which
  // clipped grid runs and cut rules short (issue #11). The 1ch fallback only
  // covers the frame before the probe has measured.
  const flushPlain = () => {
    if (!plain) return;
    html += `<span class="terminal-cell-run" style="width:calc(${plainCells} * var(--terminal-cell-width, 1ch))">${linkifyTerminalText(plain)}</span>`;
    plain = '';
    plainCells = 0;
  };
  const flushHorizontal = () => {
    if (!horizontal) return;
    const kind = horizontal[0] === '━' ? 'heavy' : horizontal[0] === '═' ? 'double' : 'single';
    html += `<span class="terminal-cell-horizontal terminal-cell-horizontal-${kind}" style="width:calc(${horizontalCells} * var(--terminal-cell-width, 1ch))">${escapeHtml(horizontal)}</span>`;
    horizontal = '';
    horizontalCells = 0;
  };
  for (const segment of terminalGraphemes(text)) {
    if (segment === '\t') {
      flushHorizontal();
      const spaces = 8 - (column % 8);
      plain += ' '.repeat(spaces);
      plainCells += spaces;
      column += spaces;
      continue;
    }
    const width = terminalGraphemeWidth(segment);
    const box = TERMINAL_BOX_RENDERINGS[segment];
    if (box) {
      flushHorizontal();
      flushPlain();
      const style = box.style ? ` style="${box.style}"` : '';
      html += `<span class="terminal-cell ${box.className}"${style}>${escapeHtml(segment)}</span>`;
      column += width;
      continue;
    }
    if (TERMINAL_HORIZONTAL_CELLS[segment]) {
      flushPlain();
      if (horizontal && horizontal[0] !== segment) flushHorizontal();
      horizontal += segment;
      horizontalCells += width;
      column += width;
      continue;
    }
    flushHorizontal();
    if (/^[\x20-\x7e]$/u.test(segment)) {
      plain += segment;
      plainCells += width;
    } else {
      flushPlain();
      const className = width === 2 ? ' terminal-cell-wide' : '';
      html += `<span class="terminal-cell${className}">${escapeHtml(segment)}</span>`;
    }
    column += width;
  }
  flushHorizontal();
  flushPlain();
  return { html, column };
}


export function escapeHtml(text: unknown): string {
  return String(text ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character] || character);
}

const TERMINAL_URL_PATTERN = /https?:\/\/[^\s<>"']+/giu;

function splitTerminalUrl(value: string): [string, string] {
  let candidate = value;
  let suffix = '';
  while (candidate && /[.,;:!?\])]/u.test(candidate.at(-1) || '')) {
    const character = candidate.at(-1) || '';
    if (character === ')' && (candidate.match(/\(/g)?.length || 0) >= (candidate.match(/\)/g)?.length || 0)) break;
    if (character === ']' && (candidate.match(/\[/g)?.length || 0) >= (candidate.match(/\]/g)?.length || 0)) break;
    suffix = character + suffix;
    candidate = candidate.slice(0, -1);
  }
  return [candidate, suffix];
}

function safeTerminalUrl(value: string): string {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : '';
  } catch {
    return '';
  }
}

export function linkifyTerminalText(value: string): string {
  let html = '';
  let cursor = 0;
  for (const match of value.matchAll(TERMINAL_URL_PATTERN)) {
    const index = match.index || 0;
    html += escapeHtml(value.slice(cursor, index));
    const [candidate, suffix] = splitTerminalUrl(match[0]);
    const href = safeTerminalUrl(candidate);
    html += href
      ? `<a class="terminal-link" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">${escapeHtml(candidate)}</a>${escapeHtml(suffix)}`
      : escapeHtml(match[0]);
    cursor = index + match[0].length;
  }
  html += escapeHtml(value.slice(cursor));
  return html;
}

export function stripAnsi(text: unknown): string {
  return String(text ?? '').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

const COMPLETION_DURATION_PATTERN = String.raw`(?:\d+h(?:\s+\d+m)?(?:\s+\d+(?:\.\d+)?s)?|\d+m(?:\s+\d+(?:\.\d+)?s)?|\d+(?:\.\d+)?s)`;
const OPEN_CODE_COMPLETED_PATTERN = new RegExp(
  String.raw`^\s*▣\s+\S+(?:\s+·.*)?\s+${COMPLETION_DURATION_PATTERN}\b`,
  'u',
);
const OPEN_CODE_ACTIVITY_PATTERN = /^\s*(?:┃(?:\s|$)|\+\s|→\s)/u;

export function latestCompletedResponse(content: unknown): string {
  const lines = String(content ?? '')
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => stripAnsi(trimTerminalChrome(line, true)).replace(/[ \t]+$/u, ''));
  return latestOpenCodeResponse(lines);
}

function latestOpenCodeResponse(lines: string[]): string {
  let end = -1;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (OPEN_CODE_COMPLETED_PATTERN.test(lines[index])) {
      end = index;
      break;
    }
  }
  if (end < 0) return '';

  let start = -1;
  for (let index = end - 1; index >= 0; index -= 1) {
    if (OPEN_CODE_ACTIVITY_PATTERN.test(lines[index])) {
      start = index + 1;
      break;
    }
  }
  if (start < 0) return '';
  const completionIndent = lines[end].match(/^ */u)?.[0].length || 0;
  const completionPrefix = ' '.repeat(completionIndent);
  const response = lines
    .slice(start, end)
    .map((line) => completionPrefix && line.startsWith(completionPrefix) ? line.slice(completionIndent) : line);
  while (response.length && !response.at(-1)?.trim()) response.pop();
  return response.join('\n').trim();
}

export function trimAnsiLineEnd(line: unknown): string {
  const value = String(line ?? '');
  const match = value.match(/((?:\x1b\[[0-9;?]*[ -/]*[@-~])*)\r?$/);
  const end = match ? match.index : value.length;
  const suffix = match?.[1] || '';
  return value.slice(0, end).replace(/[ \t]+$/, '') + suffix;
}

export function reflowTerminalLines(content: unknown): string {
  const output: string[] = [];
  const structural = /^(?:[-*+] |\d+[.)] |[•›⚠✔✖└├┌│─━═]|```)/;
  for (const line of String(content ?? '').split('\n')) {
    const clean = stripAnsi(line);
    const trimmed = clean.trim();
    const indent = (clean.match(/^ */) || [''])[0].length;
    const previous = output.length ? stripAnsi(output[output.length - 1]) : '';
    const previousTrimmed = previous.trim();
    const previousIndent = (previous.match(/^ */) || [''])[0].length;
    const continuation = Boolean(
      trimmed
      && previousTrimmed
      && indent === 2
      && previousIndent <= 2
      && !structural.test(trimmed)
      && !isSeparatorOnlyLine(line),
    );
    if (!continuation) {
      output.push(line);
      continue;
    }
    const next = line.replace(/^((?:\x1b\[[0-9;?]*[ -/]*[@-~])*) {2}/, '$1');
    output[output.length - 1] = `${trimAnsiLineEnd(output[output.length - 1])} ${next}`;
  }
  return output.join('\n');
}


export function terminalDisplayContent(content: unknown): string {
  const normalized = String(content ?? '')
    .split('\n')
    .map((line) => trimTerminalChrome(line, false))
    .join('\n');
  return reflowTerminalLines(normalized);
}

function preservedTerminalDisplayContent(content: unknown): string {
  return String(content ?? '').split('\n')
    .map((line) => line.endsWith('\r') ? line.slice(0, -1) : line)
    .join('\n');
}

export function isSeparatorOnlyLine(line: string): boolean {
  const characters = [...stripAnsi(line).replace(/\s+/g, '')];
  const isRepeatedSymbol = (run: string[]) => Boolean(
    run.length >= 8
    && !/[\p{L}\p{N}]/u.test(run[0])
    && run.every((character) => character === run[0]),
  );
  if (isRepeatedSymbol(characters)) return true;
  return characters.length >= 10
    && !/[\p{L}\p{N}]/u.test(characters[0])
    && !/[\p{L}\p{N}]/u.test(characters.at(-1) || '')
    && isRepeatedSymbol(characters.slice(1, -1));
}

function rawIndexAtVisibleOffset(line: string, target: number): number {
  let rawIndex = 0;
  let visibleIndex = 0;
  while (rawIndex < line.length && visibleIndex < target) {
    const ansi = line.slice(rawIndex).match(/^\x1b\[[0-9;?]*[ -/]*[@-~]/);
    if (ansi) {
      rawIndex += ansi[0].length;
      continue;
    }
    const width = (line.codePointAt(rawIndex) || 0) > 0xFFFF ? 2 : 1;
    rawIndex += width;
    visibleIndex += width;
  }
  return rawIndex;
}

export function trimTrailingDecoration(line: string): string {
  const clean = stripAnsi(line);
  const decoration = clean.match(/[ \t]+([^\p{L}\p{N}\s])\1{7,}(?:[^\p{L}\p{N}\s])?[ \t]*\r?$/u);
  if (decoration?.index === undefined) return line;
  return trimAnsiLineEnd(line.slice(0, rawIndexAtVisibleOffset(line, decoration.index)));
}


export function compactRepeatedCharacterRuns(line: string): string {
  const repeated = new RegExp(`([^\\p{L}\\p{N}\\s])\\1{${TERMINAL_REPEATED_RUN_TRIGGER},}`, 'gu');
  return line.replace(repeated, (_run, character: string) => character.repeat(TERMINAL_REPEATED_RUN_LIMIT));
}

export function trimTerminalChrome(line: string, trimFrameEdges = true): string {
  let trimmed = trimTrailingDecoration(line);
  if (!trimFrameEdges) return trimAnsiLineEnd(trimmed);
  const vertical = '[│┃┆┇┊┋╎╏║]';
  const leading = stripAnsi(trimmed).match(new RegExp(`^[ \\t]*${vertical}[ \\t]{0,2}`, 'u'));
  if (leading) trimmed = trimmed.slice(rawIndexAtVisibleOffset(trimmed, leading[0].length));
  const clean = stripAnsi(trimmed);
  const trailing = clean.match(new RegExp(`[ \\t]*${vertical}[ \\t]*\\r?$`, 'u'));
  if (trailing?.index !== undefined) {
    trimmed = trimmed.slice(0, rawIndexAtVisibleOffset(trimmed, trailing.index));
  }
  return trimAnsiLineEnd(trimmed);
}

export function compactSeparatorLines(content: unknown, trimFrameEdges = false): string {
  const output: string[] = [];
  let pendingBlankLines = 0;
  let previousContentWasSeparator = false;
  const flushBlankLines = () => {
    for (let index = 0; index < Math.min(pendingBlankLines, 2); index += 1) output.push('');
    pendingBlankLines = 0;
  };
  for (const rawLine of String(content ?? '').split('\n')) {
    const line = trimTerminalChrome(rawLine, trimFrameEdges);
    if (!stripAnsi(line).trim()) {
      pendingBlankLines += 1;
      continue;
    }
    if (isSeparatorOnlyLine(line)) {
      if (previousContentWasSeparator) {
        pendingBlankLines = 0;
        continue;
      }
      flushBlankLines();
      output.push(TERMINAL_SEPARATOR_TOKEN);
      previousContentWasSeparator = true;
      continue;
    }
    flushBlankLines();
    output.push(compactRepeatedCharacterRuns(trimTrailingDecoration(line)));
    previousContentWasSeparator = false;
  }
  flushBlankLines();
  return output.join('\n');
}


function ansiColorChannels(color: string): number[] | null {
  const value = color.trim();
  const hex = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const digits = hex[1].length === 3 ? [...hex[1]].map((character) => character + character).join('') : hex[1];
    return [0, 2, 4].map((offset) => Number.parseInt(digits.slice(offset, offset + 2), 16));
  }
  const rgb = value.match(/^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i);
  return rgb ? rgb.slice(1).map(Number) : null;
}

export function isNearWhiteAnsiColor(color: string): boolean {
  const channels = ansiColorChannels(color);
  return Boolean(channels && Math.min(...channels) >= 220 && Math.max(...channels) - Math.min(...channels) <= 40);
}

function ansiRelativeLuminance(color: string): number | null {
  const channels = ansiColorChannels(color);
  if (!channels) return null;
  const linear = channels.map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function isNearBlackAnsiColor(color: string): boolean {
  const channels = ansiColorChannels(color);
  return Boolean(channels && Math.max(...channels) <= 48 && Math.max(...channels) - Math.min(...channels) <= 24);
}

function normalizedAnsiBackground(color: string, normalize: boolean): string {
  return normalize && scheme.opposingBackground(color) ? scheme.rowFallback : color;
}

function normalizedAnsiForeground(color: string, normalize: boolean): string {
  if (!normalize) return color;
  const channels = ansiColorChannels(color);
  const luminance = ansiRelativeLuminance(color);
  if (!channels || luminance === null) return color;
  const spread = Math.max(...channels) - Math.min(...channels);
  if (scheme.vanishingText(channels, spread)) return 'var(--terminal-text)';
  if (scheme.faintText(luminance)) {
    return `color-mix(in srgb, ${color} 35%, var(--terminal-text))`;
  }
  return color;
}

export function ansi256Color(index: number): string {
  const value = Number(index);
  if (!Number.isInteger(value) || value < 0 || value > 255) return '';
  if (value < 8) return scheme.colors[30 + value];
  if (value < 16) return scheme.colors[90 + value - 8];
  if (value < 232) {
    const offset = value - 16;
    const levels = [0, 95, 135, 175, 215, 255];
    return `rgb(${levels[Math.floor(offset / 36)]},${levels[Math.floor((offset % 36) / 6)]},${levels[offset % 6]})`;
  }
  const gray = 8 + (value - 232) * 10;
  return `rgb(${gray},${gray},${gray})`;
}

function ansiExtendedColor(codes: number[], position: number): { color: string; consumed: number } {
  if (codes[position + 1] === 2 && codes.length > position + 4) {
    return {
      color: `rgb(${codes[position + 2]},${codes[position + 3]},${codes[position + 4]})`,
      consumed: 4,
    };
  }
  if (codes[position + 1] === 5 && codes.length > position + 2) {
    return { color: ansi256Color(codes[position + 2]), consumed: 2 };
  }
  return { color: '', consumed: 0 };
}

function ansiStyleName(name: string): string {
  return ({
    fontWeight: 'font-weight',
    fontStyle: 'font-style',
    textDecoration: 'text-decoration',
    backgroundColor: 'background-color',
  } as Record<string, string>)[name] || name;
}

export function ansiToHtml(
  text: string,
  normalizeNearWhiteBackground = false,
  normalizeNearBlackForeground = false,
  preserveTerminalCells = false,
): string {
  let html = '';
  let open = false;
  let styles: Record<string, string> = {};
  let column = 0;
  const parts = text.split(/\x1b\[([0-9;]*)m/g);
  for (let index = 0; index < parts.length; index += 1) {
    if (index % 2 === 0) {
      if (preserveTerminalCells) {
        const rendered = terminalCellsHtml(parts[index], column);
        html += rendered.html;
        column = rendered.column;
      } else {
        html += linkifyTerminalText(parts[index]);
      }
      continue;
    }
    if (open) {
      html += '</span>';
      open = false;
    }
    const codes = parts[index] ? parts[index].split(';').map(Number) : [0];
    if (codes.includes(0)) styles = {};
    for (let position = 0; position < codes.length; position += 1) {
      const code = codes[position];
      if (code === 1) styles.fontWeight = '700';
      else if (code === 2) styles.opacity = '0.7';
      else if (code === 3) styles.fontStyle = 'italic';
      else if (code === 4) styles.textDecoration = 'underline';
      else if (code === 22) {
        delete styles.fontWeight;
        delete styles.opacity;
      } else if (code === 23) delete styles.fontStyle;
      else if (code === 24) delete styles.textDecoration;
      else if (code === 39) delete styles.color;
      else if (code === 49) delete styles.backgroundColor;
      else if (code === 38 || code === 48) {
        const extended = ansiExtendedColor(codes, position);
        if (extended.color) {
          if (code === 38) styles.color = normalizedAnsiForeground(extended.color, normalizeNearBlackForeground);
          else styles.backgroundColor = normalizedAnsiBackground(extended.color, normalizeNearWhiteBackground);
        }
        position += extended.consumed;
      } else if (scheme.colors[code]) {
        styles.color = normalizedAnsiForeground(scheme.colors[code], normalizeNearBlackForeground);
      } else if (scheme.colors[code - 10]) {
        styles.backgroundColor = normalizedAnsiBackground(scheme.colors[code - 10], normalizeNearWhiteBackground);
      }
    }
    const effective = styles.fontStyle === 'italic' && styles.fontWeight === '700' && !styles.color
      ? { ...styles, color: scheme.headingAccent }
      : styles;
    const style = Object.entries(effective).map(([name, value]) => `${ansiStyleName(name)}:${value}`).join(';');
    if (style) {
      html += `<span style="${style}">`;
      open = true;
    }
  }
  if (open) html += '</span>';
  return html;
}


export function ansiLineBackground(line: string): string {
  let background = '';
  const parts = line.split(/\x1b\[([0-9;]*)m/g);
  for (let index = 0; index < parts.length; index += 1) {
    if (index % 2 === 0) {
      if (parts[index].replaceAll('\r', '').trim().length) return background;
      continue;
    }
    const codes = parts[index] ? parts[index].split(';').map(Number) : [0];
    if (codes.includes(0)) background = '';
    for (let position = 0; position < codes.length; position += 1) {
      const code = codes[position];
      if (code === 38) {
        position += ansiExtendedColor(codes, position).consumed;
      } else if (code === 49) background = '';
      else if (code === 48) {
        const extended = ansiExtendedColor(codes, position);
        if (extended.color) background = extended.color;
        position += extended.consumed;
      } else if (scheme.colors[code - 10]) background = scheme.colors[code - 10];
    }
  }
  return background;
}

export function ansiLineBackgroundIndent(line: string): number {
  let visiblePrefix = '';
  const parts = line.split(/\x1b\[([0-9;]*)m/g);
  for (let index = 0; index < parts.length; index += 1) {
    if (index % 2 === 0) {
      visiblePrefix += parts[index].replaceAll('\r', '');
      continue;
    }
    const codes = parts[index] ? parts[index].split(';').map(Number) : [0];
    for (let position = 0; position < codes.length; position += 1) {
      const code = codes[position];
      if (code === 38) {
        position += ansiExtendedColor(codes, position).consumed;
        continue;
      }
      if (code === 48 || scheme.colors[code - 10]) {
        return visiblePrefix.trim() ? 0 : visiblePrefix.replaceAll('\t', '    ').length;
      }
    }
  }
  return 0;
}

export function ansiLineBackgroundStyle(line: string, background: string): string {
  const indent = ansiLineBackgroundIndent(line);
  if (!indent) return `background-color:${background}`;
  const edge = `${indent}ch`;
  return `background-image:linear-gradient(to right,transparent 0 ${edge},${background} ${edge});padding-left:${edge};text-indent:-${edge}`;
}

export function ansiLineBackgrounds(lines: string[]): string[] {
  const backgrounds = lines.map((line) => backgroundCache.get(line, () => ansiLineBackground(line)));
  for (let start = 1; start < lines.length - 1; start += 1) {
    if (backgrounds[start] || stripAnsi(lines[start]).trim()) continue;
    let end = start;
    while (end + 1 < lines.length && !backgrounds[end + 1] && !stripAnsi(lines[end + 1]).trim()) end += 1;
    const previous = backgrounds[start - 1];
    const next = backgrounds[end + 1];
    if (previous && previous === next) backgrounds.fill(previous, start, end + 1);
    start = end;
  }
  return backgrounds;
}


// TERMINAL_BOX_RENDERINGS is keyed by the joining cells, which leaves out the
// bare strokes ─ ━ ═. A rule drawn from those alone — the composer divider most
// agents print — would otherwise never count as box art: it would miss both the
// fixed-grid path that keeps it on one row and the responsive path that folds an
// over-wide rule into a separator, and would wrap into a stub instead.
function hasTerminalBoxCell(line: string): boolean {
  for (const character of line) {
    if (TERMINAL_BOX_RENDERINGS[character] || TERMINAL_HORIZONTAL_CELLS[character]) return true;
  }
  return false;
}


export interface RenderedTerminalRow {
  html: string;
  text: string;
  columns: number;
  fixedGrid: boolean;
  wideGrid: boolean;
  separator: boolean;
}

export interface RenderedTerminalContent {
  display: string;
  html: string;
  rows: RenderedTerminalRow[];
}



function terminalTextColumns(text: string): number {
  let column = 0;
  for (const segment of terminalGraphemes(text)) {
    if (segment === '\t') {
      column += 8 - (column % 8);
      continue;
    }
    column += terminalGraphemeWidth(segment);
  }
  return column;
}

/**
 * A stale-width horizontal border — a table rule such as ┌──┬──┐ — cannot be
 * word-wrapped meaningfully, so it degrades to the same thin rule as a plain
 * separator. Pure vertical bars are cell walls, not borders: a row of empty
 * table cells stays content. At least half the glyphs must carry a horizontal
 * stroke so junction-only noise never qualifies.
 */
function isHorizontalBorderLine(line: string): boolean {
  const characters = [...stripAnsi(line).replace(/\s+/g, '')];
  if (characters.length < 8) return false;
  let strokes = 0;
  for (const character of characters) {
    if (TERMINAL_HORIZONTAL_CELLS[character]) {
      strokes += 1;
      continue;
    }
    const cell = TERMINAL_BOX_CELLS[character];
    if (!cell) return false;
    const [up, right, down, left] = cell;
    if (up && down && !left && !right) return false;
  }
  return strokes * 2 >= characters.length;
}


export function terminalHtmlRows(
  text: string,
  normalizeLightPalette = false,
  preserveLineEnds = false,
  maxFixedGridColumns = 0,
): RenderedTerminalRow[] {
  const lines = text.split('\n');
  const backgrounds = ansiLineBackgrounds(lines);
  const mode = `${Number(normalizeLightPalette)}${Number(preserveLineEnds)}|${maxFixedGridColumns}`;
  return lines.map((line, index) => rowCache.get(`${mode}|${backgrounds[index]}|${line}`, () => {
    if (line === TERMINAL_SEPARATOR_TOKEN) {
      return {
        html: '<span class="term-separator" aria-hidden="true"></span>',
        text: '',
        columns: 0,
        fixedGrid: false,
        wideGrid: false,
        separator: true,
      };
    }
    const renderedLine = preserveLineEnds
      ? (line.endsWith('\r') ? line.slice(0, -1) : line)
      : trimAnsiLineEnd(line);
    const sourceBackground = backgrounds[index];
    const normalizeRow = normalizeLightPalette && scheme.opposingBackground(sourceBackground);
    const normalizeDarkText = normalizeLightPalette && (!sourceBackground || normalizeRow);
    const background = normalizedAnsiBackground(sourceBackground, normalizeRow);
    const renderedText = stripAnsi(renderedLine);
    const columns = terminalTextColumns(renderedText);
    const boxCell = hasTerminalBoxCell(renderedLine);
    const fixedGrid = preserveLineEnds
      && boxCell
      && (maxFixedGridColumns < 1 || columns <= maxFixedGridColumns);
    const wideGrid = preserveLineEnds
      && boxCell
      && maxFixedGridColumns >= 1
      && columns > maxFixedGridColumns;
    const classes = [
      'ansi-line',
      background ? 'ansi-line-background' : '',
      fixedGrid ? 'terminal-grid-line' : '',
      wideGrid ? 'terminal-wide-grid' : '',
    ].filter(Boolean).join(' ');
    const style = background ? ` style="${ansiLineBackgroundStyle(renderedLine, background)}"` : '';
    // ansiToHtml escapes every text segment before it emits controlled span markup.
    return {
      html: `<span class="${classes}"${style}>${ansiToHtml(renderedLine, normalizeRow, normalizeDarkText, fixedGrid || wideGrid)}</span>`,
      text: renderedText,
      columns,
      fixedGrid,
      wideGrid,
      separator: false,
    };
  }));
}

export function terminalHtml(
  text: string,
  normalizeLightPalette = false,
  preserveLineEnds = false,
): string {
  return terminalHtmlRows(text, normalizeLightPalette, preserveLineEnds)
    .map((row) => row.html)
    .join('');
}

/** Remove the visible UTF-16 range [from, to) and keep every escape in it. */
function dropVisibleRange(line: string, from: number, to: number): string {
  const start = rawIndexAtVisibleOffset(line, from);
  const end = rawIndexAtVisibleOffset(line, to);
  const escapes = line.slice(start, end).match(/\x1b\[[0-9;?]*[ -/]*[@-~]/g)?.join('') || '';
  return line.slice(0, start) + escapes + line.slice(end);
}

const LAYOUT_GAP_MIN = 8;
const LAYOUT_GAP_KEPT = 2;

// A TUI right-aligns stats and box edges with a run of spaces as wide as the
// desktop pane. Wrapping that padding costs the phone several blank rows per
// line, so an overlong row gives up its widest interior gap first.
function shrinkLayoutGap(line: string, plain: string, overflow: number): string {
  let from = -1;
  let length = 0;
  for (const match of plain.matchAll(/(?<=\S) +(?=\S)/gu)) {
    if (match[0].length >= LAYOUT_GAP_MIN && match[0].length > length) {
      from = match.index;
      length = match[0].length;
    }
  }
  if (from < 0) return line;
  const removed = Math.min(overflow, length - LAYOUT_GAP_KEPT);
  return dropVisibleRange(line, from + length - removed, from + length);
}

const WAVE_ROW = /^[~\-\\_/]+$/u;
const WAVE_HULL = /[\\_/]+/u;

// OMP's working animation is a boat crossing a sea as wide as the desktop
// pane: a mast row above one row of waves. Word-wrapped, it fills several
// phone rows with water and cuts the mast loose from the hull. Crop both rows
// to the phone's width instead, mapping the boat's progress so it still sails
// from one edge of the screen to the other.
function cropWaveRows(lines: string[], maxColumns: number): string[] {
  if (maxColumns < 1) return lines;
  const out = lines.slice();
  for (let index = 0; index < lines.length; index += 1) {
    if (!lines[index].includes('~')) continue;
    const plain = stripAnsi(lines[index]).trimEnd();
    if (plain.length <= maxColumns || !WAVE_ROW.test(plain)) continue;
    const hull = plain.match(WAVE_HULL);
    const hullStart = hull?.index ?? 0;
    const travel = plain.length - (hull?.[0].length ?? 0);
    const phoneTravel = maxColumns - (hull?.[0].length ?? 0);
    const start = travel > 0 ? hullStart - Math.round((hullStart / travel) * phoneTravel) : 0;
    const crop = (line: string, width: number) =>
      dropVisibleRange(dropVisibleRange(line, start + maxColumns, width), 0, start);
    out[index] = crop(lines[index], plain.length);
    const above = index > 0 ? stripAnsi(lines[index - 1]).trimEnd() : '';
    const mast = above.search(/\S/u);
    if (hull && mast >= hullStart - 1 && above.length <= hullStart + hull[0].length + 1) {
      out[index - 1] = crop(lines[index - 1], above.length);
    }
  }
  return out;
}

// Wrap physical lines at word boundaries into fixed-height rows, never UTF-16
// offsets or browser multiline boxes. Carry only the renderer's active SGR
// attributes, not the growing history of escapes. A word longer than the pane
// still splits by grapheme — an indivisible grapheme or tab may exceed a tiny
// cap on its own row. Normal mode bounds decorated content too.
function wrapTerminalLine(line: string, maxColumns: number): string[] {
  if (maxColumns < 1) return [line];
  let plain = stripAnsi(line);
  const overflow = terminalTextColumns(plain) - maxColumns;
  if (overflow <= 0) return [line];
  if (hasTerminalBoxCell(line)
    && (isSeparatorOnlyLine(line) || isHorizontalBorderLine(line))) return [TERMINAL_SEPARATOR_TOKEN];
  const shrunk = shrinkLayoutGap(line, plain, overflow);
  if (shrunk !== line) {
    line = shrunk;
    plain = stripAnsi(line);
    if (terminalTextColumns(plain) <= maxColumns) return [line];
  }

  // Partition the raw line into one segment per visible grapheme so ANSI
  // inside a combining sequence stays with its cluster, and snapshot the
  // active SGR state before each grapheme for continuation prefixes.
  const ansi = /\x1b\[[0-9;?]*[ -/]*[@-~]/y;
  const graphemes = [...terminalGraphemes(plain)];
  const segRaw: string[] = new Array(graphemes.length);
  const segWidth: number[] = new Array(graphemes.length);
  const segPrefix: string[] = new Array(graphemes.length);
  const active = new Map<number, string>();
  let rawIndex = 0;
  const consumeEscapes = (): string => {
    let out = '';
    ansi.lastIndex = rawIndex;
    let match = ansi.exec(line);
    while (match) {
      const escape = match[0];
      out += escape;
      rawIndex += escape.length;
      if (/^\x1b\[[0-9;]*m$/.test(escape)) {
        const codes = escape.slice(2, -1).split(';').map(Number);
        for (let position = 0; position < codes.length; position += 1) {
          const code = codes[position];
          if (code === 0) active.clear();
          else if (code >= 1 && code <= 4) active.set(code, String(code));
          else if (code === 22) {
            active.delete(1);
            active.delete(2);
          } else if (code === 23) active.delete(3);
          else if (code === 24) active.delete(4);
          else if (code === 39) active.delete(30);
          else if (code === 49) active.delete(40);
          else if (code === 38 || code === 48) {
            const { consumed } = ansiExtendedColor(codes, position);
            if (consumed) active.set(code === 38 ? 30 : 40, codes.slice(position, position + consumed + 1).join(';'));
            position += consumed;
          } else if (scheme.colors[code]) active.set(30, String(code));
          else if (scheme.colors[code - 10]) active.set(40, String(code));
        }
      }
      ansi.lastIndex = rawIndex;
      match = ansi.exec(line);
    }
    return out;
  };
  for (let index = 0; index < graphemes.length; index += 1) {
    const prefix = consumeEscapes();
    segPrefix[index] = [...active.values()].map((codes) => `\x1b[${codes}m`).join('');
    let segment = prefix;
    let remaining = graphemes[index].length;
    while (remaining > 0) {
      segment += consumeEscapes();
      const length = (line.codePointAt(rawIndex) || 0) > 0xFFFF ? 2 : 1;
      segment += line.slice(rawIndex, rawIndex + length);
      rawIndex += length;
      remaining -= length;
    }
    segRaw[index] = segment;
    segWidth[index] = terminalGraphemeWidth(graphemes[index]);
  }
  const trailingEscapes = consumeEscapes();

  // Greedy word wrap: fill each row, then break after the last space or tab
  // instead of mid-word. Tabs keep row-local eight-column stops; a word
  // fragment moved to a fresh row holds no tabs, so its width stays exact.
  const rowText = (from: number, to: number) =>
    (segPrefix[from] ?? '') + segRaw.slice(from, to).join('');
  const out: string[] = [];
  let rowStart = 0;
  let column = 0;
  let lastBreak = -1;
  let index = 0;
  while (index < graphemes.length) {
    const width = graphemes[index] === '\t' ? 8 - (column % 8) : segWidth[index];
    if (column > 0 && column + width > maxColumns) {
      if (lastBreak >= rowStart) {
        out.push(rowText(rowStart, lastBreak + 1));
        rowStart = lastBreak + 1;
        column = 0;
        for (let moved = rowStart; moved < index; moved += 1) column += segWidth[moved];
        lastBreak = -1;
        continue;
      }
      out.push(rowText(rowStart, index));
      rowStart = index;
      column = 0;
      lastBreak = -1;
      continue;
    }
    if (graphemes[index] === ' ' || graphemes[index] === '\t') lastBreak = index;
    column += width;
    index += 1;
  }
  if (rowStart >= graphemes.length) out[out.length - 1] += trailingEscapes;
  else out.push(rowText(rowStart, graphemes.length) + trailingEscapes);
  return out;
}

// A divider drawn wider than the pane is reflowed by the terminal into a full
// row plus a short remainder, and a physical-row read faithfully returns both.
// They are one rule, so collapse the run into a single separator rather than
// drawing a long stroke with a stub hanging under it. Only the remainder of a
// row that actually filled the pane is folded in; a deliberately short rule
// keeps its own line.
function isStrokeOnlyLine(line: string): boolean {
  const characters = stripAnsi(line).replace(/\s+/g, '');
  return characters.length > 0 && [...characters].every((character) => TERMINAL_HORIZONTAL_CELLS[character]);
}

function mergeReflowedRules(lines: string[], maxColumns: number): string[] {
  if (maxColumns < 1) return lines;
  const merged: string[] = [];
  let openRule = false;
  for (const line of lines) {
    if (openRule && isStrokeOnlyLine(line)) {
      merged[merged.length - 1] = TERMINAL_SEPARATOR_TOKEN;
      continue;
    }
    openRule = isStrokeOnlyLine(line)
      && terminalTextColumns(stripAnsi(line)) >= maxColumns;
    merged.push(line);
  }
  return merged;
}

export function renderTerminalContent(
  content: string,
  format: string,
  preserveLayout = false,
  preserveLineEnds = preserveLayout,
  maxFixedGridColumns = 0,
): RenderedTerminalContent {
  const markedDisplay = preserveLayout
    ? preservedTerminalDisplayContent(content)
    : compactSeparatorLines(terminalDisplayContent(content));
  const display = mergeReflowedRules(
    cropWaveRows(preserveLayout && !preserveLineEnds
      ? markedDisplay.split('\n').map(trimAnsiLineEnd)
      : markedDisplay.split('\n'), maxFixedGridColumns)
      .flatMap((line) => wrapCache.get(`${maxFixedGridColumns}|${line}`, () => wrapTerminalLine(line, maxFixedGridColumns))),
    maxFixedGridColumns,
  ).join('\n');
  if (format !== 'ansi') {
    const plainDisplay = display
      .replaceAll(TERMINAL_SEPARATOR_TOKEN, '────────');
    return {
      display,
      html: linkifyTerminalText(plainDisplay),
      rows: plainDisplay.split('\n').map((line) => {
        const columns = terminalTextColumns(line);
        const boxCell = hasTerminalBoxCell(line);
        const fixedGrid = preserveLayout
          && boxCell
          && (maxFixedGridColumns < 1 || columns <= maxFixedGridColumns);
        const wideGrid = preserveLayout
          && boxCell
          && maxFixedGridColumns >= 1
          && columns > maxFixedGridColumns;
        const classes = `ansi-line${fixedGrid ? ' terminal-grid-line' : ''}${wideGrid ? ' terminal-wide-grid' : ''}`;
        return {
          html: `<span class="${classes}">${linkifyTerminalText(line)}</span>`,
          text: line,
          columns,
          fixedGrid,
          wideGrid,
          separator: false,
        };
      }),
    };
  }
  const rows = terminalHtmlRows(display, true, preserveLayout, maxFixedGridColumns);
  return {
    display,
    html: rows.map((row) => row.html).join(''),
    rows,
  };
}
