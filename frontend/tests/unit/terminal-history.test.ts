import { describe, expect, it } from 'vitest';
import { stripAnsi } from '$lib/terminal';
import { historyAnsi, historyCut } from '$lib/terminal-history';
import type { ConversationEntry } from '$lib/types';

const entry = (id: string, role: 'user' | 'assistant', text: string, extra = {}): ConversationEntry =>
  ({ id, role, text, timestamp: '', ...extra });
const turns = [
  entry('u1', 'user', 'Please repair the notification settings'),
  entry('a1', 'assistant', 'The relay had **no subscription** stored.\n\nRegistering the phone again now.'),
  entry('u2', 'user', 'continue'),
  entry('a2', 'assistant', 'Both computers accepted the test message.'),
];
const drawn = (rows: string[]) => stripAnsi(historyAnsi(turns, historyCut(turns, rows))).trim();

describe('terminal transcript', () => {
  it('draws everything above a terminal that compaction wiped', () => {
    const text = drawn(['──────', ' Server compacted']);
    expect(text).toMatch(/^Please repair/);
    expect(text).toContain('The relay had no subscription stored.');
    expect(text).toMatch(/accepted the test message\.$/);
  });

  it('stops where the terminal takes over, even when its rows wrap', () => {
    const text = drawn([' The relay had no subscr', 'iption stored.', '', ' Registering the phone again now.', ' continue', ' Both computers accepted the test message.']);
    expect(text).toBe('Please repair the notification settings');
  });

  it('completes a turn whose beginning scrolled out of the terminal', () => {
    const text = drawn([' Registering the phone again now.', ' Both computers accepted the test message.']);
    expect(text).toContain('no subscription stored.');
    expect(text).not.toContain('Registering the phone');
  });

  it('draws nothing when the terminal still shows it all', () => {
    expect(drawn(turns.map((turn) => turn.text.replaceAll('*', '')))).toBe('');
  });

  it('is not fooled by an old message that matches the screen', () => {
    const middle = Array.from({ length: 8 }, (_, index) => entry(`m${index}`, 'assistant', `Unrelated finding number ${index} in detail`));
    const all = [turns[0], ...middle, turns[3]];
    const cut = historyCut(all, ['Both computers accepted the test message.', 'Please repair the notification settings']);
    expect(cut.id).toBe('m7');
  });

  it('summarises tools and ignores recorded escape codes', () => {
    const all = [entry('t', 'assistant', 'Look\x1b[2Jing', { tools: [{ id: '1', name: 'bash', input: '{"command":"ls -la\\npwd"}' }] })];
    expect(stripAnsi(historyAnsi(all, { id: 't', lines: Infinity }))).toBe(' Looking\n • bash  ls -la\n');
  });
});
