import type { ConversationEntry, ConversationTool } from './types';

/**
 * Recorded turns drawn the way the agent draws them, so they can continue the
 * terminal upward past the point where its own output ends.
 */

const RESET = '\x1b[0m';
const PROMPT = '\x1b[48;5;236m';
const DIM = '\x1b[90m';
const TOOL_SUMMARY_MAX = 110;
/** Shorter lines ("continue", "}") repeat too often to identify a turn. */
const DISTINCT_CHARS = 14;
/** Turns in a row the terminal does not show before the search gives up. */
const UNSEEN_TURNS = 4;

const comparable = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** Escape sequences in recorded text must not reach the terminal renderer. */
function plainText(text: string): string {
  return text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').replace(/\t/g, '  ');
}

function toolLine(tool: ConversationTool): string {
  let detail = String(tool.input || '');
  try {
    const input: unknown = JSON.parse(detail);
    if (input && typeof input === 'object') {
      const values = input as Record<string, unknown>;
      detail = String(values.command ?? values.path ?? values.pattern ?? values.query
        ?? Object.values(values).find((value) => typeof value === 'string') ?? '');
    }
  } catch {
    // Not every agent records its tool input as JSON.
  }
  const first = plainText(detail).split('\n').find((line) => line.trim())?.trim() || '';
  const summary = first.length > TOOL_SUMMARY_MAX ? `${first.slice(0, TOOL_SUMMARY_MAX)}…` : first;
  return ` ${DIM}${tool.error ? '✗' : '•'} ${tool.name}${summary ? `  ${summary}` : ''}${RESET}`;
}

function proseLine(line: string): string {
  const heading = line.match(/^#{1,6}\s+(.*)$/);
  const text = (heading ? `**${heading[1].replaceAll('**', '')}**` : line)
    .replace(/\*\*(.+?)\*\*/g, '\x1b[1m$1\x1b[22m')
    .replace(/`([^`]+)`/g, '\x1b[36m$1\x1b[39m');
  return ` ${text}`;
}

function entryLines(entry: ConversationEntry): string[] {
  const text = plainText(entry.text).trim();
  const lines = text ? text.split('\n') : [];
  if (text && entry.truncated) lines.push('…');
  if (entry.role === 'user') return lines.map((line) => `${PROMPT} ${line} ${RESET}`);
  return [...lines.map(proseLine), ...(entry.tools || []).map(toolLine)];
}

/** Where the transcript stops and the terminal's own rows take over. */
export interface HistoryCut {
  /** Last entry to draw, '' when the terminal already shows all of them. */
  id: string;
  /** How many of that entry's lines are not on screen yet. */
  lines: number;
}

/**
 * Find the oldest turn the terminal still shows. Searching runs backwards from
 * the newest turn, so an old message that happens to repeat cannot hide the
 * turns between.
 */
export function historyCut(entries: ConversationEntry[], terminalRows: string[]): HistoryCut {
  const shown = comparable(terminalRows.join(''));
  let cut: HistoryCut | null = null;
  let unseen = 0;
  for (let index = entries.length - 1; index >= 0 && unseen < UNSEEN_TURNS; index -= 1) {
    const lines = plainText(entries[index].text).trim().split('\n').map(comparable);
    if (!lines.some((line) => line.length >= DISTINCT_CHARS)) continue;
    const first = lines.findIndex((line) => line.length >= DISTINCT_CHARS && shown.includes(line));
    if (first < 0) {
      unseen += 1;
      continue;
    }
    unseen = 0;
    // Short lines above the first match belong to the visible part as well
    // unless a distinctive one there is missing.
    const missing = lines.slice(0, first).some((line) => line.length >= DISTINCT_CHARS);
    cut = missing
      ? { id: entries[index].id, lines: first }
      : { id: entries[index - 1]?.id || '', lines: Infinity };
  }
  return cut || { id: entries.at(-1)?.id || '', lines: Infinity };
}

export function historyAnsi(entries: ConversationEntry[], cut: HistoryCut): string {
  const end = entries.findIndex((entry) => entry.id === cut.id);
  if (end < 0) return '';
  const blocks: string[] = [];
  for (let index = 0; index <= end; index += 1) {
    const lines = entryLines(entries[index]);
    const kept = index === end && Number.isFinite(cut.lines) ? lines.slice(0, cut.lines) : lines;
    if (kept.length) blocks.push(kept.join('\n'));
  }
  return blocks.length ? `${blocks.join('\n\n')}\n` : '';
}
