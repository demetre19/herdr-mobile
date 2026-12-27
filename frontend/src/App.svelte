<script lang="ts">
  import { onMount } from 'svelte';
  import { get } from 'svelte/store';
  import ActivityDetail from '$components/ActivityDetail.svelte';
  import BrandLogo from '$components/ui/BrandLogo.svelte';
  import ActivityView from '$components/ActivityView.svelte';
  import LocalhostView from '$components/LocalhostView.svelte';
  import HcView from '$components/HcView.svelte';
  import AgentList from '$components/AgentList.svelte';
  import AgentRail from '$components/AgentRail.svelte';
  import LaunchView from '$components/LaunchView.svelte';
  import GlobalJump from '$components/GlobalJump.svelte';
  import LockScreen from '$components/LockScreen.svelte';
  import ManageDialog from '$components/ManageDialog.svelte';
  import SettingsView from '$components/SettingsView.svelte';
  import TerminalView from '$components/TerminalView.svelte';
  import UpdateProgressDialog from '$components/UpdateProgressDialog.svelte';
  import WorkspaceInspector from '$components/WorkspaceInspector.svelte';
  import WorkspaceManager from '$components/WorkspaceManager.svelte';
  import Button from '$components/ui/Button.svelte';
  import Toast from '$components/ui/Toast.svelte';
  import { agentOpeningView, hasConversationHistory } from '$lib/agent-view';
  import { activityForNotification } from '$lib/activity';
  import {
    agentNeedsInspection,
    agentNeedsResponse,
    agentStatusGroup,
    agentStatusTone,
    attentionKind,
    approvalPromptPreview,
    displayName,
    hostLabel,
    sessionTitle,
  } from '$lib/agents';
  import { APP_ASSET_VERSION, APP_BUILD_ID, APP_VERSION } from '$lib/config';
  import {
    defaultAgentView,
    initializePreferences,
    localhostEnabled,
    paneAgentViewOverrides,
    pinnedConversations,
    readWorkspaceDisclosure,
    readHcDisclosure,
    listSource,
    setListSource,
    togglePinnedConversation,
  } from '$lib/preferences';
  import { initializeSpeech, stopSpeech } from '$lib/speech';
  import { initializePush, notificationsEnabled, pushOptedIn, showPageNotification } from '$lib/push';
  import { parsePushOpenTarget, RELAY_PROTOCOL_VERSION } from '$lib/protocol';
  import { federatedMachine, machineTone } from '$lib/machines';
  import { targetRefForAgent, targetRefMatchesAgent } from '$lib/resource-id';
  import {
    closeCurrentView,
    currentView,
    initializeRouter,
    navigate,
    replaceView,
    routeNotificationUrl,
    viewUrl,
  } from '$lib/router';
  import { initializeDeviceSecurity, securityState } from '$lib/security';
  import { relayStore } from '$lib/store';
  import { initializeSelectCopy } from '$lib/select-copy';
  import {
    appUpdateStatus,
    clearPendingRelayUpdate,
    initializeAppUpdates,
    pendingRelayUpdate,
    relayServesCurrentOrigin,
    reloadUpdatedSameOriginApp,
  } from '$lib/updates';
  import type { Agent, ConversationPage, NotificationTarget } from '$lib/types';
  import type { ViewState } from '$lib/router';

  const relays = relayStore.relayConfigs;
  const connections = relayStore.connections;
  const agents = relayStore.agents;
  const hcAgents = relayStore.hcAgents;
  const hcInventories = relayStore.hcInventories;
  const workspaces = relayStore.workspaces;
  const activities = relayStore.activities;
  const frames = relayStore.terminalFrames;
  const responding = relayStore.responding;
  const appUpdates = appUpdateStatus;

  let manageOpen = $state(false);
  // The title is a shortcut to the same dialog, opened on the name field.
  let manageRename = $state(false);
  function openManage(rename: boolean) {
    manageRename = rename;
    manageOpen = true;
  }
  // Bound so the header's Find control can open the terminal's own find bar.
  let terminalView = $state<{ openFind: () => void } | null>(null);
  let jumpOpen = $state(false);
  let workspaceOpen = $state(false);
  let workspaceDisclosure = $state<Record<string, boolean>>(readWorkspaceDisclosure());
  let hcDisclosure = $state<Record<string, boolean>>(readHcDisclosure());
  let lastBlocked = new Set<string>();
  let previousView = '';
  let terminalUnavailable = $state(false);
  const typedPushOpens = new Set<string>();
  const typedPushTimeouts = new Map<string, ReturnType<typeof setTimeout>>();
  const automaticUpdateChecks = new Set<string>();
  const awaitedDeployments = new Set<string>();
  let visibilityRevision = $state(0);
  let conversationHistoryComponent = $state<typeof import('$components/ConversationHistory.svelte')['default'] | null>(null);
  let conversationHistoryLoadError = $state(false);
  let viewedRelayId = '';
  let viewedTargetSignature = '';

  // The route's target is launch-time intent; the pane id is the identity.
  // Roster churn (a tab spawning next door, a generation bump, a re-announced
  // session) must not null the agent — that unmounts the whole view and eats
  // the reader's scroll position. A vanished pane keeps its last record for a
  // grace window; the expiry tick bumps a version counter so the derived only
  // reads state, never writes it.
  let stickyAgent: Agent | null = null;
  let stickyPaneId = '';
  let paneGraceExpired = false;
  let paneGraceVersion = $state(0);
  let paneGraceTimer: ReturnType<typeof setTimeout> | null = null;
  const activeAgent = $derived.by(() => {
    void paneGraceVersion;
    const view = $currentView;
    if (view.view !== 'terminal' && view.view !== 'history') {
      stickyAgent = null;
      stickyPaneId = '';
      paneGraceExpired = false;
      if (paneGraceTimer) { clearTimeout(paneGraceTimer); paneGraceTimer = null; }
      return null;
    }
    if (stickyPaneId !== view.paneId) {
      stickyAgent = null;
      stickyPaneId = view.paneId || '';
      paneGraceExpired = false;
      if (paneGraceTimer) { clearTimeout(paneGraceTimer); paneGraceTimer = null; }
    }
    const agent = $agents.find((candidate) => candidate.pane_id === view.paneId)
      || $hcAgents.find((candidate) => candidate.pane_id === view.paneId)
      || null;
    if (agent) {
      stickyAgent = agent;
      paneGraceExpired = false;
      if (paneGraceTimer) { clearTimeout(paneGraceTimer); paneGraceTimer = null; }
      return agent;
    }
    if (stickyAgent && !paneGraceExpired && !paneGraceTimer) {
      paneGraceTimer = setTimeout(() => {
        paneGraceTimer = null;
        paneGraceExpired = true;
        paneGraceVersion += 1;
      }, 6_000);
    }
    return paneGraceExpired ? null : stickyAgent;
  });
  const activeReadOnly = $derived(Boolean(
    activeAgent && relayStore.deviceCredential(activeAgent.relay_id)?.role === 'reader',
  ));
  const readOnlyRelayIds = $derived.by(() => {
    void $connections;
    return new Set($relays
      .filter((relay) => relayStore.deviceCredential(relay.id)?.role === 'reader')
      .map((relay) => relay.id));
  });
  // Any relay advertising hc_view (its herdr-core daemon exists) earns the
  // Legacy/App view toggle on the list screens.
  const hcAvailable = $derived.by(() => {
    void $connections;
    return [...$connections.values()].some((connection) => connection.capabilities.includes('hc_view'));
  });
  // Persisted list source: hc is the default for new installs; whichever the
  // reader last picked stays picked across restarts (the toggle records it).
  // Applied once relays connect — while the phone sits on the untouched
  // landing view, so it never yanks the reader mid-navigation.
  let listSourceApplied = false;
  $effect(() => {
    if (listSourceApplied || !hcAvailable || $currentView.view !== 'agents') return;
    listSourceApplied = true;
    if ($listSource === 'hc') navigate({ view: 'hc' });
  });
  // Legacy-lane migration: herdr-core 0.9.x no longer runs the legacy herdr
  // server, so relays that only ever served agents through `hc` report the
  // legacy inventory in permanent error (never one success) — a phone parked
  // on the 'agents' pref sees an empty dead view forever while the same
  // terminals are live in the hc lane. When some connected relay advertises
  // hc_view while its legacy inventory never once succeeded, and no connected
  // relay without hc_view has a working legacy lane, the hc surface is the
  // only place sessions exist: follow it once. A manual toggle afterwards
  // still wins — this effect fires one time and only on the untouched
  // landing view. `starting` is not dead: a relay restarting reports it
  // until the first poll commits.
  let legacyMigrationApplied = false;
  const legacyLaneDead = $derived.by(() => {
    void $connections;
    const connected = [...$connections.values()].filter((connection) => connection.status === 'connected');
    if (!connected.length) return false;
    let hcCapableDeadLegacy = false;
    for (const connection of connected) {
      const hasHc = connection.capabilities.includes('hc_view');
      const inventory = connection.inventory;
      if (!hasHc && inventory.state === 'ready') return false;
      if (hasHc && inventory.state === 'error' && inventory.lastSuccessAt === 0) {
        hcCapableDeadLegacy = true;
      }
    }
    return hcCapableDeadLegacy;
  });
  $effect(() => {
    if (legacyMigrationApplied || !legacyLaneDead || $currentView.view !== 'agents') return;
    legacyMigrationApplied = true;
    navigate({ view: 'hc' });
  });
  function toggleListSource() {
    const next = $currentView.view === 'hc' ? 'agents' : 'hc';
    setListSource(next === 'hc' ? 'hc' : 'agents');
    replaceView({ view: next } as ViewState);
  }
  // ＋ launches into the surface the reader is looking at: Herdr App view →
  // a mounted app terminal; everywhere else → a legacy herdr agent.
  function toggleLaunch() {
    if ($currentView.view === 'launch') { closeCurrentView(); return; }
    navigate({ view: 'launch', hc: $currentView.view === 'hc' });
  }
  const activeConnection = $derived(activeAgent ? $connections.get(activeAgent.relay_id) : null);
  const conversationHistoryAvailable = $derived(hasConversationHistory(activeAgent, activeConnection));
  $effect(() => {
    if ($currentView.view !== 'history' || !activeAgent || conversationHistoryComponent) return;
    void import('$components/ConversationHistory.svelte')
      .then(({ default: component }) => {
        conversationHistoryComponent = component;
      })
      .catch(() => {
        conversationHistoryLoadError = true;
      });
  });
  const workspaceInspectionAvailable = $derived(Boolean(
    activeAgent?.cwd
    && activeConnection?.capabilities.includes('workspace_inspection')
    // hc: federation terminals (machine/addr) run on another machine —
    // the relay only inspects local workspaces.
    && !(activeAgent?.raw_pane_id?.startsWith('hc:') && activeAgent?.terminal_id?.includes('/')),
  ));
  const connected = $derived([...$connections.values()].filter((connection) => connection.status === 'connected').length);
  const connecting = $derived([...$connections.values()].some((connection) => connection.status === 'connecting'));
  const inventoryUnavailable = $derived([...$connections.values()].filter(
    (connection) => connection.status === 'connected' && connection.inventory.state === 'error',
  ).length);
  const inventoryLoading = $derived([...$connections.values()].filter(
    (connection) => connection.status === 'connected' && connection.inventory.state === 'starting',
  ).length);
  const appUpdateAvailable = $derived($appUpdates.state === 'reload-ready');
  const relayUpdateAvailable = $derived(
    [...$connections.values()].some((connection) => connection.update.state === 'available'),
  );
  const relayUpdateNeedsAttention = $derived(
    [...$connections.values()].some((connection) => connection.update.state === 'blocked'
      || (connection.status === 'connected' && !connection.capabilities.includes('self_update'))),
  );
  const updateAvailable = $derived(appUpdateAvailable || relayUpdateAvailable || relayUpdateNeedsAttention);
  const settingsLabel = $derived(appUpdateAvailable
    ? relayUpdateAvailable
      ? 'Settings, phone app and relay updates available'
      : relayUpdateNeedsAttention
        ? 'Settings, phone app update available and relay update needs attention'
        : 'Settings, phone app update available'
    : relayUpdateAvailable
      ? 'Settings, relay update available'
      : relayUpdateNeedsAttention
        ? 'Settings, relay update needs attention'
        : 'Settings');
  const headerTitle = $derived.by(() => {
    if ($currentView.view === 'settings') return 'Settings';
    if ($currentView.view === 'push' || $currentView.view === 'push_unavailable') return 'Notification';
    if ($currentView.view === 'workspaces') return 'Workspaces';
    if ($currentView.view === 'launch') return 'Start Agent';
    if ($currentView.view === 'activity') return 'Activity';
    if ($currentView.view === 'activity_detail') return 'Activity';
    if ($currentView.view === 'localhost') return 'Localhost';
    if (activeAgent) return sessionTitle(activeAgent);
    if ($currentView.view === 'terminal') return 'Terminal';
    return 'herdr';
  });
  const headerMeta = $derived(activeAgent ? terminalSecondaryLabel(activeAgent) : '');
  const headerMachine = $derived.by(() => {
    if (!activeAgent) return null;
    const machine = federatedMachine(activeAgent);
    return {
      label: machine || hostLabel(activeAgent),
      tone: machineTone($relays, activeAgent.relay_id, machine),
    };
  });
  const activePinned = $derived(Boolean(activeAgent && $pinnedConversations.includes(activeAgent.pane_id)));
  const headerIndicator = $derived.by(() => {
    if (!activeAgent) return {
      tone: inventoryUnavailable || inventoryLoading ? 'warning' : connected ? 'success' : connecting ? 'warning' : 'danger',
      hollow: false,
      label: `${connected}/${$relays.length} relays connected${inventoryUnavailable ? `; ${inventoryUnavailable} agent inventory unavailable` : inventoryLoading ? `; ${inventoryLoading} agent inventory loading` : ''}`,
    };
    if (activeConnection?.status !== 'connected') return {
      tone: 'warning' as const,
      hollow: false,
      label: 'Relay reconnecting',
    };
    // hc panes answer to the hc inventory, not the legacy one — herdr-core
    // 0.9.x never runs the legacy server, so gating hc agents on it pins
    // every card at "inventory unavailable" forever.
    const isHcPane = Boolean(activeAgent.raw_pane_id?.startsWith('hc:'));
    const activeHcInventory = isHcPane ? $hcInventories.get(activeAgent.relay_id) : undefined;
    if (isHcPane) {
      if (activeHcInventory?.state === 'error') return {
        tone: 'warning' as const,
        hollow: false,
        label: activeHcInventory.message || 'Herdr App core unavailable',
      };
      const group = agentStatusGroup(activeAgent);
      return {
        tone: agentStatusTone(activeAgent),
        hollow: group === 'ready',
        label: `Agent ${group === 'ready'
          ? 'idle'
          : group === 'attention'
            ? 'needs inspection'
            : group === 'other'
              ? activeAgent.status || 'unknown'
              : group}`,
      };
    }
    if (activeConnection.inventory.state !== 'ready') return {
      tone: 'warning' as const,
      hollow: false,
      label: activeConnection.inventory.state === 'error' ? 'Agent inventory unavailable' : 'Agent inventory loading',
    };
    const group = agentStatusGroup(activeAgent);
    return {
      tone: agentStatusTone(activeAgent),
      hollow: group === 'ready',
      label: `Agent ${group === 'ready'
        ? 'idle'
        : group === 'attention'
          ? 'needs inspection'
          : group === 'other'
            ? activeAgent.status || 'unknown'
            : group}`,
    };
  });

  $effect(() => {
    if ($securityState.locked) stopSpeech();
  });

  $effect(() => {
    const view = $currentView.view;
    document.body.dataset.view = view;
    if (view === 'agents' && previousView && previousView !== 'agents') relayStore.requestAgents();
    previousView = view;
  });

  $effect(() => {
    const missingPaneId = $currentView.view === 'terminal' && !activeAgent ? $currentView.paneId : '';
    terminalUnavailable = false;
    if (!missingPaneId) return;
    relayStore.requestAgents();
    const timer = setTimeout(() => { terminalUnavailable = true; }, 5_000);
    return () => clearTimeout(timer);
  });

  $effect(() => {
    const blocked = [...$agents, ...$hcAgents].filter((agent) => agentNeedsResponse(agent) || agentNeedsInspection(agent));
    document.title = blocked.length ? `(${blocked.length}) 🐑 herdr` : '🐑 herdr';
    if (blocked.length && navigator.setAppBadge) void navigator.setAppBadge(blocked.length).catch(() => {});
    else if (navigator.clearAppBadge) void navigator.clearAppBadge().catch(() => {});
    const attentionKey = (agent: Agent) => `${agent.pane_id}:${agent.event_id || ''}:${attentionKind(agent)}`;
    const added = blocked.filter((agent) => !lastBlocked.has(attentionKey(agent)));
    if (added.length && navigator.vibrate) navigator.vibrate([120, 80, 120]);
    for (const agent of added) void notifyBlockedAgent(agent);
    lastBlocked = new Set(blocked.map(attentionKey));
  });

  let notificationFallback: ReturnType<typeof setTimeout> | null = null;
  let notificationFallbackKey = '';
  function clearNotificationFallback() {
    if (notificationFallback) clearTimeout(notificationFallback);
    notificationFallback = null;
    notificationFallbackKey = '';
  }
  $effect(() => {
    if ($currentView.view !== 'notification') { clearNotificationFallback(); return; }
    const target = $currentView.target;
    const agent = resolveNotificationTarget(target, [...$agents, ...$hcAgents]);
    // Legacy notifications never carry an immutable backend-verifiable action
    // reference. Open their current thread read-only; never execute the action.
    if (target.action) {
      if (!agent) return;
      clearNotificationFallback();
      relayStore.showToast('Open the app to review this request. No notification action was taken.');
      replaceView({ view: 'terminal', paneId: agent.pane_id, target: targetRefForAgent(agent) || undefined });
      return;
    }
    // A plain open shows the stored excerpt card. Activity history streams in on
    // connect, so re-run reactively until it arrives; if it never does (older
    // relay with no stored excerpt), fall back to the live thread.
    const activity = activityForNotification($activities, target.notification_id);
    if (activity) {
      clearNotificationFallback();
      replaceView({ view: 'activity_detail', key: activity.activity_key });
      return;
    }
    if (!agent) return;
    // Re-arm when the tapped notification changes so a rapid second tap can't
    // fall back to the first notification's thread.
    const key = target.notification_id || `${target.host}:${target.pane_id}`;
    if (notificationFallback && notificationFallbackKey !== key) clearNotificationFallback();
    if (!notificationFallback) {
      notificationFallbackKey = key;
      const paneId = agent.pane_id;
      const agentTarget = targetRefForAgent(agent) || undefined;
      notificationFallback = setTimeout(() => {
        notificationFallback = null;
        notificationFallbackKey = '';
        if (get(currentView).view === 'notification') replaceView({ view: 'terminal', paneId, target: agentTarget });
      }, 1500);
    }
  });

  $effect(() => {
    if ($currentView.view !== 'push' || $securityState.locked) return;
    const { eventRef, deviceId } = $currentView;
    const matchingRelays = $relays.filter((relay) =>
      relayStore.deviceCredential(relay.id)?.deviceId === deviceId,
    );
    if (matchingRelays.length !== 1) {
      replaceView({ view: 'push_unavailable' });
      return;
    }
    const relayId = matchingRelays[0].id;
    const connection = $connections.get(relayId);
    // Either lane can own the target; one of them being up is enough to ask.
    if (connection?.status !== 'connected'
      || (connection.inventory.state !== 'ready' && $hcInventories.get(relayId)?.state !== 'ready')) {
      if (!typedPushTimeouts.has(eventRef)) {
        typedPushTimeouts.set(eventRef, setTimeout(() => {
          typedPushTimeouts.delete(eventRef);
          const current = get(currentView);
          if (current.view === 'push' && current.eventRef === eventRef) {
            replaceView({ view: 'push_unavailable' });
          }
        }, 15_000));
      }
      return;
    }
    const timeout = typedPushTimeouts.get(eventRef);
    if (timeout) clearTimeout(timeout);
    typedPushTimeouts.delete(eventRef);
    if (!connection.capabilities.includes('typed_push')) {
      replaceView({ view: 'push_unavailable' });
      return;
    }
    if (typedPushOpens.has(eventRef)) return;
    typedPushOpens.add(eventRef);
    void resolveTypedPushOpen(eventRef, relayId)
      .finally(() => typedPushOpens.delete(eventRef));
  });


  $effect(() => {
    void visibilityRevision;
    const visible = document.visibilityState === 'visible' && document.hasFocus();
    const target = $currentView.view === 'terminal' && activeAgent && !$securityState.locked
      && activeAgent.server_session_id === 'primary'
      && activeAgent.terminal_id
      && Number.isSafeInteger(activeAgent.generation)
      ? targetRefForAgent(activeAgent)
      : null;
    const relayId = visible && target && activeAgent
      && $connections.get(activeAgent.relay_id)?.status === 'connected'
      ? activeAgent.relay_id
      : '';
    const signature = relayId && target
      ? `${relayId}:${target.pane_id}:${target.terminal_id}:${target.agent_session_id || ''}:${target.generation}`
      : '';
    if (signature === viewedTargetSignature) return;
    if (viewedRelayId) {
      relayStore.sendRaw(viewedRelayId, {
        type: 'push_viewed_pane',
        protocol: RELAY_PROTOCOL_VERSION,
        visible: false,
        unlocked: !$securityState.locked,
      });
    }
    viewedRelayId = relayId;
    viewedTargetSignature = signature;
    if (relayId && target) {
      relayStore.sendRaw(relayId, {
        type: 'push_viewed_pane',
        protocol: RELAY_PROTOCOL_VERSION,
        visible: true,
        unlocked: true,
        target,
      });
    }
  });
  $effect(() => {
    for (const [relayId, connection] of $connections) {
      if (connection.status !== 'connected' || !connection.capabilities.includes('self_update')) continue;
      const identity = `${relayId}:${connection.releaseVersion}:${connection.revision}:${APP_VERSION}`;
      if (automaticUpdateChecks.has(identity)) continue;
      automaticUpdateChecks.add(identity);
      void relayStore.checkRelayUpdate(relayId).catch(() => {
        automaticUpdateChecks.delete(identity);
      });
    }
  });

  $effect(() => {
    for (const [relayId, connection] of $connections) {
      if (connection.status !== 'connected') continue;
      const pending = pendingRelayUpdate(relayId);
      if (!pending || connection.releaseVersion !== pending.version) continue;
      const revision = connection.revision.replace(/-dirty$/, '');
      if (!revision || !pending.revision.startsWith(revision)) continue;
      clearPendingRelayUpdate(relayId);
      relayStore.showToast(`${connection.relay.label} updated to v${pending.version}.`);
      if (relayServesCurrentOrigin(connection.relay.url)) {
        const target = $appUpdates.deployedVersion === pending.version
          ? {
            version: pending.version,
            assets: $appUpdates.deployedAssets,
            build: $appUpdates.deployedBuild || '',
          }
          : null;
        void reloadUpdatedSameOriginApp(pending.version, target);
      }
    }
  });

  $effect(() => {
    for (const connection of $connections.values()) {
      const deployment = connection.appDeploy;
      if (
        connection.status !== 'connected'
        || deployment.state !== 'succeeded'
        || deployment.origin !== location.origin
        || !deployment.target_version
      ) continue;
      // A relay announces its last successful deployment forever; without this
      // guard every store emission would restart the two-minute wait for a
      // stale target the origin will never serve again.
      const identity = `${deployment.target_version}:${deployment.target_revision}`;
      if (awaitedDeployments.has(identity)) continue;
      awaitedDeployments.add(identity);
      const target = $appUpdates.deployedVersion === deployment.target_version
        ? {
          version: deployment.target_version,
          assets: $appUpdates.deployedAssets,
          build: $appUpdates.deployedBuild || '',
        }
        : null;
      void reloadUpdatedSameOriginApp(deployment.target_version, target);
    }
  });

  onMount(() => {
    initializePreferences();
    const releaseSpeech = initializeSpeech();
    initializePush();
    const stopUpdates = initializeAppUpdates();
    const stopSecurity = initializeDeviceSecurity();
    const stopRouter = initializeRouter();
    const stopSelectCopy = initializeSelectCopy();
    const setupLinkNavigation = () => {
      relayStore.importSetupLink(location, !$securityState.locked);
    };
    const serviceWorkerMessage = (event: MessageEvent) => {
      if (event.data?.type === 'herdr_notification_click' && event.data.url) {
        routeNotificationUrl(event.data.url);
      }
    };
    const visibilityChanged = () => { visibilityRevision += 1; };
    document.addEventListener('visibilitychange', visibilityChanged);
    window.addEventListener('focus', visibilityChanged);
    window.addEventListener('blur', visibilityChanged);
    window.addEventListener('hashchange', setupLinkNavigation);
    navigator.serviceWorker?.addEventListener('message', serviceWorkerMessage);
    return () => {
      stopRouter();
      releaseSpeech();
      stopSecurity();
      stopUpdates();
      stopSelectCopy();
      window.removeEventListener('hashchange', setupLinkNavigation);
      navigator.serviceWorker?.removeEventListener('message', serviceWorkerMessage);
      document.removeEventListener('visibilitychange', visibilityChanged);
      window.removeEventListener('focus', visibilityChanged);
      window.removeEventListener('blur', visibilityChanged);
      for (const timeout of typedPushTimeouts.values()) clearTimeout(timeout);
      typedPushTimeouts.clear();
      relayStore.destroy();
    };
  });

  function openAgent(agent: Agent) {
    // hc panes have no acknowledge_pane server-side; sending one would toast
    // a confusing "not supported" on every open.
    if (relayStore.deviceCredential(agent.relay_id)?.role !== 'reader'
      && !String(agent.raw_pane_id || '').startsWith('hc:')) {
      void relayStore.acknowledgePane(agent);
    }
    navigate(agentOpeningView(
      agent,
      get(connections).get(agent.relay_id),
      get(defaultAgentView),
      get(paneAgentViewOverrides),
    ));
  }

  function makeInitialPageHandler(openingRoute: Extract<ViewState, { view: 'history' }>): (page: ConversationPage) => void {
    return (page) => {
      if (!openingRoute.fallbackToTerminalOnInitialUnavailable || page.available) return;
      if (get(currentView) !== openingRoute) return;
      const liveAgent = [...get(agents), ...get(hcAgents)].find((candidate) => candidate.pane_id === openingRoute.paneId);
      if (!liveAgent || !openingRoute.target) return;
      if (!targetRefMatchesAgent(openingRoute.target, liveAgent)) return;
      replaceView({ view: 'terminal', paneId: openingRoute.paneId, target: openingRoute.target });
    };
  }

  function toggle(view: 'settings' | 'launch' | 'activity' | 'workspaces' | 'localhost' | 'hc' | 'agents') {
    if ($currentView.view === view) closeCurrentView();
    else navigate({ view });
  }

  // The tab name is the H1 now; meta carries the demoted context line:
  // project dir and agent kind — skipping whatever the title already shows. The
  // computer follows as its own coloured tag.
  function terminalSecondaryLabel(agent: Agent): string {
    const parts: string[] = [];
    const name = sessionTitle(agent);
    const primary = agent.project || displayName(agent);
    if (primary && name !== primary && !name.startsWith(`${primary} · `)) parts.push(primary);
    if (agent.agent && agent.agent !== primary && agent.agent !== name) parts.push(agent.agent);
    return parts.join(' · ');
  }

  function resolveNotificationTarget(target: NotificationTarget, allAgents: Agent[]): Agent | null {
    const matches = allAgents.filter((agent) => agent.raw_pane_id === target.pane_id);
    if (!matches.length) return null;
    const host = target.host.toLowerCase();
    if (host) {
      const exact = matches.find((agent) => [agent.host, hostLabel(agent), agent.relay_label]
        .some((value) => String(value || '').toLowerCase() === host));
      if (exact) return exact;
    }
    return matches.length === 1 ? matches[0] : null;
  }

  async function resolveTypedPushOpen(eventRef: string, relayId: string): Promise<void> {
    try {
      const result = await relayStore.sendCommand(relayId, { type: 'push_open_ref', event_ref: eventRef });
      const target = parsePushOpenTarget(result.data?.target, relayId);
      if (!target) throw new Error('Invalid notification target');
      const findAgent = () => [...get(agents), ...get(hcAgents)].find(agent =>
        agent.relay_id === relayId && targetRefMatchesAgent(target, agent),
      );
      let agent = findAgent();
      const deadline = Date.now() + 5_000;
      while (!agent && Date.now() < deadline) {
        relayStore.requestAgents();
        await new Promise(resolve => setTimeout(resolve, 100));
        agent = findAgent();
      }
      const current = get(currentView);
      if (current.view !== 'push' || current.eventRef !== eventRef) return;
      if (!agent) {
        replaceView({ view: 'push_unavailable' });
        return;
      }
      replaceView({ view: 'terminal', paneId: agent.pane_id, target });
    } catch {
      const current = get(currentView);
      if (current.view === 'push' && current.eventRef === eventRef) {
        replaceView({ view: 'push_unavailable' });
      }
    }
  }


  async function notifyBlockedAgent(agent: Agent) {
    if (!notificationsEnabled()) return;
    if (document.visibilityState === 'visible' && document.hasFocus()) return;
    const connection = $connections.get(agent.relay_id);
    if (pushOptedIn() && connection && ['sent', 'subscribed'].includes(connection.pushStatus)) return;
    const kind = attentionKind(agent);
    const target = {
      host: String(agent.host || hostLabel(agent)),
      pane_id: agent.raw_pane_id,
      notification_id: String(agent.event_id || `herdr-${hostLabel(agent)}-${agent.raw_pane_id}`),
    };
    const open = { ...target, action: '', index: null, total: null } as NotificationTarget;
    const title = kind === 'approval'
      ? `${displayName(agent)} blocked`
      : kind === 'question'
        ? `${displayName(agent)} needs answers`
        : `${displayName(agent)} needs inspection`;
    const fallback = kind === 'approval'
      ? `${agent.agent || 'Agent'} needs approval`
      : kind === 'question'
        ? `${agent.agent || 'Agent'} needs an answer`
        : `${agent.agent || 'Agent'} needs inspection`;
    await showPageNotification(title, {
      body: approvalPromptPreview(agent) || fallback,
      tag: `herdr-${target.host}-${target.pane_id}`,
      renotify: true,
      icon: 'icons/icon-192.png',
      badge: 'icons/notification-badge.png',
      actions: [],
      data: {
        url: viewUrl({ view: 'notification', target: open }),
        action_urls: {},
      },
    });
  }
