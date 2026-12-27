import { canRendezvous, RELAY_ID_LENGTH } from './gateway-credentials';
import type { RelayConfig } from './types';

export const RELAYS_KEY = 'herdr_relays';
export const THEME_KEY = 'herdr_theme';
// Keep the existing key so stored terminal-size preferences migrate into the
// whole-interface size without resetting users.
export const INTERFACE_SIZE_KEY = 'herdr_terminal_font_size';
export const LEGACY_FONT_KEY = 'herdr_home_font_size';
export const TERMINAL_HISTORY_KEY = 'herdr_terminal_history_lines';
export const TERMINAL_REFRESH_KEY = 'herdr_terminal_refresh_ms';
export const LOCALHOST_PORTS_KEY = 'herdr_localhost_ports';
export const LOCALHOST_ENABLED_KEY = 'herdr_localhost_enabled';
// Dev-server convention: the mosh-style default the viewer scans out of the box.
export const DEFAULT_LOCALHOST_PORTS: number[] = Array.from({ length: 11 }, (_, i) => 3000 + i);
export const LOCALHOST_PORTS_LIMIT = 32;

/**
 * Parses the stored localhost port list: comma/space separated integers in
 * 1–65535, deduped, sorted, capped. Anything invalid or empty falls back to
 * the default range rather than an unusable empty list.
 */
export function parseLocalhostPorts(raw: string | null | undefined): number[] {
  if (raw === null || raw === undefined) return [...DEFAULT_LOCALHOST_PORTS];
  const ports = [...new Set(
    raw.split(/[\s,]+/).filter(Boolean).map((token) => Number(token)),
  )].filter((port) => Number.isInteger(port) && port >= 1 && port <= 65535).sort((a, b) => a - b);
  if (!ports.length) return [...DEFAULT_LOCALHOST_PORTS];
  return ports.slice(0, LOCALHOST_PORTS_LIMIT);
}
export const TERMINAL_HEIGHT_LEASE_KEY = 'herdr_terminal_height_lease';
export const TERMINAL_WAKE_LOCK_KEY = 'herdr_terminal_wake_lock';
export const HOME_LAYOUT_KEY = 'herdr_home_workspace_layout';
export const DEVICE_LOCK_KEY = 'herdr_require_device_unlock';
export const DEVICE_CREDENTIAL_KEY = 'herdr_device_unlock_credential';
export const PUSH_ENABLED_KEY = 'herdr_push_enabled';
export const PUSH_FINISHED_KEY = 'herdr_push_finished';
export const PUSH_CLIENT_KEY = 'herdr_push_client_id';
export const PUSH_VAPID_KEY_PREFIX = 'herdr_push_vapid_key_';
export const HANDLED_NOTIFICATION_ACTIONS_KEY = 'herdr_handled_notification_actions';
export const DEFAULT_AGENT_VIEW_KEY = 'herdr_default_agent_view';
export const PANE_AGENT_VIEW_OVERRIDES_KEY = 'herdr_pane_agent_view_overrides';
export const PINNED_WORKSPACES_KEY = 'herdr_pinned_workspaces';
export const PINNED_CONVERSATIONS_KEY = 'herdr_pinned_conversations';
export const WORKSPACE_DISCLOSURE_KEY = 'herdr_workspace_disclosure';
// Space groups in the App (hc) view persist their open/closed state under a
// separate key — AgentList writes the legacy map wholesale and would clobber
// hc entries on a shared key.
export const HC_DISCLOSURE_KEY = 'herdr_hc_disclosure';
export const PINNED_HC_SPACES_KEY = 'herdr_pinned_hc_spaces';
export const HC_ORDER_KEY = 'herdr_hc_order';
export const DEFAULT_DIRECTORY_KEY = 'herdr_default_directory';
export const DIRECTORY_USAGE_KEY = 'herdr_directory_usage';
export const FAVORITE_AGENT_KEY = 'herdr_favorite_agent';
export const APPEARANCE_KEY = 'herdr_appearance';
export const ACCENT_KEY = 'herdr_accent';
export const ACCENT_CUSTOM_KEY = 'herdr_accent_custom';
export const LIST_SOURCE_KEY = 'herdr_list_source';

