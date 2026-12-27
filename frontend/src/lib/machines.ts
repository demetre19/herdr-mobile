import type { Agent, RelayConfig } from './types';

export const MACHINE_TONES = 6;

function normalized(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/**
 * Colour slot for a computer. Paired relays take the first slots in saved
 * order, so two of them never share a colour. A federated machine ("macbook")
 * is the same computer as a relay whose name contains it ("MacBook-Pro");
 * otherwise it takes a stable slot past the relays'.
 */
export function machineTone(relays: readonly RelayConfig[], relayId: string, machine = ''): number {
  if (!machine) return Math.max(0, relays.findIndex((relay) => relay.id === relayId)) % MACHINE_TONES;
  const name = normalized(machine);
  const same = name ? relays.findIndex((relay) => normalized(relay.label).includes(name)) : -1;
  if (same >= 0) return same % MACHINE_TONES;
  const first = Math.min(relays.length, MACHINE_TONES - 1);
  let hash = 0;
  for (const character of name) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return first + (hash % (MACHINE_TONES - first));
}

/** Federation name of the computer an App terminal runs on, '' for the relay's own. */
export function federatedMachine(agent: Partial<Agent>): string {
  const address = String(agent.terminal_id || '');
  return String(agent.raw_pane_id || '').startsWith('hc:') && address.includes('/')
    ? address.slice(0, address.indexOf('/'))
    : '';
}