</script>

<div class="app-shell">
  <header
    class="app-header"
    class:home-header={$currentView.view === 'agents'}
    data-app-assets={APP_ASSET_VERSION}
    data-app-build={APP_BUILD_ID}
  >
    <div class="header-row header-row-top">
    {#if $currentView.view !== 'agents'}
      <Button class="header-back" variant="ghost" size="icon" aria-label="Back" onclick={closeCurrentView}>
        <svg class="back-symbol" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
          <path d="m15 18-6-6 6-6"></path>
        </svg>
      </Button>
    {/if}
    <span
      class={`status-dot status-${headerIndicator.tone}`}
      class:hc-pane-dot={Boolean(activeAgent?.raw_pane_id?.startsWith('hc:'))}
      class:hollow={headerIndicator.hollow}
      role="img"
      aria-label={headerIndicator.label}
    ></span>
    <div class="header-title">
      <div class="header-brand">
        {#if headerTitle === 'herdr'}<span class:hc-brand={$currentView.view === 'hc'}><BrandLogo size={20} /></span>{/if}<h1>{#if activeAgent && !activeReadOnly}<button
          type="button"
          class="header-rename"
          title="Rename"
          onclick={() => openManage(true)}
        >{headerTitle}<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4"></path></svg></button>{:else}{headerTitle}{/if}</h1>
        {#if activeAgent?.raw_pane_id?.startsWith('hc:')}<span class="hc-pane-badge" title="Herdr App terminal">▣</span>{/if}
      </div>
      {#if headerMachine}
        <span class="header-meta">{headerMeta} <span class={`machine-tag machine-tone-${headerMachine.tone}`}>@{headerMachine.label}</span></span>
      {/if}
    </div>
    {#if $currentView.view === 'agents'}<span class="agent-count">{connected}/{$relays.length} relays{#if $agents.length} · {$agents.length}{/if}</span>{/if}
    </div>
    <div class="header-row header-row-actions">
    <nav aria-label="Application">
      <Button class="global-jump-button" variant="ghost" size="icon" aria-label="Search all agents" title="Search all agents" onclick={() => { jumpOpen = true; }}>
        <svg class="header-symbol" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false">
          <circle cx="11" cy="11" r="6"></circle><path d="m16 16 4 4"></path>
        </svg>
      </Button>
      {#if $currentView.view === 'terminal'}
        <Button
          class="header-pin"
          variant="ghost"
          size="icon"
          aria-label={activePinned ? 'Unpin session' : 'Pin session'}
          aria-pressed={activePinned}
          title={activePinned ? 'Unpin from top of agent list' : 'Pin to top of agent list'}
          disabled={!activeAgent}
          onclick={() => { if (activeAgent) togglePinnedConversation(activeAgent.pane_id); }}
        >
          <svg class="header-symbol" viewBox="0 0 24 24" fill={activePinned ? 'currentColor' : 'none'} stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
            <path d="M12 17v5M9 4h6l1 7 3 3H5l3-3z"></path>
          </svg>
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Find in terminal"
          title="Find in terminal"
          disabled={!activeAgent}
          onclick={() => terminalView?.openFind()}
        >
          <svg class="header-symbol" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false">
            <circle cx="11" cy="11" r="6"></circle><path d="m16 16 4 4"></path>
          </svg>
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Conversation history"
          disabled={!conversationHistoryAvailable || !activeAgent}
          title={conversationHistoryAvailable ? 'Conversation history' : 'Conversation history is unavailable for this agent'}
          onclick={() => { if (activeAgent) replaceView({ view: 'history', paneId: activeAgent.pane_id, target: targetRefForAgent(activeAgent) || undefined }); }}
        >
          <svg class="header-symbol" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
            <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z"></path>
            <path d="M4 5.5v15M8 7h8M8 11h6"></path>
          </svg>
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Inspect workspace"
          disabled={!workspaceInspectionAvailable}
          title={workspaceInspectionAvailable ? 'Inspect workspace files and Git changes' : 'Workspace inspection is unavailable'}
          onclick={() => { workspaceOpen = true; }}
        >
          <svg class="header-symbol" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
            <path d="M3 5.5h7l2 2h9v11H3z"></path>
          </svg>
        </Button>
        <Button variant="ghost" size="icon" aria-label="Manage agent" disabled={!activeAgent} onclick={() => openManage(false)}>•••</Button>
      {:else if $currentView.view === 'history'}
        <Button
          variant="ghost"
          size="icon"
          aria-label="Terminal view"
          title="Terminal view"
          disabled={!activeAgent}
          onclick={() => { if (activeAgent) replaceView({ view: 'terminal', paneId: activeAgent.pane_id, target: targetRefForAgent(activeAgent) || undefined }); }}
        >
          <svg class="header-symbol" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
            <rect x="3" y="4" width="18" height="16" rx="2"></rect>
            <path d="m7 9 3 3-3 3M12 15h5"></path>
          </svg>
        </Button>
        <Button variant="ghost" size="icon" aria-label="Manage agent" disabled={!activeAgent} onclick={() => openManage(false)}>•••</Button>
      {:else}
        <Button variant="ghost" size="icon" aria-label="Manage workspaces" title="Manage workspaces" onclick={() => toggle('workspaces')}>
          <svg class="header-symbol" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
            <path d="M3 5.5h7l2 2h9v11H3z"></path>
            <path d="M8 13h8M12 9v8"></path>
          </svg>
        </Button>
        <Button variant="ghost" size="icon" aria-label="Start agent" onclick={toggleLaunch}>＋</Button>
        <Button variant="ghost" size="icon" aria-label="Activity history" onclick={() => toggle('activity')}>
          <svg class="header-symbol" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9"></circle>
            <path d="M12 7v5l3 2"></path>
          </svg>
        </Button>
        {#if $localhostEnabled}
        <Button variant="ghost" size="icon" aria-label="Browse localhost services" title="Browse localhost services on a connected computer" onclick={() => toggle('localhost')}>
          <svg class="header-symbol" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9"></circle>
            <path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18"></path>
          </svg>
        </Button>
        {/if}
        {#if hcAvailable}
        <Button
          class="view-toggle"
          variant="ghost"
          size="icon"
          aria-label={$currentView.view === 'hc' ? 'Herdr App view — tap for legacy Herdr view' : 'Legacy Herdr view — tap for Herdr App view'}
          title={$currentView.view === 'hc' ? 'Herdr App view — tap for legacy Herdr view' : 'Legacy Herdr view — tap for Herdr App view'}
          aria-pressed={$currentView.view === 'hc'}
          onclick={toggleListSource}
        >{$currentView.view === 'hc' ? '▣' : '⌘'}</Button>
        {/if}
      {/if}
      <span class="nav-button-shell">
        <Button
          variant="ghost"
          size="icon"
          aria-label={settingsLabel}
          onclick={() => toggle('settings')}
        >⚙</Button>
        {#if updateAvailable}<span class="nav-update-badge" aria-hidden="true"></span>{/if}
      </span>
    </nav>
    </div>
  </header>

  {#if $currentView.view === 'localhost'}
    <LocalhostView relayId={$currentView.relayId || ''} />
  {/if}

  {#if $currentView.view === 'hc'}
    <HcView connections={$connections} relays={$relays} onopen={openAgent} bind:disclosure={hcDisclosure} />
  {:else if $currentView.view === 'settings'}
    <SettingsView {readOnlyRelayIds} />
  {:else if $currentView.view === 'workspaces'}
    <WorkspaceManager {readOnlyRelayIds} />
  {:else if $currentView.view === 'launch'}
    <LaunchView
      relayId={$currentView.relayId}
      workspaceId={$currentView.workspaceId}
      cwd={$currentView.cwd}
      hc={$currentView.hc}
      {readOnlyRelayIds}
    />
  {:else if $currentView.view === 'activity'}
    <ActivityView />
  {:else if $currentView.view === 'activity_detail'}
    <ActivityDetail key={$currentView.key} />
  {:else if $currentView.view === 'history' && activeAgent}
    {@const openingRoute = $currentView}
    {#key openingRoute}
      {#if conversationHistoryComponent}
        {@const HistoryComponent = conversationHistoryComponent}
        <HistoryComponent
          agent={activeAgent}
          readOnly={activeReadOnly}
          onInitialPage={openingRoute.fallbackToTerminalOnInitialUnavailable
            ? makeInitialPageHandler(openingRoute)
            : undefined}
        />
      {:else if conversationHistoryLoadError}
        <main class="page terminal-loading" aria-label="Conversation history failed to load">
          <p role="alert">Conversation history could not be loaded. Reload the app to try again.</p>
        </main>
      {:else}
        <main class="page terminal-loading" aria-label="Opening conversation history">
          <p role="status">Opening conversation history…</p>
        </main>
      {/if}
    {/key}
  {:else if $currentView.view === 'history'}
    <main class="page terminal-loading" aria-label="Conversation history unavailable">
      <p role="alert">This agent is not available.</p>
      <Button onclick={() => replaceView({ view: 'agents' })}>Back to agents</Button>
    </main>
  {:else if $currentView.view === 'terminal' && activeAgent && activeConnection?.status === 'connected' && !activeAgent.raw_pane_id?.startsWith('hc:') && activeConnection.inventory.state !== 'ready' && !$frames.has(activeAgent.pane_id)}
    <main class="page terminal-loading" aria-label="Agent inventory unavailable">
      <p role="alert">{activeConnection.inventory.message || 'This computer’s Herdr agent inventory is not ready.'}</p>
      <Button onclick={() => replaceView({ view: 'agents' })}>Back to agents</Button>
    </main>
  {:else if $currentView.view === 'terminal' && activeAgent}
    {#key activeAgent.pane_id}
      <div class="terminal-layout">
        <AgentRail agents={$agents} active={activeAgent} onopen={openAgent} onjump={() => { jumpOpen = true; }} />
        <TerminalView bind:this={terminalView} agent={activeAgent} allAgents={$agents} frame={$frames.get(activeAgent.pane_id)} responding={$responding} readOnly={activeReadOnly} />
      </div>
    {/key}
  {:else if $currentView.view === 'terminal'}
    <main class="page terminal-loading" aria-label={terminalUnavailable ? 'Agent unavailable' : 'Opening agent'}>
      {#if terminalUnavailable}
        <p role="alert">This agent is not available yet.</p>
        <Button onclick={() => replaceView({ view: 'agents' })}>Back to agents</Button>
      {:else}
        <p role="status">Opening agent…</p>
      {/if}
    </main>
  {:else if $currentView.view === 'push_unavailable'}
    <main class="page terminal-loading" aria-label="Notification unavailable">
      <p role="alert">This notification is stale, ambiguous, or no longer available. No action was taken.</p>
      <Button onclick={() => replaceView({ view: 'agents' })}>Back to agents</Button>
    </main>
  {:else if $currentView.view === 'push'}
    <main class="page terminal-loading" aria-label="Opening notification">
      <p role="status">Unlocking and validating the exact notification target…</p>
    </main>
  {:else}
    <AgentList bind:workspaceDisclosure agents={$agents} workspaces={$workspaces} relays={$relays} connections={$connections} responding={$responding} onopen={openAgent} />
  {/if}
</div>

<UpdateProgressDialog {readOnlyRelayIds} />
<ManageDialog bind:open={manageOpen} agent={activeAgent} readOnly={activeReadOnly} renameFirst={manageRename} />
<GlobalJump bind:open={jumpOpen} agents={[...$agents, ...$hcAgents]} onselect={openAgent} />
<WorkspaceInspector bind:open={workspaceOpen} agent={activeAgent} />
<LockScreen />
<Toast />