export const APP_PROTOCOL_VERSION = __APP_PROTOCOL_VERSION__;
export const APP_VERSION = __APP_VERSION__;
export const APP_ASSET_VERSION = __APP_ASSET_VERSION__;
// The release plugin replaces this marker with the digest-derived build
// identity after Rollup has emitted the bundle. Keeping it in the running app
// lets update progress acknowledge the bytes that actually initialized, not
// merely a version.json response.
export const APP_BUILD_ID = __APP_BUILD_ID__;
export const SERVICE_WORKER_URL = __SERVICE_WORKER_URL__;
export const THEMES = ['neutral', 'chat', 'grove', 'ocean', 'ember', 'iris'] as const;
export type Theme = (typeof THEMES)[number];
export const THEME_LABELS: Record<Theme, string> = {
  neutral: 'Neutral',
  chat: 'Chat',
  grove: 'Grove',
  ocean: 'Ocean',
  ember: 'Ember',
  iris: 'Iris',
};
export const APPEARANCES = ['system', 'light', 'dark'] as const;
export type Appearance = (typeof APPEARANCES)[number];
export const APPEARANCE_LABELS: Record<Appearance, string> = {
  system: 'System',
  light: 'Light',
  dark: 'Dark',
};
// Accent override: 'theme' follows the active theme's own accent; the rest pin
// one of the family accents regardless of theme; 'custom' uses ACCENT_CUSTOM_KEY's hex.
export const ACCENTS = ['theme', 'chat', 'grove', 'ocean', 'ember', 'iris', 'custom'] as const;
export type Accent = (typeof ACCENTS)[number];
export const ACCENT_LABELS: Record<Accent, string> = {
  theme: 'Theme',
  chat: 'Chat',
  grove: 'Grove',
  ocean: 'Ocean',
  ember: 'Ember',
  iris: 'Iris',
  custom: 'Custom',
};
// Swatch dots in the pickers: each family's dark-variant accent. 'custom' has
// no fixed swatch — the picker shows the stored custom hex instead.
export const ACCENT_SWATCHES: Record<Exclude<Accent, 'theme' | 'custom'>, string> = {
  chat: 'oklch(0.460685 0.185347 4.099)',
  grove: 'oklch(0.796228 0.133058 157.319)',
  ocean: 'oklch(0.758933 0.105833 241.548)',
  ember: 'oklch(0.762174 0.124117 52.082)',
  iris: 'oklch(0.671712 0.169136 293.929)',
};
export type TerminalScheme = 'dark' | 'light';
export const INTERFACE_SIZES = ['compact', 'regular', 'large'] as const;
export type InterfaceSize = (typeof INTERFACE_SIZES)[number];
export const TERMINAL_HISTORY_OPTIONS = [100, 500, 1_000, 10_000] as const;
export type TerminalHistoryLines = (typeof TERMINAL_HISTORY_OPTIONS)[number];
export const TERMINAL_REFRESH_OPTIONS = [100, 250, 500, 1_000] as const;
export type TerminalRefreshInterval = (typeof TERMINAL_REFRESH_OPTIONS)[number];
export const HOME_LAYOUTS = ['state', 'mixed'] as const;
export type HomeLayout = (typeof HOME_LAYOUTS)[number];
export const AGENT_VIEWS = ['terminal', 'conversation'] as const;
export type AgentView = (typeof AGENT_VIEWS)[number];
export const AGENT_VIEW_LABELS: Record<AgentView, string> = {
  terminal: 'Terminal',
  conversation: 'Conversation',
};
export const HOME_LAYOUT_LABELS: Record<HomeLayout, string> = {
  state: 'By State',
  mixed: 'Mixed',
};
export const TERMINAL_REFRESH_LABELS: Record<TerminalRefreshInterval, string> = {
  100: '100 ms',
  250: '250 ms',
  500: '500 ms',
  1_000: '1 s',
};
export const MIN_PANE_SIZE_COLUMNS = 40;
export const MAX_PANE_SIZE_COLUMNS = 240;
export const MIN_PANE_SIZE_ROWS = 10;
export const MAX_PANE_SIZE_ROWS = 120;
// A hidden page keeps renewing its pane-size lease for this long. Desktop
// Safari reports an occluded window as hidden, so every switch to another app
// would otherwise lapse the lease after its 30s TTL and resize the shared
// pane twice per glance — each cycle can strand a stale copy of an inline
// agent's status bar in the scrollback. The grace is bounded so a page that
// stays hidden — a phone in a pocket whose open DataChannel keeps it
// unfrozen — still gives the desktop its size back within minutes, not
// overnight.
export const PANE_LEASE_HIDDEN_GRACE_MS = 5 * 60_000;

export function paneLeaseRenewalAllowed(visible: boolean, hiddenAt: number, now: number): boolean {
  if (visible) return true;
  return hiddenAt > 0 && now - hiddenAt < PANE_LEASE_HIDDEN_GRACE_MS;
}

