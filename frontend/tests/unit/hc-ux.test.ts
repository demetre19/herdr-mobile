import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sessionTitle } from '$lib/agents';
import { movedOrder } from '$lib/drag-reorder.svelte';
import { machineTone } from '$lib/machines';
import { mergeVisibleOrder, sortByOrder } from '$lib/preferences';
import type { RelayConfig } from '$lib/types';

const relays = [
  { id: 'a', label: 'Mac-mini' },
  { id: 'b', label: 'MacBook-Pro' },
] as RelayConfig[];

describe('machine colours', () => {
  it('gives each paired computer its own colour, whichever name it goes by', () => {
    expect(machineTone(relays, 'a')).not.toBe(machineTone(relays, 'b'));
    expect(machineTone(relays, 'a', 'macbook')).toBe(machineTone(relays, 'b'));
    expect(machineTone(relays, 'b', 'macmini')).toBe(machineTone(relays, 'a'));
    expect([0, 1]).not.toContain(machineTone(relays, 'a', 'neels'));
  });
});

describe('session titles', () => {
  it('replaces bare tab numbers with the project', () => {
    const agent = { project: 'HyperMobile', agent: 'omp' };
    expect(sessionTitle({ ...agent, tab_label: '1' })).toBe('HyperMobile');
    expect(sessionTitle({ ...agent, tab_label: '4' })).toBe('HyperMobile · 4');
    expect(sessionTitle({ ...agent, tab_label: 'WEB APP INVOICING' })).toBe('WEB APP INVOICING');
    expect(sessionTitle({ tab_label: '1', agent: 'omp' })).toBe('1');
  });
});

describe('hand-made order', () => {
  it('moves an item in both directions', () => {
    expect(movedOrder(['a', 'b', 'c', 'd'], 'd', 0)).toEqual(['d', 'a', 'b', 'c']);
    expect(movedOrder(['a', 'b', 'c', 'd'], 'a', 2)).toEqual(['b', 'c', 'a', 'd']);
  });
  it('leaves pins of an offline computer where they were', () => {
    expect(mergeVisibleOrder(['a', 'offline', 'b', 'c'], ['c', 'a', 'b'])).toEqual(['c', 'offline', 'a', 'b']);
  });
  it('keeps items without a place in their given order, last', () => {
    expect(sortByOrder(['x', 'b', 'y', 'a'], ['a', 'b'], (key) => key)).toEqual(['a', 'b', 'x', 'y']);
  });
});

describe('push subscription repair', () => {
  const VAPID = 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U';
  interface FakeSubscription { endpoint: string; toJSON: () => { endpoint: string }; unsubscribe: () => Promise<boolean> }
  let endpoint = '';
  let minted = 0;

  beforeEach(() => {
    minted = 0;
    vi.resetModules();
    vi.stubGlobal('Notification', Object.assign(vi.fn(), { permission: 'granted' }));
    vi.stubGlobal('PushManager', vi.fn());
    const subscription = (): FakeSubscription & { options: { applicationServerKey: null } } => ({
      endpoint,
      options: { applicationServerKey: null },
      toJSON: () => ({ endpoint }),
      unsubscribe: async () => { endpoint = ''; return true; },
    });
    const pushManager = {
      getSubscription: async (): Promise<FakeSubscription | null> => (endpoint ? subscription() : null),
      subscribe: async () => { minted += 1; endpoint = `https://fcm.googleapis.com/fcm/send/new-${minted}`; return subscription(); },
    };
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { register: async (_url: string, options?: unknown) => (options ? { pushManager } : { pushManager: { getSubscription: async () => null } }) },
    });
    localStorage.setItem('herdr_push_enabled', 'true');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, 'serviceWorker');
    localStorage.clear();
  });

  async function connect(accept: (endpoint: string) => boolean) {
    const { relayStore } = await import('$lib/store');
    const push = await import('$lib/push');
    const { RELAY_PROTOCOL_VERSION } = await import('$lib/protocol');
    const connection = { status: 'connected', vapidPublicKey: VAPID, pushStatus: '', protocol: RELAY_PROTOCOL_VERSION, version: '1.0.60', releaseVersion: '1.0.60' };
    let rejected: ((relayId: string) => void) | null = null;
    vi.spyOn(relayStore, 'connection').mockReturnValue(connection as never);
    vi.spyOn(relayStore, 'setPushStatus').mockImplementation((_relay, status) => { connection.pushStatus = status; });
    vi.spyOn(relayStore, 'setPushRejectedHandler').mockImplementation((handler) => { rejected = handler; });
    const offered: string[] = [];
    const tests: string[] = [];
    push.setPushMessageCallbacks({
      send: (_relay, payload) => {
        if (payload.type === 'push_test_device') { tests.push(endpoint); return true; }
        const offer = String((payload.subscription as { endpoint: string }).endpoint);
        offered.push(offer);
        queueMicrotask(() => {
          connection.pushStatus = accept(offer) ? 'subscribed' : 'failed';
          if (connection.pushStatus === 'failed') rejected?.('relay');
        });
        return true;
      },
    });
    push.initializePush();
    return { push, offered, tests };
  }

  it('replaces an endpoint the push service has retired', async () => {
    endpoint = 'https://permanently-removed.invalid/fcm/send/old';
    const { push, offered } = await connect(() => true);
    await push.registerPushSubscription('relay');
    expect(offered).toEqual(['https://fcm.googleapis.com/fcm/send/new-1']);
  });

  it('mints a new subscription once when the relay refuses the old one, then sends the test', async () => {
    endpoint = 'https://fcm.googleapis.com/fcm/send/old';
    const { push, offered, tests } = await connect((offer) => offer.includes('new-'));
    expect(await push.sendTargetedPushTest({ relay_id: 'relay' })).toBe(true);
    expect(offered).toEqual(['https://fcm.googleapis.com/fcm/send/old', 'https://fcm.googleapis.com/fcm/send/new-1']);
    expect(tests).toEqual(['https://fcm.googleapis.com/fcm/send/new-1']);
  });

  it('gives up instead of looping when every subscription is refused', async () => {
    endpoint = 'https://fcm.googleapis.com/fcm/send/old';
    const { push, offered, tests } = await connect(() => false);
    expect(await push.sendTargetedPushTest({ relay_id: 'relay' })).toBe(false);
    expect(offered).toHaveLength(2);
    expect(tests).toEqual([]);
  });
});