// Canvas color per theme × resolved appearance, used for the PWA theme-color
// meta tag so the status bar matches the visible chrome.
export const THEME_COLORS: Record<Theme, Record<'light' | 'dark', string>> = {
  neutral: { light: '#fafafa', dark: '#0a0a0a' },
  chat: { light: 'oklch(0.982446 0.010114 325.653)', dark: 'oklch(0.22813 0.020366 307.469)' },
  grove: { light: 'oklch(0.972369 0.005497 157.15)', dark: 'oklch(0.260865 0.02152 162.75)' },
  ocean: { light: 'oklch(0.974199 0.002856 241.597)', dark: 'oklch(0.242641 0.024125 250.573)' },
  ember: { light: 'oklch(0.976527 0.002685 60.725)', dark: 'oklch(0.245899 0.019144 42.044)' },
  iris: { light: 'oklch(0.976531 0.003855 303.226)', dark: 'oklch(0.225975 0.031062 293.741)' },
};

/**
 * Relay keys are used as raw secret bytes, not decoded: the relay refuses to
 * start unless its key is exactly this many bytes (`config.Validate`).
 */
export const RELAY_KEY_BYTES = 32;

export function relayLabelFromUrl(url: string): string {
  try {
    return new URL(url).hostname.split('.')[0] || 'relay';
  } catch {
    return 'relay';
  }
}

export function makeRelayId(label: string, url: string, gatewayUrl = '', gatewayRelayId = ''): string {
  // A hybrid relay has no URL of its own, so its identity is the gateway it
  // answers on plus the label from its setup link. An invited entry also has
  // the computer's rendezvous id, which keeps two same-named computers apart.
  const target = url || gatewayUrl;
  return `${label || relayLabelFromUrl(target)}-${target}${gatewayRelayId ? `-${gatewayRelayId}` : ''}`
    .toLowerCase()
    .replace(/^wss?:\/\//, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 72) || 'relay';
}

/**
 * Accepts only a bare wss origin (ws when the page itself is insecure): no
 * credentials, no path, no query, no fragment. Anything else in a setup link
 * is treated as hostile.
 */
function safeSocketOrigin(value: string, pageProtocol: string): string | null {
  try {
    const parsed = new URL(value.trim());
    const allowedProtocol = parsed.protocol === 'wss:' || (pageProtocol === 'http:' && parsed.protocol === 'ws:');
    if (
      !allowedProtocol
      || parsed.username
      || parsed.password
      || !parsed.hostname
      || !['', '/'].includes(parsed.pathname)
      || parsed.search
      || parsed.hash
    ) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Ordered gateway origins: unusable entries are dropped and repeats collapsed,
 * so the failover never dials the same address twice in one pass.
 */
function gatewayOrigins(values: readonly string[], pageProtocol: string): string[] {
  const origins: string[] = [];
  for (const value of values) {
    const origin = safeSocketOrigin(String(value || ''), pageProtocol);
    if (!origin || origins.includes(origin)) continue;
    origins.push(origin);
  }
  return origins;
}

export function normalizeRelayConfig(relay: Partial<RelayConfig>): RelayConfig {
  const url = String(relay.url || '').trim();
  // The primary leads: a relay that advertises a new gateway address while it
  // is connected is fresher than the list stored beside it, and a config
  // written before the list existed carries the primary alone. Stored entries
  // were checked against the page protocol when they were imported, so
  // re-reading them uses the permissive rule and a LAN gateway paired over
  // plain http keeps its ws: address.
  const listed = Array.isArray(relay.gatewayUrls) ? relay.gatewayUrls : [];
  const gateways = gatewayOrigins([String(relay.gatewayUrl || ''), ...listed], 'http:');
  const gatewayUrl = gateways[0] || '';
  const label = String(relay.label || relayLabelFromUrl(url || gatewayUrl)).trim();
  const rendezvous = isRelayId(relay.gatewayRelayId) && isRendezvousKey(relay.rendezvousKey);
  const config: RelayConfig = {
    id: relay.id || makeRelayId(label, url, gatewayUrl, rendezvous ? relay.gatewayRelayId : ''),
    label,
    url,
    token: relay.token || '',
  };
  // Only ever written when true: `loadRelayConfigs` normalizes stored entries
  // on every read, and a legacy entry must round-trip unchanged.
  if (relay.paired) config.paired = true;
  // Legacy entries keep their exact stored shape: no transport field at all.
  if (relay.transport !== 'hybrid' && (url || !gatewayUrl)) return config;
  config.transport = 'hybrid';
  config.gatewayUrl = gatewayUrl;
  if (gateways.length) config.gatewayUrls = gateways;
  if (rendezvous) {
    config.gatewayRelayId = relay.gatewayRelayId;
    config.rendezvousKey = relay.rendezvousKey;
  }
  return config;
}

function isRelayId(value: unknown): value is string {
  return typeof value === 'string' && value.length === RELAY_ID_LENGTH && /^[A-Za-z0-9_-]+$/.test(value);
}

function isRendezvousKey(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
}

export function loadRelayConfigs(storage: Storage = localStorage): RelayConfig[] {
  const raw = storage.getItem(RELAYS_KEY);
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed
          .filter((relay): relay is Partial<RelayConfig> => Boolean(
            relay && typeof relay === 'object' && (relay.url || relay.gatewayUrl),
          ))
          .map(normalizeRelayConfig);
      }
    } catch {
      // Fall through to the legacy single-relay keys.
    }
  }
  const url = storage.getItem('herdr_relay_url') || '';
  if (!url) return [];
  const relay = normalizeRelayConfig({
    url,
    token: storage.getItem('herdr_relay_token') || '',
    label: relayLabelFromUrl(url),
  });
  storage.setItem(RELAYS_KEY, JSON.stringify([relay]));
  return [relay];
}

export function saveRelayConfigs(relays: RelayConfig[], storage: Storage = localStorage): void {
  storage.setItem(RELAYS_KEY, JSON.stringify(relays));
}
export interface QuickSetupInvitation {
  id: string;
  version: number;
  secret: string;
  expiresAt: number;
}

/**
 * An invitation must tell the invited device where the computer is: its
 * direct relay URL, or the gateway rendezvous this device can derive from the
 * relay key or received in its own invitation.
 */
export function canInviteFrom(relay: RelayConfig): boolean {
  if (relay.url) return true;
  return relay.transport === 'hybrid' && canRendezvous(relay);
}

export function quickSetupInvitation(locationValue: Pick<Location, 'hash'>): QuickSetupInvitation | null {
  const params = new URLSearchParams(String(locationValue.hash || '').replace(/^#/, ''));
  const id = params.get('invite') || '';
  if (!id) return null;
  const secret = params.get('setup') || '';
  const version = Number(params.get('invite_version'));
  const expiresAt = Number(params.get('invite_expires'));
  if (
    !/^[A-Za-z0-9_-]{16,128}$/.test(id)
    || !/^[A-Za-z0-9_-]{43}$/.test(secret)
    || !Number.isSafeInteger(version)
    || version < 1
    || !Number.isSafeInteger(expiresAt)
    || expiresAt < 1
  ) return null;
  return { id, version, secret, expiresAt };
}


export function quickSetupConfig(locationValue: Pick<Location, 'hash' | 'protocol' | 'host'>): Omit<RelayConfig, 'id'> | null {
  const params = new URLSearchParams(String(locationValue.hash || '').replace(/^#/, ''));
  const invitation = quickSetupInvitation(locationValue);
  const token = params.get('setup') || '';
  if (token.length < 16 || token.length > 512) return null;
  if (!['http:', 'https:'].includes(locationValue.protocol)) return null;
  const label = (params.get('label') || 'This computer').trim().slice(0, 48) || 'This computer';
  const configuredGateways = params.get('gateways');
  // `gateway=` was never part of a public phone-app release. Reject it rather
  // than silently treating an incomplete gateway link as a direct relay link.
  if (params.has('gateway')) return null;
  if (configuredGateways !== null) {
    // The complete ordered list decides both the primary and every fallback.
    // The separator stays literal; each entry is percent-encoded on its own.
    const gatewayUrls = gatewayOrigins(configuredGateways.split(','), locationValue.protocol);
    if (!gatewayUrls.length) return null;
    const config: Omit<RelayConfig, 'id'> = {
      label, url: '', token: invitation ? '' : token, transport: 'hybrid', gatewayUrl: gatewayUrls[0], gatewayUrls,
    };
    if (!invitation) return config;
    // An invited device holds no relay key, so the link must carry what the
    // gateway challenge needs; without it the entry could never connect.
    const gatewayRelayId = params.get('relay_id');
    const rendezvousKey = params.get('rendezvous');
    if (!isRelayId(gatewayRelayId) || !isRendezvousKey(rendezvousKey)) return null;
    return { ...config, gatewayRelayId, rendezvousKey };
  }
  const configuredRelay = params.get('relay');
  let url = `${locationValue.protocol === 'https:' ? 'wss:' : 'ws:'}//${locationValue.host}`;
  if (configuredRelay) {
    const origin = safeSocketOrigin(configuredRelay, locationValue.protocol);
    if (!origin) return null;
    url = origin;
  }
  return { label, url, token: invitation ? '' : token };
}

export function shouldRetainSetupFragment(
  locationValue: Pick<Location, 'hash' | 'protocol' | 'host'>,
  standalone: boolean | undefined,
): boolean {
  return standalone === false && quickSetupConfig(locationValue) !== null;
}

/**
 * An iOS browser tab and a Home Screen app keep separate storage, so a one-use
 * pairing secret redeemed in the tab is spent before the installed copy ever
 * opens. Both a device invitation and the bootstrap relay key are one-use.
 */
export function shouldDeferPairingConnection(
  locationValue: Pick<Location, 'hash' | 'protocol' | 'host'>,
  standalone: boolean | undefined,
  userAgent: string,
  maxTouchPoints = 0,
): boolean {
  if (standalone !== false) return false;
  if (!quickSetupInvitation(locationValue) && !quickSetupConfig(locationValue)?.token) return false;
  return /\b(?:iPhone|iPad|iPod)\b/iu.test(userAgent)
    || (/\bMacintosh\b/iu.test(userAgent) && maxTouchPoints > 1);
}

export function importQuickSetup(
  relays: RelayConfig[],
  locationValue: Pick<Location, 'hash' | 'protocol' | 'host'>,
): RelayConfig[] | null {
  const setup = quickSetupConfig(locationValue);
  if (!setup) return null;
  const invitation = quickSetupInvitation(locationValue);
  // A shared gateway hosts many computers. A link that names the computer's
  // rendezvous id is matched on it; a keyed entry made from a setup link has
  // no id to compare, so its label decides. Any shared entry counts: a relay
  // that gained a gateway or reordered its list updates its entry instead of
  // pairing itself a second time.
  const sameComputer = (relay: RelayConfig): boolean => {
    if (setup.gatewayRelayId) {
      return relay.gatewayRelayId
        ? relay.gatewayRelayId === setup.gatewayRelayId
        : Boolean(relay.token) && relay.label === setup.label;
    }
    return relay.token === setup.token || relay.label === setup.label;
  };
  const gatewayOverlap = (relay: RelayConfig): boolean =>
    (relay.gatewayUrls ?? [relay.gatewayUrl ?? '']).some((entry) => setup.gatewayUrls?.includes(entry));
  const existing = setup.transport === 'hybrid'
    ? relays.find((relay) => relay.transport === 'hybrid' && gatewayOverlap(relay) && sameComputer(relay))
      // A renamed relay no longer matches on label, and an invitation-paired
      // entry holds no token to compare. When the link carries neither a
      // rendezvous id nor a token, the only paired relay on this gateway is
      // the same computer — updating it beats minting a duplicate that shows
      // the pre-rename label.
      ?? (!setup.gatewayRelayId && !setup.token && !invitation
        ? relays.find((relay) => relay.transport === 'hybrid' && relay.paired && gatewayOverlap(relay)
          && relays.filter((candidate) => candidate.transport === 'hybrid' && candidate.paired && gatewayOverlap(candidate)).length === 1)
        : undefined)
    // A quick tunnel mints a new hostname on every relay restart, but the
    // relay's key persists. The same key is the same relay, so the stored
    // entry - and the device credential enrolled under its id - follows the
    // relay to its new address instead of pairing a second time and being
    // refused: the relay's one-use bootstrap invitation is already consumed.
    : relays.find((relay) => relay.url === setup.url)
      ?? relays.find((relay) => Boolean(setup.token) && relay.token === setup.token);
  const next = normalizeRelayConfig({
    id: existing?.id,
    label: existing?.label || setup.label,
    url: setup.url,
    token: invitation && existing ? existing.token : setup.token,
    transport: invitation && existing ? existing.transport : setup.transport,
    gatewayUrl: invitation && existing ? existing.gatewayUrl : setup.gatewayUrl,
    gatewayUrls: invitation && existing ? existing.gatewayUrls : setup.gatewayUrls,
    gatewayRelayId: setup.gatewayRelayId ?? existing?.gatewayRelayId,
    rendezvousKey: setup.rendezvousKey ?? existing?.rendezvousKey,
    // An invitation link is an encrypted pairing, and the entry it creates
    // carries no relay key. Recording that here is the only way to tell such a
    // relay apart from a tokenless one once its credential is gone.
    paired: invitation ? true : existing?.paired,
  });
  return existing ? relays.map((relay) => (relay.id === existing.id ? next : relay)) : [...relays, next];
}

declare const __APP_PROTOCOL_VERSION__: number;
declare const __APP_VERSION__: string;
declare const __APP_ASSET_VERSION__: number;
declare const __APP_BUILD_ID__: string;
declare const __SERVICE_WORKER_URL__: string;
