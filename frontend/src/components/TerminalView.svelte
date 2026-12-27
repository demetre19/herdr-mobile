<script lang="ts">
  import { onDestroy, onMount, tick, untrack } from 'svelte';
  import AttachmentProgress from '$components/AttachmentProgress.svelte';
  import Button from '$components/ui/Button.svelte';
  import QuestionForm from '$components/QuestionForm.svelte';
  import {
    MAX_PANE_SIZE_COLUMNS,
    MAX_PANE_SIZE_ROWS,
    MIN_PANE_SIZE_COLUMNS,
    MIN_PANE_SIZE_ROWS,
    paneLeaseRenewalAllowed,
  } from '$lib/config';
  import {
    agentNeedsInspection,
    agentNeedsResponse,
    attentionKind,
    approvalButtonTone,
    approvalOptions,
    questionInteraction,
    sortedAgents,
  } from '$lib/agents';
  import { clearPromptDraft, loadPromptDraft, savePromptDraft } from '$lib/prompt-drafts';
  import { inputTrace } from '$lib/input-trace';

  import {
    findTerminalText,
    terminalMatchFragments,
    terminalRowForOffset,
    terminalRowOffsets,
    terminalSearchText,
  } from '$lib/terminal-find';
  import {
    dictationState,
    dictationSupported,
    startDictation,
    stopDictation,
  } from '$lib/dictation';
  import {
    armSpeechKeepalive,
    releaseSpeechKeepalive,
    speak,
    speechEnabled,
    speechEngine,
    speechLanguage,
    speechLanguageLabel,
    speechState,
    stopSpeech,
  } from '$lib/speech';
  import { interfaceSize, terminalHeightLease, theme } from '$lib/preferences';
  import { cachedPaneSize, storePaneSize, stabilizePaneSize } from '$lib/pane-size-cache';
  import { agentChords } from '$lib/agent-chords';
  import { hasConversationHistory } from '$lib/agent-view';
  import { replaceView } from '$lib/router';
  import { targetRefForAgent, targetRefMatchesAgent } from '$lib/resource-id';
  import { securityState } from '$lib/security';
  import { relayStore } from '$lib/store';
  import {
    latestCompletedResponse,
    stripAnsi,
    TERMINAL_SEPARATOR_TOKEN,
    renderTerminalContent,
  } from '$lib/terminal';
  import { detectTerminalMenu, terminalTextInputMode } from '$lib/terminal-menu';
  import type { AttachmentBatchController, AttachmentBatchSnapshot, AttachmentRef } from '$lib/attachments';
  import type {
    Agent,
    SlashCommand,
    SlashCommandCatalog,
    TerminalFrame,
  } from '$lib/types';
  import type { RenderedTerminalRow } from '$lib/terminal';
  import { collapseHoles, mergeScrollback } from '$lib/scrollback';
  import { ConversationHistoryController, type ConversationHistoryControllerState } from '$lib/conversation-history';
  import { historyAnsi, historyCut, type HistoryCut } from '$lib/terminal-history';
  import { mountTerminalWakeLock } from '$lib/wake-lock';

  const connections = relayStore.connections;

  let {
    agent,
    allAgents,
    frame,
    responding,
    readOnly = false,
  }: {
    agent: Agent;
    allAgents: Agent[];
    frame?: TerminalFrame;
    responding: Set<string>;
    readOnly?: boolean;
  } = $props();



  interface QueuedKeyCommand {
    /** 'keys' → send_keys, 'input' → send_input (typed text/semantic keys), 'text' → send_text (raw bytes). */
    kind?: 'keys' | 'input' | 'text';
    keys?: string[];
    text?: string;
    label: string;
    /** Key-row button to flash while this command is in flight. */
    flashId?: string;
    resolve: (sent: boolean) => void;
  }
  let terminalElement = $state<HTMLDivElement>(null!);
  let cellMeasureElement = $state<HTMLSpanElement>(null!);
  let boldCellMeasureElement = $state<HTMLSpanElement>(null!);
  let fileInput = $state<HTMLInputElement>(null!);
  let imageInput = $state<HTMLInputElement>(null!);
  let modifierInputElement = $state<HTMLInputElement>(null!);
  let findInputElement = $state<HTMLInputElement>(null!);
  let composerElement = $state<HTMLTextAreaElement>(null!);
  let transcriptElement = $state<HTMLTextAreaElement>(null!);
  let responseElement = $state<HTMLTextAreaElement>(null!);
  let agentResponsePreviewElement = $state<HTMLTextAreaElement>(null!);
  let directInputElement = $state<HTMLTextAreaElement>(null!);
  let copiedAgentResponseText = $state('');
  let composer = $state(untrack(() => loadPromptDraft(agent)));
  let composerFocused = $state(false);
  let sendingPrompt = $state(false);
  // Never handed to savePromptDraft: a no-echo prompt answer must not be
  // written to this phone's storage.
  let secretValue = $state('');
  let sendingSecret = $state(false);
  // Composer text as it stood when a no-echo prompt was first recognized, and
  // whether the user has changed it since. Recognition is a heuristic, so it
  // pauses persistence instead of deleting a draft the prompt did not author.
  let noEchoDraftBaseline: string | null = null;
  let noEchoDraftTainted = false;
  let draftPersistenceWarning = $state('');
  // Dictation: the draft before the mic started is kept so interim fragments
  // render appended to it without committing until recognition finalizes.
  let dictationBase = $state('');
  // Android still fires click after a long-press contextmenu — the release
  // would toggle dictation on while copying the trace (composer goes
  // readonly+inputmode=none, keyboard dies, dictated text stomps typing).
  let suppressDictationClick = false;
  let composerComposing = false;
  let resizeAfterComposition = false;
  let historyTruncated = $state(false);
  // Pre-resize frame kept only to suppress display of transient frames while
  // the agent repaints at the new width.
  // Raw state: the effect compares frame identity, which a deep proxy breaks.
  let resizeFrameBaseline = $state.raw<TerminalFrame | undefined>(undefined);
  // The relay flags frames while a pane repaints at a new size. Suppressing
  // them keeps a half-drawn screen off the phone, but a shared session whose
  // desktop client keeps fighting the leased size can flag every frame, so the
  // wait is bounded: a stale screen is worse than a transient one.
  let resizeWaitExpired = $state(false);
  let resizeWaitTimer: ReturnType<typeof setTimeout> | null = null;
  let displayed = $state('');
  let renderedHtml = $state('');
  let renderedRows = $state.raw<RenderedTerminalRow[]>([]);
  let virtualRows = $state<{ index: number; html: string }[]>([]);
  let virtualTopHeight = $state(0);
  let virtualBottomHeight = $state(0);
  let virtualStart = 0;
  let virtualEnd = 0;
  // Fixed-grid scrollback: every row is exactly rowHeightPx tall and occupies
  // a permanent slot — scrollbackBase + localIndex is a global coordinate
  // that never renumbers while the row is retained. Scroll position is a row
  // index × height, so new frames only update row content and grow the
  // bottom spacer: neither can displace what the reader is looking at.
  let scrollbackBase = 0;
  // Leading rows kept from before the program cleared its terminal.
  let archivedRows = 0;
  // Of those, the ones drawn from the recorded transcript. They sit on top of
  // everything the terminal itself has shown.
  let transcriptRows = 0;
  let rowHeightPx = 17.4;
  // Client-side cap; rows the relay cropped stay readable well past the
  // relay's own truncation boundary.
  const LOCAL_SCROLLBACK_MAX = 5_000;
  const TRANSCRIPT_ROWS_MAX = 25_000;
  // Unwrapped prose is unreadable in wide view; the agent wraps it as well.
  const WIDE_TRANSCRIPT_COLUMNS = 160;
  let virtualStickToBottom = true;
  let virtualScrollResetPending = false;
  let virtualScrollTop = 0;
  let virtualScrollHeight = 0;
  let virtualClientHeight = 0;
  // Finger drags emit a scroll event per sub-pixel step, and classifying each
  // event alone (scrollTop < virtualScrollTop - 1) needs a >1px drop inside
  // ONE event — a slow drag never dropped the pin and the atBottom branch
  // slammed the view back every step. Accumulate upward travel across
  // events; a downward move resets the counter.
  let scrollUpAccum = 0;
  let lastFormat = '';
  let lastContent = '';
  let lastPreserveLayout = false;
  let lastPreserveLineEnds = false;
  let lastWrapColumns = 0;
  let jumpVisible = $state(false);
  // The action buttons float over the first terminal rows. While the reader
  // moves through history they step aside, and return once the scroll rests.
  let readingScroll = $state(false);
  let readingScrollTimer: ReturnType<typeof setTimeout> | undefined;
  const READING_SCROLL_REST_MS = 900;
  let arrowsOpen = $state(false);
  let fkeysOpen = $state(false);
  // Arrow pad: the ↔ button is a gesture pad — press-drag locks a direction
  // and sends that arrow; holding repeats it every 200ms (standard on-screen
  // key-repeat cadence) until release. A tap (or keyboard activation) still
  // opens the four-arrow popup, whose buttons share the same hold-repeat.
  type ArrowDirection = 'up' | 'down' | 'left' | 'right';
  const ARROW_PAD_SLOP_PX = 12;
  const ARROW_REPEAT_MS = 100;
  const ARROW_KEY_LABELS: Record<ArrowDirection, { key: string; label: string }> = {
    up: { key: 'Up', label: 'Up' },
    down: { key: 'Down', label: 'Down' },
    left: { key: 'Left', label: 'Left' },
    right: { key: 'Right', label: 'Right' },
  };
  let arrowPadDir = $state<ArrowDirection | null>(null);
  let arrowPadPointer = 0;
  let arrowPadX = 0;
  let arrowPadY = 0;
  let arrowPadSuppressClick = false;
  let arrowRepeatTimer: ReturnType<typeof setInterval> | undefined;
  let findOpen = $state(false);
  // Wide view: lease the pane at the relay's 240-column cap so ASCII diagrams
  // and wide tables render unwrapped; the terminal scrolls horizontally.
  let wideView = $state(false);
  let findQuery = $state('');
  let activeFindIndex = $state(-1);
  let ctrlArmed = $state(false);
  let shiftArmed = $state(false);
  let altArmed = $state(false);
  // Direct typing mode: a hidden capture field forwards keystrokes straight to
  // the pane (send_input/send_keys/send_text) instead of the buffered composer.
  let directInput = $state(false);
  let directComposing = false;
  let directBackspaceAt = 0;
  let keyFlashId = $state('');
  let keyFlashError = $state(false);
  let keyRequestSending = $state(false);
  let sendingFilter = $state(false);
  const keySending = $derived(keyRequestSending || sendingFilter);
  let uploadStatus = $state('');
  let uploadError = $state(false);
  let uploadingAttachment = $state(false);
  let attachmentController = $state<AttachmentBatchController | null>(null);
  let attachmentSnapshot = $state<AttachmentBatchSnapshot | null>(null);
  let attachmentUnsubscribe: (() => void) | null = null;
  let attachmentCancelRequested = false;
  let copyingAgentResponse = $state(false);
  let paneSizeLeaseError = $state('');
  let requestedPaneId = '';
  const historyAvailable = $derived(hasConversationHistory(agent, $connections.get(agent.relay_id)));
  let transcript = $state.raw<ConversationHistoryControllerState | null>(null);
  let transcriptController: ConversationHistoryController | null = null;
  let transcriptCut: HistoryCut | null = null;
  const transcriptStatus = $derived.by(() => {
    if (transcript?.error) return transcript.error.message;
    if (transcript && !transcript.available) return transcript.reason;
    if (transcript?.beginningReached) return 'Start of the conversation';
    if (transcript && transcript.requestPhase !== 'idle') return 'Loading earlier conversation…';
    return '';
  });
  let slashCatalog = $state<SlashCommandCatalog>({ commands: [], truncated: false });
  let slashCatalogLoading = $state(true);
  let slashCatalogUnavailable = $state(false);
  let slashCatalogRequest = 0;
  let slashCatalogTarget = '';
  const slashCatalogIdentity = $derived(JSON.stringify([
    agent.relay_id, agent.server_session_id, agent.raw_pane_id,
    agent.terminal_id, agent.generation, agent.agent_session_id, agent.agent, agent.cwd,
  ]));
  let activeSlashIndex = $state(0);
  let dismissedSlashQuery = $state<string | null>(null);
  let dismissedMenuSignature = $state('');
  const CELL_MEASURE_TEXT = '0000000000';
  const PANE_SIZE_LEASE_REFRESH_MS = 10_000;
  const PANE_REALTIME_RESYNC_MS = 15_000;
  const MAX_VISIBLE_SLASH_COMMANDS = 200;
  // One relay poll of slack over its own three-second settling window.
  const PANE_RESIZE_WAIT_MAX_MS = 4_000;
  // Herdr's key parser covers f1..f24; the pad exposes the range phones need.
  const FUNCTION_KEYS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  const RESPONSE_COPY_AGENT_IDS = new Set([
    'hermes', 'hermesagent',
    'claude', 'claudecode', 'codex', 'openaicodex', 'kimi', 'kimicode',
    'omp', 'ohmypi', 'pi', 'picodingagent', 'qoder', 'qodercli',
  ]);
  function responseCopyProfileSupported(agentName: unknown): boolean {
    const normalized = String(agentName || '').trim().toLocaleLowerCase().replace(/\s+/g, '').replace(/-/g, '');
    return RESPONSE_COPY_AGENT_IDS.has(normalized);
  }
  let componentMounted = false;
  let leaseGeneration = 0;
  let leaseInFlight = false;
  let leaseTarget: Agent | null = null;
  // The first confirmed lease of a mount must always fetch the pane's live
  // screen: with a seeded cache the lease usually applies "unchanged", and for
  // lease-capable relays nothing else performs the initial read — skipping it
  // left the terminal stuck on 'Loading…'.
  let leaseReadDone = false;
  // Seeded from the global cache: the phone's width never changes, so every
  // pane leases the same size. This engages the wrapping layout on the first
  // paint instead of after a measure → lease → settle round trip; the
  // background lease below still confirms it.
  const cachedPaneLease = cachedPaneSize();
  let lastLeasedColumns = $state(cachedPaneLease.columns);
  let lastLeasedRows = cachedPaneLease.rows;
  let measuredCellWidth = $state(0);
  let queuedLease: { columns: number; rows: number; force: boolean } | null = null;
  // Set when the page goes hidden; renewals continue within the grace so a
  // desktop browser that reports occluded windows as hidden does not lapse
  // the lease on every app switch.
  let hiddenAt = 0;
  // A locked app is showing this pane to nobody who has verified, so it counts
  // as hidden for reads and watches. The connection now survives the lock, so
  // without this the terminal would keep streaming behind the unlock screen.
  const paneVisible = () => document.visibilityState === 'visible' && !$securityState.locked;
  // The lease needs its own gate: being locked is not the same as being
  // briefly hidden. The grace window below exists so an app switch does not
  // resize the computer's pane, but an unverified holder must not keep it
  // narrowed at all, so a lock skips the grace instead of entering it. The
  // relay's TTL hands the size back if the lock outlasts it.
  const paneLeaseAllowed = () => !$securityState.locked
    && paneLeaseRenewalAllowed(document.visibilityState === 'visible', hiddenAt, Date.now());
  // A lock flip changes what "visible" means for this pane, and no visibility
  // event comes with it, so the pane handler is called directly.
  let paneVisibilityChanged: (() => void) | null = null;
  let paneLocked = false;
  const keyQueue: QueuedKeyCommand[] = [];
  let keyFlashTimer: ReturnType<typeof setTimeout> | undefined;
  let keyReadTimer: ReturnType<typeof setTimeout> | undefined;

  const responsePending = $derived(agentNeedsResponse(agent));
  const approvalMode = $derived(responsePending && attentionKind(agent) === 'approval');
  const inspectionMode = $derived(agentNeedsInspection(agent));
  const interaction = $derived(questionInteraction(agent));
  const questionMode = $derived(Boolean(!readOnly && responsePending && attentionKind(agent) === 'question' && interaction));
  const resizeSessionActive = $derived(
    Boolean(!readOnly && $connections.get(agent.relay_id)?.capabilities.includes('pane_size_lease')),
  );
  // There is no wrapping regime anymore: every row renders at exactly one
  // line height and overflow scrolls horizontally, which is what makes the
  // scroll position a pure row index — see scrollbackBase below.
  const options = $derived(approvalOptions(agent));
  const nextBlocked = $derived(sortedAgents(allAgents.filter((item) => agentNeedsResponse(item) && item.pane_id !== agent.pane_id))[0]);
  const slashQuery = $derived(composer.startsWith('/') && !/\s/.test(composer) ? composer.slice(1).toLocaleLowerCase() : null);
  const matchingSlashCommands = $derived.by(() => {
    if (slashQuery === null) return [];
    if (!slashQuery) return slashCatalog.commands;
    return slashCatalog.commands.filter((entry) => entry.command.slice(1).toLocaleLowerCase().startsWith(slashQuery));
  });
  const filteredSlashCommands = $derived(matchingSlashCommands.slice(0, MAX_VISIBLE_SLASH_COMMANDS));
  const slashMatchesHidden = $derived(matchingSlashCommands.length > filteredSlashCommands.length);
  const effectiveSlashIndex = $derived(filteredSlashCommands.length
    ? Math.min(activeSlashIndex, filteredSlashCommands.length - 1)
    : -1);
  const terminalPlainText = $derived(
    stripAnsi(displayed)
      .replaceAll(TERMINAL_SEPARATOR_TOKEN, '────────'),
  );
  const terminalTextMode = $derived.by(() => {
    const mode = terminalTextInputMode(terminalPlainText);
    if (mode === 'filter' || inspectionMode) return mode;
    return null;
  });
  const inputLocked = $derived(readOnly || responsePending || inspectionMode || terminalTextMode === 'filter');
  const composerLocked = $derived(readOnly || responsePending || (inspectionMode && !terminalTextMode));
  const slashMenuOpen = $derived(!inputLocked
    && !questionMode
    && slashQuery !== null
    && dismissedSlashQuery !== composer);
  // The relay recognizes the prompt; that recognition is what opens the masked
  // input, even while the generic composer stays locked for inspection.
  const noEchoActive = $derived(Boolean(frame?.paneId === agent.pane_id && frame?.noEcho));
  const noEchoPrompt = $derived(noEchoActive ? frame?.noEchoPrompt || 'Password:' : '');
  const secretInputSupported = $derived(
    Boolean($connections.get(agent.relay_id)?.capabilities.includes('secret_input')),
  );
  const secretMode = $derived(!readOnly && noEchoActive && secretInputSupported);
  const terminalMenu = $derived(detectTerminalMenu(terminalPlainText));
  const visibleTerminalMenu = $derived(
    !approvalMode
    && !questionMode
    && terminalMenu
    && terminalMenu.signature !== dismissedMenuSignature
      ? terminalMenu
      : null,
  );
  const terminalFindCorpus = $derived.by(() => ({
    text: terminalSearchText(renderedRows),
    offsets: terminalRowOffsets(renderedRows),
  }));
  const terminalFind = $derived(findTerminalText(terminalFindCorpus.text, findQuery.trim()));
  const agentResponseCopySupported = $derived.by(() => {
    const connection = $connections.get(agent.relay_id);
    return Boolean(
      connection?.capabilities.includes('agent_response_copy')
      && responseCopyProfileSupported(agent.agent),
    );
  });
  const relaySpeechLanguages = $derived($connections.get(agent.relay_id)?.speechLanguages ?? []);
  const terminalCopyText = $derived(latestCompletedResponse(frame?.content || ''));
  const terminalContentStyle = $derived.by(() => {
    // Every width is emitted in px of the measured probe cell, never in ch:
    // Safari's Core Text port resolves 1ch against different font metrics
    // than the rendered glyph advance. The row height is emitted in px for
    // the same reason — scrollTop math is rowHeightPx × index, so the CSS
    // must render that exact height, not an independently-rounded em.
    const styles = [`--terminal-row-h: ${rowHeightPx}px`];
    if (measuredCellWidth > 0) {
      styles.push(`--terminal-cell-width: ${measuredCellWidth.toFixed(4)}px`);
      if (wideView) styles.push(`--terminal-wide-width: ${MAX_PANE_SIZE_COLUMNS * measuredCellWidth}px`);
    }
    return styles.join(';');
  });

  const NOT_PERSISTED_AT_HIDDEN_PROMPT =
    'Not saved on this phone: typed while the terminal was hiding its input.';

  $effect(() => {
    if (noEchoActive) {
      // Persistence pauses so nothing typed at a hidden prompt reaches storage.
      // The stored draft stays: it predates the prompt, and recognition is a
      // heuristic that must not be able to destroy the user's own text.
      if (noEchoDraftBaseline === null) noEchoDraftBaseline = composer;
      if (composer !== noEchoDraftBaseline) noEchoDraftTainted = true;
      draftPersistenceWarning = noEchoDraftTainted ? NOT_PERSISTED_AT_HIDDEN_PROMPT : '';
      return;
    }
    noEchoDraftBaseline = null;
    if (!composer) noEchoDraftTainted = false;
    if (noEchoDraftTainted) {
      // Authored while the prompt was up: it may be the secret in the wrong
      // field, so it stays in memory until the composer is cleared or sent.
      draftPersistenceWarning = NOT_PERSISTED_AT_HIDDEN_PROMPT;
      return;
    }
    const result = savePromptDraft(agent, composer);
    draftPersistenceWarning = result === 'too-large'
      ? 'This draft is too large to persist; it survives pane switches but not closing the app.'
      : result === 'unavailable'
        ? 'Draft persistence is unavailable; keep this page open.'
        : '';
  });

  $effect(() => {
    if (secretMode) return;
    untrack(() => { secretValue = ''; });
  });

  $effect(() => {
    const count = terminalFind.matches.length;
    const query = findQuery.trim();
    untrack(() => {
      if (!query || !count) {
        activeFindIndex = -1;
        return;
      }
      if (activeFindIndex < 0 || activeFindIndex >= count) activeFindIndex = 0;
    });
  });

  $effect(() => {
    const highlightState = [
      findOpen,
      findQuery,
      activeFindIndex,
      virtualRows,
      terminalFind.matches.length,
    ];
    void highlightState;
    void tick().then(applyTerminalFindHighlights);
  });

  // The ANSI palette follows the theme's terminal scheme, so a theme change
  // must repaint the cached frame rather than wait for the next output.
  $effect(() => {
    void $theme;
    untrack(() => {
      if (!lastContent) return;
      const next = frame;
      if (!next || next.paneId !== agent.pane_id) return;
      lastContent = '';
      void applyFrame(next, lastPreserveLayout, lastPreserveLineEnds);
    });
  });

  $effect(() => {
    const next = frame;
    // Rendering is untracked below; mode changes must still invalidate the
    // cached frame even when the relay has no new output to send.
    void wideView;
    const matchingFrame = next?.paneId === agent.pane_id ? next : undefined;
    const preserve = true;
    const preserveLineEnds = !resizeSessionActive && !readOnly;
    // A frame read while the agent repaints at a new width is transient. Keep
    // the phone's last stable frame painted until the new stable frame lands,
    // but never past the deadline: a relay that keeps flagging frames would
    // otherwise freeze this pane on a screen that is minutes old.
    const waitingForResizedFrame = resizeSessionActive
      && !paneSizeLeaseError
      && !resizeWaitExpired
      && (lastLeasedColumns === 0
        || (Boolean(resizeFrameBaseline)
          && (next === resizeFrameBaseline || next?.resizeSettling === true)));
    const cachedFrame = waitingForResizedFrame
      && matchingFrame
      && matchingFrame.resizeSettling !== true
      && (!resizeFrameBaseline || matchingFrame === resizeFrameBaseline)
        ? matchingFrame
        : undefined;
    if (waitingForResizedFrame) {
      if (cachedFrame) {
        historyTruncated = Boolean(cachedFrame.truncated);
        untrack(() => { void applyFrame(cachedFrame, preserve, preserveLineEnds) });
        return;
      }
      if (renderedRows.length) return;
    }
    if (!matchingFrame || waitingForResizedFrame) {
      untrack(() => {
        // Once anything has painted, a transient gap never blanks the pane:
        // background tab spawns and lease renegotiations swap the frame out
        // for a beat, and replacing real output with a placeholder is what
        // read as flicker and ate the reader's scroll position.
        if (renderedRows.length) return;
        const message = waitingForResizedFrame ? 'Resizing terminal…' : 'Loading…';
        const rendered = renderTerminalContent(message, 'plain');
        displayed = rendered.display;
        renderedHtml = rendered.html;
        renderedRows = rendered.rows;
        scrollbackBase = 0;
        archivedRows = 0;
        transcriptRows = 0;
        renderWindowAt(Number.POSITIVE_INFINITY, true);
        lastFormat = '';
        lastContent = '';
        jumpVisible = false;
      });
      return;
    }
    historyTruncated = Boolean(matchingFrame.truncated);
    untrack(() => { void applyFrame(matchingFrame, preserve, preserveLineEnds) });
  });

  $effect(() => {
    const paneId = agent.pane_id;
    const connected = $connections.get(agent.relay_id)?.status === 'connected';
    if (!connected) {
      requestedPaneId = '';
      return;
    }
    if (resizeSessionActive && !paneSizeLeaseError) return;
    if (paneId === requestedPaneId) return;
    requestedPaneId = paneId;
    relayStore.readPane(agent);
  });

  $effect(() => {
    const locked = $securityState.locked;
    if (locked === paneLocked) return;
    paneLocked = locked;
    paneVisibilityChanged?.();
  });

  $effect(() => {
    const connection = $connections.get(agent.relay_id);
    const interfaceSizeValue = $interfaceSize;
    const paneId = agent.pane_id;
    void interfaceSizeValue;
    if (readOnly) {
      releasePaneSizeLease(componentMounted);
      paneSizeLeaseError = '';
      return;
    }
    if (questionMode) {
      releasePaneSizeLease(componentMounted);
      paneSizeLeaseError = '';
      return;
    }
    if (connection?.status !== 'connected') {
      discardPaneSizeLease();
      paneSizeLeaseError = '';
      return;
    }
    if (!connection.capabilities.includes('pane_size_lease')) {
      discardPaneSizeLease();
      paneSizeLeaseError = 'Resize Session is unavailable on this relay.';
      return;
    }
    if (leaseTarget && leaseTarget.pane_id !== paneId) releasePaneSizeLease(componentMounted);
    paneSizeLeaseError = '';
    void tick().then(() => requestPaneSizeLease(false));
  });
  function rememberVirtualScrollGeometry(element: HTMLElement) {
    virtualScrollTop = element.scrollTop;
    virtualScrollHeight = element.scrollHeight;
    virtualClientHeight = element.clientHeight;
  }

  // Re-measure the row height (it follows font/interface size), rebuild the
  // mounted window, and restore intent: pinned → bottom, reading → same
  // global row. Exact arithmetic, no measurement or anchoring.
  function resetVirtualScroll(element: HTMLElement, stick: boolean) {
    virtualScrollResetPending = true;
    const topRow = Math.max(0, Math.round((element.scrollTop - rowOrigin()) / rowHeightPx));
    measureRowHeight();
    renderWindowAt(stick ? Number.POSITIVE_INFINITY : rowOrigin() + topRow * rowHeightPx, true);
    void tick().then(() => {
      const stillStuck = virtualStickToBottom;
      element.scrollTop = stillStuck
        ? element.scrollHeight
        : rowOrigin() + topRow * rowHeightPx;
      rememberVirtualScrollGeometry(element);
      if (stillStuck) virtualStickToBottom = true;
      virtualScrollResetPending = false;
    });
  }

  function measureRowHeight() {
    if (!terminalElement) return;
    const parsed = Number.parseFloat(getComputedStyle(terminalElement).lineHeight || '');
    if (Number.isFinite(parsed) && parsed > 0) rowHeightPx = parsed;
  }


  $effect(() => {
    const element = terminalElement;
    const interfaceSizeValue = $interfaceSize;
    void interfaceSizeValue;
    if (!element || typeof ResizeObserver === 'undefined') return;
    let previousWidth = element.clientWidth;
    let previousHeight = element.clientHeight;
    untrack(() => {
      if (!renderedRows.length) return;
      const stick = virtualStickToBottom;
      resetVirtualScroll(element, stick);
      const next = frame;
      if (next?.paneId === agent.pane_id) void applyFrame(next);
    });
    const observer = new ResizeObserver(() => {
      const nextWidth = element.clientWidth;
      const nextHeight = element.clientHeight;
      const widthChanged = Math.abs(nextWidth - previousWidth) >= 1;
      const heightChanged = Math.abs(nextHeight - previousHeight) >= 1;
      if (renderedRows.length && widthChanged) {
        // Flag only — a position check here re-pins when the user deliberately
        // scrolled up a hair, and a clamped scrollTop looks identical.
        resetVirtualScroll(element, virtualStickToBottom);
        const next = frame;
        if (next?.paneId === agent.pane_id) void applyFrame(next);
      } else if (heightChanged && virtualStickToBottom) {
        jumpToBottom();
      } else {
        renderWindowAt(element.scrollTop);
      }
      previousWidth = nextWidth;
      previousHeight = nextHeight;
      requestPaneSizeLease(false);
    });
    observer.observe(element);
    return () => observer.disconnect();
  });

  $effect(() => {
    if (!slashMenuOpen || effectiveSlashIndex < 0) return;
    const optionId = `slash-command-option-${effectiveSlashIndex}`;
    void tick().then(() => document.getElementById(optionId)?.scrollIntoView?.({ block: 'nearest' }));
  });

  $effect(() => {
    const resizeFor = [composer, $interfaceSize];
    void tick().then(() => {
      if (resizeFor[0] === composer && resizeFor[1] === $interfaceSize) resizeComposer();
    });
  });

  async function refreshSlashCommands() {
    const request = ++slashCatalogRequest;
    const identity = slashCatalogIdentity;
    const target = { ...agent };
    slashCatalogLoading = true;
    slashCatalogUnavailable = false;
    try {
      const catalog = await relayStore.loadSlashCommands(target, true);
      if (request !== slashCatalogRequest || identity !== slashCatalogIdentity) return;
      slashCatalog = catalog;
    } catch {
      if (request !== slashCatalogRequest || identity !== slashCatalogIdentity) return;
      slashCatalogUnavailable = true;
    } finally {
      if (request === slashCatalogRequest && identity === slashCatalogIdentity) slashCatalogLoading = false;
    }
  }

  $effect(() => {
    const identity = slashCatalogIdentity;
    const status = $connections.get(agent.relay_id)?.status;
    const open = slashMenuOpen;
    untrack(() => {
      ++slashCatalogRequest;
      if (slashCatalogTarget !== identity) {
        slashCatalog = { commands: [], truncated: false };
        slashCatalogTarget = identity;
      }
      if (!open) return;
      if (status && status !== 'connected') {
        slashCatalogLoading = false;
        slashCatalogUnavailable = true;
        return;
      }
      void refreshSlashCommands();
    });
    return () => { ++slashCatalogRequest; };
  });

  onMount(() => {
    componentMounted = true;
    inputTrace({ kind: 'mount', pane: agent.pane_id });
    const stopWakeLock = mountTerminalWakeLock();
    const measurePane = () => requestPaneSizeLease(false);
    const realtimeDeltaEnabled = () => Boolean(
      $connections.get(agent.relay_id)?.capabilities.includes('pane_realtime_delta'),
    );
    let lastRefreshAt = Date.now();
    const visibilityChanged = () => {
      if (!paneVisible()) {
        // Traffic stops while hidden, but lease renewals keep going for a
        // bounded grace: desktop Safari reports an occluded window as hidden,
        // so treating every app switch as departure lapsed the lease and
        // resized the shared pane twice per glance, stranding stale copies of
        // inline agents' status bars in the scrollback. Once the grace runs
        // out the renewals stop and the relay's TTL hands the size back — a
        // page hidden overnight cannot keep the pane narrow.
        hiddenAt = Date.now();
        relayStore.unwatchPane(agent);
        return;
      }
      hiddenAt = 0;
      lastRefreshAt = Date.now();
      relayStore.readPane(agent);
      relayStore.watchPane(agent);
      // Re-lease at once: if the lease lapsed while asleep, the pane is back
      // at the desktop width until this lands.
      requestPaneSizeLease(true);
    };
    paneVisibilityChanged = visibilityChanged;
    const findShortcut = (event: KeyboardEvent) => {
      if (questionMode
        || event.altKey
        || (!event.ctrlKey && !event.metaKey)
        || event.key.toLocaleLowerCase() !== 'f') return;
      event.preventDefault();
      openTerminalFind();
    };
    window.addEventListener('keydown', findShortcut);
    window.addEventListener('resize', measurePane);
    window.visualViewport?.addEventListener('resize', measurePane);
    document.addEventListener('visibilitychange', visibilityChanged);
    const refresh = setInterval(() => {
      if (!paneVisible()) return;
      const refreshInterval = realtimeDeltaEnabled() ? PANE_REALTIME_RESYNC_MS : 3_000;
      if (Date.now() - lastRefreshAt < refreshInterval) return;
      lastRefreshAt = Date.now();
      relayStore.readPane(agent);
    }, 3_000);
    if (paneVisible()) relayStore.watchPane(agent);
    const refreshPaneSizeLease = setInterval(
      () => {
        if (paneLeaseAllowed()) requestPaneSizeLease(true);
      },
      PANE_SIZE_LEASE_REFRESH_MS,
    );
    void tick().then(measurePane);
    return () => {
      componentMounted = false;
      inputTrace({ kind: 'unmount', pane: agent.pane_id });
      window.removeEventListener('resize', measurePane);
      window.visualViewport?.removeEventListener('resize', measurePane);
      document.removeEventListener('visibilitychange', visibilityChanged);
      paneVisibilityChanged = null;
      window.removeEventListener('keydown', findShortcut);
      clearInterval(refresh);
      clearInterval(refreshPaneSizeLease);
      if (keyFlashTimer) clearTimeout(keyFlashTimer);
      clearTimeout(readingScrollTimer);
      transcriptController?.cancel();
      stopArrowRepeat();
      if (keyReadTimer) clearTimeout(keyReadTimer);
      for (const command of keyQueue.splice(0)) command.resolve(false);
      relayStore.unwatchPane(agent);
      releasePaneSizeLease(false);
      stopWakeLock();
    };
  });

  async function applyFrame(
    next: TerminalFrame,
    preserve = true,
    preserveLineEnds = preserve && !resizeSessionActive && !readOnly,
  ) {
    // Wrap width for regular view = the pane's live fit: the measured
    // container columns first (tracks interface size + font), the granted
    // lease as fallback. Wide view passes 0: rows stay full-width and pan.
    const wrapColumns = wideView ? 0
      : Math.max(8, (measuredPaneColumns() || lastLeasedColumns || 0) - 1);
    const layoutChanged = preserve !== lastPreserveLayout
      || preserveLineEnds !== lastPreserveLineEnds
      || wrapColumns !== lastWrapColumns;
    if (next.content === lastContent && next.format === lastFormat && !layoutChanged) return;
    const rendered = renderTerminalContent(
      next.content,
      next.format,
      preserve,
      preserveLineEnds,
      wrapColumns,
    );
    lastContent = next.content;
    if (rendered.display === displayed && rendered.html === renderedHtml
      && next.format === lastFormat && !layoutChanged) return;
    // Trust the flag, not the position — a content collapse can clamp
    // scrollTop onto a spot that merely LOOKS like the bottom.
    const stick = virtualStickToBottom;
    displayed = rendered.display;
    renderedHtml = rendered.html;
    lastFormat = next.format;
    lastPreserveLayout = preserve;
    lastPreserveLineEnds = preserveLineEnds;
    lastWrapColumns = wrapColumns;
    if (layoutChanged && transcriptRows) placeTranscript(renderTranscript());
    const trimmed = spliceScrollback(collapseHoles(rendered.rows), layoutChanged);
    virtualStickToBottom = stick;
    virtualScrollResetPending = Boolean(terminalElement);
    renderWindowAt(
      stick ? Number.POSITIVE_INFINITY
        : Math.max(0, (terminalElement?.scrollTop || 0) - trimmed * rowHeightPx),
      true,
    );
    await tick();
    if (!terminalElement) {
      virtualScrollResetPending = false;
      return;
    }
    if (layoutChanged) terminalElement.scrollLeft = 0;
    if (stick) {
      terminalElement.scrollTop = terminalElement.scrollHeight;
      jumpVisible = false;
      virtualStickToBottom = true;
    } else if (trimmed) {
      // Local scrollback trim removed rows above the viewport: keep the same
      // global row under it by subtracting exactly what was removed.
      terminalElement.scrollTop = Math.max(
        0,
        terminalElement.scrollTop - trimmed * rowHeightPx,
      );
      jumpVisible = true;
    } else {
      // Reading: scrollTop is NOT written. Row slots are permanent — the
      // splice only updates tail-row content and grows the bottom spacer,
      // and the window mount swaps same-height spacers for same-height rows,
      // so nothing above or under the viewport can move.
      jumpVisible = true;
    }
    rememberVirtualScrollGeometry(terminalElement);
    virtualScrollResetPending = false;
    wantTranscript();
  }

  // --- Recorded transcript above the terminal's own rows ---------------------
  // A terminal only holds what its program last painted, and an agent that
  // compacts wipes it. The transcript carries the rest, drawn as more terminal.

  function renderTranscript(): RenderedTerminalRow[] {
    if (!transcript || !transcriptCut) return [];
    const ansi = historyAnsi(transcript.entries, transcriptCut);
    return ansi
      ? renderTerminalContent(ansi, 'ansi', true, false, lastWrapColumns || WIDE_TRANSCRIPT_COLUMNS).rows
      : [];
  }

  /** Swap the transcript rows; returns how many rows everything below moved. */
  function placeTranscript(rows: RenderedTerminalRow[]): number {
    const added = rows.length - transcriptRows;
    renderedRows = rows.concat(renderedRows.slice(transcriptRows));
    transcriptRows = rows.length;
    archivedRows += added;
    // The rows below keep their global indices, so the DOM keeps their nodes.
    scrollbackBase -= added;
    return added;
  }

  /** Load older turns once the reader, or a short terminal, is near the top. */
  function wantTranscript() {
    const element = terminalElement;
    if (!element || !historyAvailable || !lastContent || transcriptRows >= TRANSCRIPT_ROWS_MAX) return;
    const near = element.clientHeight * 2;
    if (element.scrollTop > near && renderedRows.length * rowHeightPx > near) return;
    if (!transcriptController) {
      transcriptController = new ConversationHistoryController(agent, {
        request: (target, request) => relayStore.getConversationHistory(target, request),
        onState: (state) => { void showTranscript(state); },
        isActive: () => componentMounted && document.visibilityState !== 'hidden' && !$securityState.locked,
      });
      transcriptController.start();
    } else if (transcript?.requestPhase === 'idle' && transcript.hasMore && !transcript.error) {
      transcriptController.demandOlder();
    }
  }

  async function showTranscript(state: ConversationHistoryControllerState) {
    const changed = state.entries.length !== transcript?.entries.length
      || state.entries[0]?.id !== transcript?.entries[0]?.id;
    transcript = state;
    if (!terminalElement) return;
    if (changed && state.entries.length) {
      transcriptCut ??= historyCut(state.entries, renderedRows.map((row) => row.text));
      const element = terminalElement;
      // A terminal shorter than the screen has no position to preserve: its
      // reader is at the end, which is where the view belongs afterwards.
      if (element.scrollHeight <= element.clientHeight + 1) virtualStickToBottom = true;
      const stick = virtualStickToBottom;
      const shift = placeTranscript(renderTranscript()) * rowHeightPx;
      virtualScrollResetPending = true;
      const top = element.scrollTop + shift;
      renderWindowAt(stick ? Number.POSITIVE_INFINITY : top, true);
      await tick();
      element.scrollTop = stick ? element.scrollHeight : top;
      if (stick) jumpVisible = false;
      rememberVirtualScrollGeometry(element);
      virtualScrollResetPending = false;
    }
    if (state.requestPhase === 'idle') wantTranscript();
  }

  // Splice a snapshot into the retained scrollback. The largest suffix-prefix
  // overlap keeps every row before the splice at its permanent global index
  // (scrollbackBase + localIndex); rows the relay cropped live on client-side
  // up to LOCAL_SCROLLBACK_MAX. mergeScrollback decides what a frame that does
  // not simply continue them means: a repaint, or a cleared terminal.
  function spliceScrollback(next: RenderedTerminalRow[], reflowed: boolean): number {
    if (!renderedRows.length) scrollbackBase = 0;
    const merged = mergeScrollback({ rows: renderedRows, archived: archivedRows }, next, reflowed);
    // A repaint may have replaced the end of the transcript with live rows.
    while (transcriptRows && merged.rows[transcriptRows - 1] !== renderedRows[transcriptRows - 1]) transcriptRows -= 1;
    const removed = Math.max(0, merged.rows.length - transcriptRows - LOCAL_SCROLLBACK_MAX);
    if (removed) transcriptRows = Math.max(0, transcriptRows - removed);
    scrollbackBase += removed;
    archivedRows = Math.max(transcriptRows, merged.archived - removed);
    renderedRows = removed ? merged.rows.slice(removed) : merged.rows;
    return removed;
  }

  // Pixel offset of global row 0 inside the scroll container — the
  // .term-screen offset, i.e. padding plus anything above the rows.
  function rowOrigin(): number {
    return terminalElement?.querySelector<HTMLElement>('.term-screen')?.offsetTop || 0;
  }

  // The mounted window is pure arithmetic: rowHeightPx per row.
  function renderWindowAt(scrollTop: number, force = false) {
    const viewportHeight = terminalElement?.clientHeight || window.innerHeight;
    const total = renderedRows.length * rowHeightPx;
    const top = Number.isFinite(scrollTop)
      ? scrollTop
      : Math.max(0, rowOrigin() + total - viewportHeight);
    const overscan = viewportHeight * 1.5;
    const start = Math.max(0, Math.floor((top - rowOrigin() - overscan) / rowHeightPx));
    const end = Math.min(
      renderedRows.length,
      Math.ceil((top - rowOrigin() + viewportHeight + overscan) / rowHeightPx),
    );
    const unchanged = start === virtualStart && end === virtualEnd;
    virtualStart = start;
    virtualEnd = end;
    virtualTopHeight = start * rowHeightPx;
    virtualBottomHeight = Math.max(0, total - end * rowHeightPx);
    if (force || !unchanged) virtualRows = mountedVirtualRows(start, end);
  }

  // Each row renders through a keyed each so a new frame patches changed rows
  // in place instead of re-creating the window — text selection survives.
  // Keys are GLOBAL row indices (scrollbackBase + local index), stable across
  // local trims; the data-terminal-row attribute stays local for find.
  function mountedVirtualRows(start: number, end: number): { index: number; html: string }[] {
    const rows: { index: number; html: string }[] = [];
    for (let index = start; index < end; index += 1) {
      rows.push({
        index: scrollbackBase + index,
        html: renderedRows[index].html.replace('<span ', `<span data-terminal-row="${index}" `),
      });
    }
    return rows;
  }

  function clearTerminalFindHighlights() {
    if (!terminalElement) return;
    const parents = new Set<Node>();
    for (const mark of terminalElement.querySelectorAll<HTMLElement>('mark[data-terminal-find]')) {
      if (mark.parentNode) parents.add(mark.parentNode);
      mark.replaceWith(document.createTextNode(mark.textContent || ''));
    }
    for (const parent of parents) parent.normalize();
  }

  function applyTerminalFindHighlights() {
    clearTerminalFindHighlights();
    if (!terminalElement || !findOpen || !findQuery.trim() || !terminalFind.matches.length) return;
    const byRow = new Map<number, Array<{ start: number; end: number; active: boolean }>>();
    terminalFind.matches.forEach((match, matchIndex) => {
      for (const fragment of terminalMatchFragments(renderedRows, terminalFindCorpus.offsets, match)) {
        if (fragment.row < virtualStart || fragment.row >= virtualEnd) continue;
        const fragments = byRow.get(fragment.row) || [];
        fragments.push({ start: fragment.start, end: fragment.end, active: matchIndex === activeFindIndex });
        byRow.set(fragment.row, fragments);
      }
    });
    for (const [row, fragments] of byRow) {
      const element = terminalElement.querySelector<HTMLElement>(`[data-terminal-row="${row}"]`);
      if (element) highlightTerminalRow(element, fragments);
    }
  }

  function highlightTerminalRow(
    element: HTMLElement,
    fragments: Array<{ start: number; end: number; active: boolean }>,
  ) {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const nodes: Array<{ node: Text; start: number; end: number }> = [];
    let offset = 0;
    let node = walker.nextNode();
    while (node) {
      const text = node as Text;
      nodes.push({ node: text, start: offset, end: offset + text.data.length });
      offset += text.data.length;
      node = walker.nextNode();
    }
    for (const entry of nodes) {
      const intersections = fragments
        .map((fragment) => ({
          start: Math.max(fragment.start, entry.start) - entry.start,
          end: Math.min(fragment.end, entry.end) - entry.start,
          active: fragment.active,
        }))
        .filter((fragment) => fragment.end > fragment.start)
        .sort((left, right) => right.start - left.start);
      for (const fragment of intersections) {
        entry.node.splitText(fragment.end);
        const selected = entry.node.splitText(fragment.start);
        const mark = document.createElement('mark');
        mark.dataset.terminalFind = '';
        mark.className = `terminal-find-match${fragment.active ? ' active' : ''}`;
        selected.replaceWith(mark);
        mark.append(selected);
      }
    }
  }

  function openTerminalFind() {
    arrowsOpen = false;
    ctrlChordMenuOpen = false;
    findOpen = true;
    void tick().then(() => {
      findInputElement?.focus();
      findInputElement?.select();
    });
  }

  // The header owns the Find control, so the terminal exposes opening it rather
  // than lifting findOpen out: kept here, the bar still closes with the pane.
  export function openFind() {
    openTerminalFind();
  }

  function closeTerminalFind() {
    findOpen = false;
  }

  function findInputChanged() {
    activeFindIndex = -1;
    void tick().then(() => {
      if (terminalFind.matches.length) revealFindMatch(0);
    });
  }

  function findKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeTerminalFind();
      return;
    }
    if (event.key !== 'Enter') return;
    event.preventDefault();
    revealFindMatch(activeFindIndex + (event.shiftKey ? -1 : 1));
  }

  function revealFindMatch(index: number) {
    const count = terminalFind.matches.length;
    if (!terminalElement || !count) return;
    const normalized = ((index % count) + count) % count;
    activeFindIndex = normalized;
    const match = terminalFind.matches[normalized];
    const row = terminalRowForOffset(renderedRows, terminalFindCorpus.offsets, match.start);
    if (row < 0) return;
    const rowTop = rowOrigin() + row * rowHeightPx;
    const nextTop = Math.max(0, rowTop - (terminalElement.clientHeight - rowHeightPx) / 2);
    virtualStickToBottom = false;
    virtualScrollResetPending = true;
    renderWindowAt(nextTop, true);
    void tick().then(() => {
      if (!terminalElement) return;
      terminalElement.scrollTop = nextTop;
      rememberVirtualScrollGeometry(terminalElement);
      virtualStickToBottom = terminalElement.scrollHeight
        - terminalElement.scrollTop
        - terminalElement.clientHeight < 48;
      jumpVisible = !virtualStickToBottom;
      virtualScrollResetPending = false;
      applyTerminalFindHighlights();
    });
  }

  function focusComposer(event: FocusEvent) {
    const target = event.target;
    if (!(target instanceof HTMLTextAreaElement)
      && !(target instanceof HTMLInputElement && target.classList.contains('question-other-input'))) return;
    composerFocused = true;
  }

  function blurComposer() {
    setTimeout(() => {
      const active = document.activeElement;
      if (active instanceof HTMLTextAreaElement
        || (active instanceof HTMLInputElement && active.classList.contains('question-other-input'))) return;
      composerFocused = false;
    });
  }


  function toggleDictation() {
    if ($dictationState === 'listening') {
      stopDictation();
      return;

    }
    dictationBase = composer;
    const started = startDictation(
      $speechLanguage,
      (finalText, interimText) => {
        const separator = dictationBase && (finalText || interimText) && !dictationBase.endsWith(' ') ? ' ' : '';
        const next = dictationBase + separator + finalText + interimText;
        try {
          const list: unknown[] = JSON.parse(localStorage.getItem('herdr_dictation_trace') || '[]');
          list.push({ t: Date.now(), kind: 'composer', before: composer, after: next, finalText, interimText });
          localStorage.setItem('herdr_dictation_trace', JSON.stringify(list.slice(-40)));
        } catch { /* storage unavailable */ }
        composer = next;
      },
      (message) => relayStore.showToast(message, true),
    );
    if (!started) dictationBase = '';
  }

  async function sendPrompt() {
    const submittedDraft = composer;
    const terminalText = terminalTextMode;
    const text = terminalText === 'filter' ? submittedDraft : submittedDraft.replace(/[\r\n]+$/g, '');
    if (!text || composerLocked || sendingPrompt) return;
    if ($dictationState === 'listening') stopDictation();
    if (terminalText === 'filter') {
      if (keySending || keyQueue.length) return;
      if (!/^[a-zA-Z0-9 ._/:+()[\]-]{1,32}$/.test(text) || text.endsWith(' ')) {
        relayStore.showToast('Use 1–32 letters, digits, spaces or .-_/+:()[]; no trailing space.', true);
        return;
      }
    }
    const target = agent;
    const targetIdentity = targetRefForAgent(target);
    sendingFilter = terminalText === 'filter';
    sendingPrompt = true;
    inputTrace({ kind: 'composer-clear', why: 'send', text: submittedDraft.slice(-40) });
    composer = '';
    clearPromptDraft(target);
    try {
      if (terminalText === 'filter') {
        await relayStore.sendToAgent(target, {
          type: 'send_filter_text', text, activity_label: 'Sent filter text',
        }, 15_000);
      } else if (terminalText === 'submit') {
        await relayStore.sendToAgent(target, {
          type: 'send_input', text, keys: ['Enter'], activity_label: 'Submitted terminal text',
        });
      } else {
        await relayStore.sendToAgent(target, { type: 'submit_prompt', text });
      }
      if (terminalText === 'filter') relayStore.showToast('Filter text sent. Select separately using terminal controls.');
    } catch (error) {
      const dispatchedUnknown = typeof error === 'object'
        && error !== null
        && 'data' in error
        && typeof error.data === 'object'
        && error.data !== null
        && 'dispatched_unknown' in error.data
        && error.data.dispatched_unknown === true;
      const notStarted = typeof error === 'object' && error !== null && 'data' in error
        && typeof error.data === 'object' && error.data !== null
        && 'not_started' in error.data && error.data.not_started === true;
      if (targetIdentity && targetRefMatchesAgent(targetIdentity, agent)
        && !composer && !dispatchedUnknown && (terminalText !== 'filter' || notStarted)) composer = submittedDraft;
      const detail = error instanceof Error
        ? error.message
        : terminalText === 'filter' ? 'Filter text could not be sent.' : terminalText ? 'Terminal text could not be submitted.' : 'Prompt could not be sent.';
      relayStore.showToast(dispatchedUnknown ? `${detail} Check the terminal before sending again.` : detail, true);
    } finally {
      sendingPrompt = false;
      sendingFilter = false;
      setTimeout(() => relayStore.readPane(target), 500);
    }
  }

  // ⌃⏎: mirror omp's ctrl+enter = app.message.followUp. The composer text must
  // reach the omp editor first (typed via send_input, no Enter — same first
  // half of what Send does), then the raw xterm modifyOtherKeys ctrl+enter
  // sequence queues it. herdr has no ctrl+enter chord, hence kind:'text'.
  async function sendCtrlEnter() {
    if (readOnly || keySending) return;
    const text = composer.replace(/[\r\n]+$/g, '');
    const target = agent;
    if (text) {
      composer = '';
      clearPromptDraft(target);
      try {
        await relayStore.sendToAgent(target, { type: 'send_input', text, activity_label: 'Queued follow-up text' });
      } catch (error) {
        composer = text;
        relayStore.showToast(error instanceof Error ? error.message : 'Could not stage the follow-up text.', true);
        return;
      }
    }
    // Small settle gap so omp's editor has the text before the chord lands.
    await new Promise((resolve) => setTimeout(resolve, 120));
    pushDirectCommand({ kind: 'text', text: '\x1b[27;5;13~', label: 'Ctrl+Enter' });
  }

  // Wide view toggles the lease column target (relay cap) and re-leases. The
  // pane reflows on the desktop too — documented trade-off, toggling back
  // restores the phone-measured width.
  function toggleWideView() {
    wideView = !wideView;
    requestPaneSizeLease(true);
    // Short-lived: the toast overlays the key row, so it must clear fast.
    relayStore.showToast(wideView
      ? 'Wide view: pane leased at 240 columns. Swipe sideways to pan.'
      : 'Wide view off.', false, 1_500);
  }

  async function submitSecret() {
    const secret = secretValue;
    if (!secret || !secretMode || sendingSecret) return;
    sendingSecret = true;
    try {
      await relayStore.sendSecret(agent, secret);
      secretValue = '';
      relayStore.showToast('Password sent to the terminal.');
    } catch (error) {
      // The value stays in the field for a retry; it is never stored.
      const message = error instanceof Error && error.message
        ? error.message
        : 'The password could not be sent.';
      relayStore.showToast(message, true);
    } finally {
      sendingSecret = false;
      setTimeout(() => relayStore.readPane(agent), 500);
    }
  }

  function secretKeydown(event: KeyboardEvent) {
    if (event.isComposing || event.key !== 'Enter') return;
    event.preventDefault();
    void submitSecret();
  }

  function composerInput(event: Event) {
    const input = event as InputEvent;
    inputTrace({
      kind: 'input',
      inputType: input.inputType || '',
      data: input.data ?? null,
      composing: Boolean(input.isComposing),
      value: (event.currentTarget as HTMLTextAreaElement).value.slice(-40),
    });
    if (dismissedSlashQuery !== composer) dismissedSlashQuery = null;
    activeSlashIndex = 0;
  }

  function composerComposition(kind: 'compositionstart' | 'compositionend', event: CompositionEvent) {
    composerComposing = kind === 'compositionstart';
    if (!composerComposing && resizeAfterComposition) void tick().then(resizeComposer);
    inputTrace({ kind, data: event.data ?? null });
  }

  function clearComposer() {
    inputTrace({ kind: 'composer-clear', why: 'button' });
    composer = '';
    dismissedSlashQuery = null;
    activeSlashIndex = 0;
  }

  function resizeComposer() {
    if (!composerElement) return;
    // A composition is live when the IME owns the buffer (composing input
    // events between compositionstart/end). Resizing mid-composition writes
    // layout under the IME and force-commits at the stale cursor — the
    // "text jumps to the middle" bug. Defer until the composition ends.
    if (composerComposing) { resizeAfterComposition = true; return; }
    resizeAfterComposition = false;
    composerElement.style.height = 'auto';
    const maxHeight = Number.parseFloat(getComputedStyle(composerElement).maxHeight);
    const contentHeight = composerElement.scrollHeight;
    const capped = Number.isFinite(maxHeight) && contentHeight > maxHeight;
    composerElement.style.height = `${capped ? maxHeight : contentHeight}px`;
    composerElement.style.overflowY = capped ? 'auto' : 'hidden';
  }

  async function selectSlashCommand(command: SlashCommand) {
    composer = `${command.command}${command.argument_hint ? ' ' : ''}`;
    dismissedSlashQuery = composer;
    activeSlashIndex = 0;
    await tick();
    composerElement.focus();
    composerElement.setSelectionRange(composer.length, composer.length);
  }

  function keydown(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void sendPrompt();
      return;
    }
    if (!slashMenuOpen) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      dismissedSlashQuery = composer;
      return;
    }
    if (event.key === 'ArrowDown' && filteredSlashCommands.length) {
      event.preventDefault();
      activeSlashIndex = effectiveSlashIndex >= filteredSlashCommands.length - 1 ? 0 : effectiveSlashIndex + 1;
      return;
    }
    if (event.key === 'ArrowUp' && filteredSlashCommands.length) {
      event.preventDefault();
      activeSlashIndex = effectiveSlashIndex <= 0 ? filteredSlashCommands.length - 1 : effectiveSlashIndex - 1;
      return;
    }
    if ((event.key === 'Enter' || event.key === 'Tab') && effectiveSlashIndex >= 0) {
      event.preventDefault();
      void selectSlashCommand(filteredSlashCommands[effectiveSlashIndex]);
    }
  }

  function sendKeys(keys: string[], activityLabel = '', flashId = ''): Promise<boolean> {
    if (readOnly || sendingFilter) return Promise.resolve(false);
    // Acknowledge the tap immediately — the flash is the feedback, not the
    // (layout-shifting) status bar.
    if (flashId) flashKey(flashId);
    return new Promise((resolve) => {
      keyQueue.push({ keys, label: activityLabel || keys.join(', '), flashId: flashId || undefined, resolve });
      void drainKeyQueue();
    });
  }

  async function drainKeyQueue() {
    if (keySending) return;
    keyRequestSending = true;
    while (keyQueue.length) {
      const command = keyQueue.shift()!;
      try {
        if (command.kind === 'input') {
          await relayStore.sendToAgent(agent, {
            type: 'send_input',
            text: command.text || '',
            keys: command.keys || [],
            activity_label: command.label || 'Typed terminal input',
          });
        } else if (command.kind === 'text') {
          await relayStore.sendToAgent(agent, {
            type: 'send_text',
            text: command.text || '',
            activity_label: command.label || 'Sent terminal bytes',
          });
        } else {
          await relayStore.sendToAgent(agent, {
            type: 'send_keys',
            keys: command.keys || [],
            activity_label: command.label,
          });
        }
        command.resolve(true);
        if (keyReadTimer) clearTimeout(keyReadTimer);
        keyReadTimer = setTimeout(() => {
          if (componentMounted) relayStore.readPane(agent);
        }, 300);
      } catch (error) {
        command.resolve(false);
        const message = error instanceof Error ? error.message : 'Terminal keys could not be sent.';
        if (command.flashId) flashKey(command.flashId, true);
        relayStore.showToast(message, true);
        for (const queued of keyQueue.splice(0)) queued.resolve(false);
      }
    }
    keyRequestSending = false;
  }

  function flashKey(id: string, error = false) {
    if (!componentMounted) return;
    if (keyFlashTimer) clearTimeout(keyFlashTimer);
    keyFlashId = id;
    keyFlashError = error;
    keyFlashTimer = setTimeout(() => {
      keyFlashId = '';
      keyFlashError = false;
    }, error ? 900 : 420);
  }

  function flashClass(id: string): string {
    return keyFlashId === id ? `key-flash${keyFlashError ? ' key-flash-error' : ''}` : '';
  }

  let fetchingSpeechText = $state(false);

  interface AgentResponseSource {
    text: string;
    /** The agent's own text (relay copy or its transcript), not a terminal parse. */
    exact: boolean;
    failure: string;
  }

  /**
   * The agent's latest complete response, from the most exact source this
   * device may use. A controller runs the relay's copy transaction, which types
   * into the agent's terminal; a reader may not, so it reads the agent's own
   * transcript instead. The terminal parse is the last resort for both.
   * `haltOnCopyFailure` returns the relay's failure without a fallback.
   */
  async function latestAgentResponse(haltOnCopyFailure = false): Promise<AgentResponseSource> {
    let failure = '';
    if (!readOnly && agentResponseCopySupported) {
      try {
        const result = await relayStore.sendToAgent(agent, { type: 'copy_agent_response' }, 15_000);
        const text = String(result.data?.text || '');
        if (text.trim()) return { text, exact: true, failure: '' };
      } catch (error) {
        failure = error instanceof Error && error.message ? error.message : 'Could not copy the agent response.';
        if (haltOnCopyFailure) return { text: '', exact: false, failure };
      }
    }
    if (agent.conversation_history_available) {
      try {
        const page = await relayStore.getConversationHistory(agent, { limit: 8 });
        const latest = page.entries.findLast((entry) => entry.role === 'assistant' && entry.text.trim());
        if (latest) return { text: latest.text, exact: true, failure: '' };
      } catch (error) {
        failure ||= error instanceof Error && error.message ? error.message : 'Could not read the conversation.';
      }
    }
    return { text: terminalCopyText, exact: false, failure };
  }

  async function speakTerminalResponse() {
    if ($speechState === 'speaking') {
      stopSpeech();
      return;
    }
    if (fetchingSpeechText) return;
    const toast = (message: string) => relayStore.showToast(message, true);
    // Checked before anything plays: unlocking audio for a language the relay
    // cannot speak leaves the phone with a silent stream and no explanation.
    // The device engine speaks whatever the phone has, so it skips this check.
    if ($speechEngine === 'relay' && !relaySpeechLanguages.includes($speechLanguage)) {
      toast(`This relay has no ${speechLanguageLabel($speechLanguage)} voice; install a Piper voice for it on that computer.`);
      return;
    }
    // Armed before the relay round trip: the tap's activation window does not
    // survive the await, and audio started after it is autoplay-blocked. The
    // device engine needs no media element, so arming is skipped for it.
    if ($speechEngine === 'relay') armSpeechKeepalive(toast);
    fetchingSpeechText = true;
    try {
      const { text, failure } = await latestAgentResponse();
      const spoke = text.trim() && speak(
        text,
        (chunk, language) => relayStore.speakToAgent(agent, chunk, language),
        toast,
      );
      if (!spoke) {
        releaseSpeechKeepalive();
        if (!text.trim()) toast(failure || 'No completed agent response is available to read aloud.');
      }
    } finally {
      fetchingSpeechText = false;
    }
  }

  async function copyTerminalOutput() {
    copiedAgentResponseText = '';
    let text = '';
    let copiedAgentResponse = false;
    copyingAgentResponse = true;
    try {
      const response = await latestAgentResponse(true);
      if (response.failure && !response.text.trim()) {
        relayStore.showToast(response.failure, true);
        return;
      }
      if (response.exact) {
        text = response.text;
        copiedAgentResponse = true;
        copiedAgentResponseText = response.text;
      }
    } finally {
      copyingAgentResponse = false;
    }
    if (!text) text = terminalCopyText || terminalPlainText;
    if (!text.trim()) {
      relayStore.showToast('No terminal output is available to copy.', true);
      return;
    }
    const hasCompletedResponse = copiedAgentResponse || Boolean(terminalCopyText.trim());
    const target = hasCompletedResponse ? responseElement : transcriptElement;
    const copiedMessage = copiedAgentResponse
      ? 'Agent response copied.'
      : hasCompletedResponse
        ? 'Final response copied.'
        : 'Copied the visible terminal output.';
    const selectedMessage = copiedAgentResponse
      ? 'Output selected. Use your browser Copy command.'
      : hasCompletedResponse
        ? 'Final response selected. Use your browser Copy command.'
        : 'Output selected. Use your browser Copy command.';
    if (!navigator.clipboard?.writeText) {
      target.value = text;
      target.focus({ preventScroll: true });
      target.select();
      relayStore.showToast(selectedMessage);
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      relayStore.showToast(copiedMessage);
    } catch {
      target.value = text;
      target.focus({ preventScroll: true });
      target.select();
      relayStore.showToast(selectedMessage);
    }
  }

  async function copyDisplayedAgentResponse() {
    const text = copiedAgentResponseText;
    if (!text.trim()) return;
    if (!navigator.clipboard?.writeText) {
      agentResponsePreviewElement.focus({ preventScroll: true });
      agentResponsePreviewElement.select();
      relayStore.showToast('Output selected. Use your browser Copy command.');
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      relayStore.showToast('Agent response copied.');
    } catch {
      agentResponsePreviewElement.focus({ preventScroll: true });
      agentResponsePreviewElement.select();
      relayStore.showToast('Output selected. Use your browser Copy command.');
    }
  }

  function dismissCopiedAgentResponse() {
    copiedAgentResponseText = '';
  }
  function toggleModifier(which: 'ctrl' | 'alt' | 'shift') {
    if (readOnly) return;
    arrowsOpen = false;
    fkeysOpen = false;
    if (which === 'ctrl') ctrlArmed = !ctrlArmed;
    else if (which === 'alt') altArmed = !altArmed;
    else shiftArmed = !shiftArmed;
    if (ctrlArmed || altArmed || shiftArmed) {
      modifierInputElement.value = '';
      modifierInputElement.focus();
    } else {
      modifierInputElement.blur();
    }
  }

  function toggleAlt() {
    toggleModifier('alt');
  }

  function toggleShift() {
    toggleModifier('shift');
  }

  function modifierChord(key: string): { chord: string; label: string } | null {
    const parts: string[] = [];
    const labels: string[] = [];
    if (ctrlArmed) { parts.push('ctrl'); labels.push('Ctrl'); }
    if (altArmed) { parts.push('alt'); labels.push('Alt'); }
    if (shiftArmed) { parts.push('shift'); labels.push('Shift'); }
    if (!parts.length) return null;
    parts.push(key.toLocaleLowerCase());
    labels.push(key.length === 1 ? key.toLocaleUpperCase() : key[0].toLocaleUpperCase() + key.slice(1).toLocaleLowerCase());
    return { chord: parts.join('+'), label: labels.join('+') };
  }

  function disarmModifiers() {
    ctrlArmed = false;
    altArmed = false;
    shiftArmed = false;
    modifierInputElement.blur();
  }

  function modifierInput(event: Event) {
    const target = event.currentTarget as HTMLInputElement;
    const character = Array.from(target.value)[0] || '';
    target.value = '';
    if (!character || /\s/u.test(character)) return;
    sendTerminalKey(character);
  }

  function sendTerminalKey(key: string, plainLabel = key, flashId = '') {
    const result = modifierChord(key);
    void sendKeys([result?.chord || key], result?.label || plainLabel, flashId);
  }

  function sendTab() {
    sendTerminalKey('Tab', 'Tab', 'tab');
  }

  function sendArrow(direction: ArrowDirection) {
    const { key, label } = ARROW_KEY_LABELS[direction];
    sendTerminalKey(key, label, `arrow-${direction}`);
  }

  function startArrowRepeat(direction: ArrowDirection) {
    stopArrowRepeat();
    arrowRepeatTimer = setInterval(() => sendArrow(direction), ARROW_REPEAT_MS);
  }

  function stopArrowRepeat() {
    if (arrowRepeatTimer) {
      clearInterval(arrowRepeatTimer);
      arrowRepeatTimer = undefined;
    }
  }

  function arrowPadDown(event: PointerEvent) {
    if (arrowPadPointer) return;
    event.preventDefault();
    arrowPadPointer = event.pointerId;
    arrowPadX = event.clientX;
    arrowPadY = event.clientY;
    arrowPadDir = null;
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }

  function arrowPadMove(event: PointerEvent) {
    if (event.pointerId !== arrowPadPointer || arrowPadDir) return;
    const dx = event.clientX - arrowPadX;
    const dy = event.clientY - arrowPadY;
    if (Math.abs(dx) < ARROW_PAD_SLOP_PX && Math.abs(dy) < ARROW_PAD_SLOP_PX) return;
    arrowPadDir = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
    sendArrow(arrowPadDir);
    startArrowRepeat(arrowPadDir);
  }

  function arrowPadEnd(event: PointerEvent) {
    if (event.pointerId !== arrowPadPointer) return;
    arrowPadPointer = 0;
    arrowPadSuppressClick = true;
    stopArrowRepeat();
    if (arrowPadDir === null) {
      arrowsOpen = !arrowsOpen;
      fkeysOpen = false;
      ctrlChordMenuOpen = false;
    }
    arrowPadDir = null;
  }

  function arrowPadCancel(event: PointerEvent) {
    if (event.pointerId !== arrowPadPointer) return;
    arrowPadPointer = 0;
    arrowPadDir = null;
    stopArrowRepeat();
  }

  function arrowPadClick() {
    if (arrowPadSuppressClick) {
      arrowPadSuppressClick = false;
      return;
    }
    // Keyboard/other non-pointer activation.
    arrowsOpen = !arrowsOpen;
    fkeysOpen = false;
    ctrlChordMenuOpen = false;
  }

  function popupArrowDown(direction: ArrowDirection) {
    return (event: PointerEvent) => {
      event.preventDefault();
      arrowPadSuppressClick = true;
      sendArrow(direction);
      startArrowRepeat(direction);
      (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    };
  }

  function popupArrowEnd(event: PointerEvent) {
    event.preventDefault();
    stopArrowRepeat();
  }

  // Hold-repeat for the detected-menu arrow buttons (same 200ms cadence as
  // the swipe pad). Direction actions only — a held "Cancel" is not something
  // worth repeating.
  function menuActionDown(action: { keys: string[]; label: string }) {
    return (event: PointerEvent) => {
      event.preventDefault();
      // Long-press on Android fires contextmenu, which pointercancels the
      // button and kills the repeat before the first tick.
      void sendKeys(action.keys, action.label);
      const [first] = action.keys;
      if (action.keys.length === 1 && ['Up', 'Down', 'Left', 'Right'].includes(first)) {
        stopArrowRepeat();
        arrowRepeatTimer = setInterval(() => void sendKeys(action.keys, action.label), ARROW_REPEAT_MS);
      }
      (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    };
  }

  function menuActionEnd(event: PointerEvent) {
    event.preventDefault();
    stopArrowRepeat();
  }


  // Tap ^ opens a chord menu (same pattern as the arrow/F-key pads): the
  // pane's own agent leads with its most useful chord (OMP's Ctrl+P role
  // switcher, Claude's Esc interrupt, …), universal control chords follow.
  // 'Arm Ctrl' keeps the old type-any-key chord flow reachable.
  const chordSet = $derived(agentChords(agent.agent));
  let ctrlChordMenuOpen = $state(false);

  // The ^ button keeps its old press behavior — tap to arm Ctrl, tap again
  // to disarm — and additionally opens the chord popup. The popup is
  // PERSISTENT: chord rows send without closing it, so a pager's double
  // Ctrl+C is two taps, not reopen-the-menu-every-time. Close with ^, the
  // ✕ in the popup header, or Escape in the capture field.
  function toggleCtrlMenu() {
    const opening = !ctrlChordMenuOpen;
    ctrlChordMenuOpen = opening;
    if (opening) {
      fkeysOpen = false;
      arrowsOpen = false;
      if (!ctrlArmed) toggleModifier('ctrl');
      else { modifierInputElement.value = ''; modifierInputElement.focus(); }
    } else {
      disarmModifiers();
    }
  }

  function closeCtrlMenu() {
    ctrlChordMenuOpen = false;
    disarmModifiers();
  }

  function sendCtrlChord(keys: string[], label: string) {
    void sendKeys(keys, label, 'ctrl');
  }

  function armCtrlFromMenu() {
    if (!ctrlArmed) toggleModifier('ctrl');
    modifierInputElement.value = '';
    modifierInputElement.focus();
  }

  function sendFunctionKey(number: number) {
    fkeysOpen = false;
    // Herdr parses function keys as f1..f24; the label keeps the pad readable.
    sendTerminalKey(`f${number}`, `F${number}`, 'fkeys');
  }

  function modifierKeydown(event: KeyboardEvent) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    ctrlChordMenuOpen = false;
    disarmModifiers();
  }

  function modifierBlur() {
    setTimeout(() => {
      if (document.activeElement !== modifierInputElement) {
        ctrlArmed = false;
        altArmed = false;
        shiftArmed = false;
      }
    });
  }

  // ---- Direct typing -------------------------------------------------------
  // The hidden capture field mirrors Orca mobile's live input: whatever the
  // on-screen keyboard produces is forwarded to the pane immediately. Text
  // rides send_input (the typed, paste-aware socket call); named keys ride
  // send_input's semantic key set; keys Herdr has no name for (Home, End,
  // Delete, PageUp, PageDown, Insert) go as raw VT sequences via send_text.

  const DIRECT_INPUT_KEYS: Record<string, string> = {
    Enter: 'Enter',
    Escape: 'Esc',
    Tab: 'Tab',
    Backspace: 'Backspace',
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
  };

  const DIRECT_VT_KEYS: Record<string, string> = {
    Home: '\x1b[H',
    End: '\x1b[F',
    Delete: '\x1b[3~',
    PageUp: '\x1b[5~',
    PageDown: '\x1b[6~',
    Insert: '\x1b[2~',
  };

  function pushDirectCommand(command: Omit<QueuedKeyCommand, 'resolve'>) {
    if (readOnly) return;
    // Coalesce consecutive typed text so a burst of characters travels as one
    // send_input instead of one request per keystroke.
    const tail = keyQueue[keyQueue.length - 1];
    if (command.kind === 'input' && !command.keys?.length && command.text
      && tail?.kind === 'input' && !tail.keys?.length && tail.text) {
      tail.text += command.text;
    } else {
      keyQueue.push({ ...command, resolve: () => {} });
    }
    void drainKeyQueue();
  }

  function directSendText(text: string) {
    if (!text) return;
    if (text.length === 1) {
      const chord = modifierChord(text);
      if (chord) {
        pushDirectCommand({ kind: 'keys', keys: [chord.chord], label: chord.label });
        return;
      }
    }
    pushDirectCommand({ kind: 'input', text, label: '' });
  }

  function directSendKey(key: string, label = key) {
    const chord = modifierChord(key);
    if (chord) {
      pushDirectCommand({ kind: 'keys', keys: [chord.chord], label: chord.label });
      return;
    }
    const semantic = DIRECT_INPUT_KEYS[key];
    if (semantic) {
      pushDirectCommand({ kind: 'input', keys: [semantic], label });
      return;
    }
    if (/^f(?:[1-9]|1[0-9]|2[0-4])$/i.test(key)) {
      pushDirectCommand({ kind: 'input', keys: [key.toUpperCase()], label: key.toUpperCase() });
      return;
    }
    const sequence = DIRECT_VT_KEYS[key];
    if (sequence) {
      pushDirectCommand({ kind: 'text', text: sequence, label });
      return;
    }
    // Last resort: hand the name to send_keys and let Herdr decide.
    pushDirectCommand({ kind: 'keys', keys: [key], label });
  }

  function focusDirectCapture() {
    if (!directInput || readOnly || !directInputElement) return;
    if (document.activeElement === directInputElement) return;
    directInputElement.focus();
  }

  function terminalSurfaceClick(event: MouseEvent) {
    if (!directInput) return;
    const target = event.target;
    if (target instanceof Element && target.closest('a,button,input,textarea')) return;
    focusDirectCapture();
  }

  function toggleDirectInput() {
    if (readOnly) return;
    directInput = !directInput;
    if (directInput) {
      void tick().then(() => focusDirectCapture());
    } else {
      directInputElement?.blur();
    }
  }

  function directKeydown(event: KeyboardEvent) {
    if (event.isComposing) return;
    const key = event.key;
    if (key === 'Backspace') {
      event.preventDefault();
      directBackspaceAt = Date.now();
      directSendKey('Backspace');
      return;
    }
    if (key === 'Enter' || key === 'Escape' || key === 'Tab'
      || key === 'ArrowUp' || key === 'ArrowDown' || key === 'ArrowLeft' || key === 'ArrowRight'
      || key === 'Home' || key === 'End' || key === 'Delete'
      || key === 'PageUp' || key === 'PageDown' || key === 'Insert'
      || /^F\d{1,2}$/.test(key)) {
      event.preventDefault();
      directSendKey(key);
      return;
    }
    // Hardware keyboards report real modifier state; fold it into a chord so
    // Ctrl+C and friends reach the pane as keys, not control characters.
    if ((event.ctrlKey || event.metaKey || event.altKey) && key.length === 1) {
      event.preventDefault();
      const parts: string[] = [];
      if (event.ctrlKey || event.metaKey) parts.push('ctrl');
      if (event.altKey) parts.push('alt');
      if (event.shiftKey && /[a-z]/i.test(key)) parts.push('shift');
      parts.push(key.toLocaleLowerCase());
      pushDirectCommand({ kind: 'keys', keys: [parts.join('+')], label: parts.join('+') });
    }
  }

  function directInputEvent(event: Event) {
    const target = event.currentTarget as HTMLTextAreaElement;
    const input = event as InputEvent;
    if (directComposing || input.isComposing) return;
    const type = input.inputType || '';
    if (type.startsWith('delete')) {
      // Some IMEs deliver Backspace only as an input event; the keydown path
      // already sent one within the same tick, so dedupe by timestamp.
      if (Date.now() - directBackspaceAt > 50) directSendKey('Backspace');
    } else if (type === 'insertParagraph' || type === 'insertLineBreak') {
      directSendKey('Enter');
    } else {
      const data = input.data ?? target.value;
      if (data === '\n' || data === '\r\n') {
        directSendKey('Enter');
      } else if (data) {
        directSendText(data);
      }
    }
    target.value = '';
  }

  function directCompositionStart() {
    directComposing = true;
  }

  function directCompositionEnd(event: CompositionEvent) {
    directComposing = false;
    const target = event.currentTarget as HTMLTextAreaElement;
    const data = event.data || target.value;
    target.value = '';
    if (data) directSendText(data);
  }


  function jumpToBottom() {
    virtualStickToBottom = true;
    virtualScrollResetPending = true;
    renderWindowAt(Number.POSITIVE_INFINITY, true);
    void tick().then(() => {
      if (!terminalElement) {
        virtualScrollResetPending = false;
        return;
      }
      terminalElement.scrollTop = terminalElement.scrollHeight;
      virtualScrollResetPending = false;
      jumpVisible = false;
    });
  }

  function noteReadingScroll() {
    readingScroll = true;
    clearTimeout(readingScrollTimer);
    readingScrollTimer = setTimeout(() => { readingScroll = false; }, READING_SCROLL_REST_MS);
  }

  function handleScroll() {
    // A scroll event queued during teardown can fire after Svelte has already
    // cleared the bind:this reference; there is nothing left to measure.
    if (!terminalElement) return;
    if (!virtualStickToBottom && terminalElement.scrollTop !== virtualScrollTop) noteReadingScroll();
    // Per-event deltas on a touch device are sub-pixel, so intent is the
    // accumulated upward travel, not the size of this one event.
    const scrollDelta = terminalElement.scrollTop - virtualScrollTop;
    if (scrollDelta < 0) scrollUpAccum += -scrollDelta;
    else if (scrollDelta > 0.5) scrollUpAccum = 0;
    const movedUp = scrollUpAccum > 2;
    if (virtualScrollResetPending) {
      // An up-scroll while a reset apply is in flight is still user intent:
      // dropping it here left the pin alive and the pending apply slammed the
      // view back to the bottom.
      if (movedUp) virtualStickToBottom = false;
      rememberVirtualScrollGeometry(terminalElement);
      return;
    }
    const scrollTop = terminalElement.scrollTop;
    const scrollHeight = terminalElement.scrollHeight;
    const clientHeight = terminalElement.clientHeight;
    const bottomDistance = scrollHeight - scrollTop - clientHeight;
    const atBottom = bottomDistance < 48;
    // Only a viewport/controls height change may re-pin: content growth also
    // changes scrollHeight, and a user scrolling up during a stream must win.
    const layoutChanged = Math.abs(clientHeight - virtualClientHeight) >= 1;
    // A shrinking frame (a viewport-only refresh, a transient empty frame)
    // makes the browser clamp scrollTop down to the new maximum and fire a
    // scroll event that lands exactly at the shrunken bottom. That is the
    // clamp moving the viewport, not the reader — it must not re-arm the pin,
    // or the restored full content slams the view back to the end.
    const shrinkClamp = scrollHeight < virtualScrollHeight - 1;
    const movedTowardHistory = !layoutChanged
      && movedUp
      && bottomDistance > 1;
    rememberVirtualScrollGeometry(terminalElement);
    if (shrinkClamp && !movedTowardHistory) {
      jumpVisible = !virtualStickToBottom;
      renderWindowAt(scrollTop);
      return;
    }
    if (movedTowardHistory) {
      virtualStickToBottom = false;
      jumpVisible = true;
    } else if (atBottom) {
      if (bottomDistance > 0.5 && scrollDelta > 0) {
        jumpToBottom();
        return;
      }
      virtualStickToBottom = true;
      jumpVisible = false;
    } else if (!virtualStickToBottom) {
      jumpVisible = true;
    } else {
      jumpToBottom();
      return;
    }
    renderWindowAt(scrollTop);
    wantTranscript();
  }

  function paneSizeLeaseSupported(target: Agent): boolean {
    const connection = $connections.get(target.relay_id);
    return componentMounted
      && !readOnly
      && !questionMode
      && connection?.status === 'connected'
      && connection.capabilities.includes('pane_size_lease');
  }

  function paneSizeRowLeaseSupported(target: Agent): boolean {
    return $terminalHeightLease && Boolean(
      $connections.get(target.relay_id)?.capabilities.includes('pane_size_lease_rows'),
    );
  }

  // A toggle flips the next lease immediately: on adds the measured rows, off
  // renews width-only, which lifts this client's row constraint on the relay.
  $effect(() => {
    const enabled = $terminalHeightLease;
    void enabled;
    void tick().then(() => requestPaneSizeLease(false));
  });

  function measuredPaneColumns(): number | null {
    if (!terminalElement || !cellMeasureElement) return null;
    const cellWidth = Math.max(
      cellMeasureElement.getBoundingClientRect().width,
      boldCellMeasureElement?.getBoundingClientRect().width || 0,
    ) / CELL_MEASURE_TEXT.length;
    const style = getComputedStyle(terminalElement);
    const horizontalPadding = (Number.parseFloat(style.paddingLeft) || 0)
      + (Number.parseFloat(style.paddingRight) || 0);
    const usableWidth = terminalElement.clientWidth - horizontalPadding;
    if (!Number.isFinite(cellWidth) || cellWidth <= 0 || usableWidth <= 0) return null;
    // The probed advance also drives every CSS width cap, so the caps stay
    // correct the moment the font or interface size changes.
    if (cellWidth !== measuredCellWidth) measuredCellWidth = cellWidth;
    return Math.min(
      MAX_PANE_SIZE_COLUMNS,
      Math.max(MIN_PANE_SIZE_COLUMNS, Math.floor(usableWidth / cellWidth)),
    );
  }

  // 0 means "do not lease rows": the relay keeps the pane's own height.
  function measuredPaneRows(): number {
    if (!terminalElement) return 0;
    const style = getComputedStyle(terminalElement);
    const lineHeight = Number.parseFloat(style.lineHeight);
    const verticalPadding = (Number.parseFloat(style.paddingTop) || 0)
      + (Number.parseFloat(style.paddingBottom) || 0);
    const usableHeight = terminalElement.clientHeight - verticalPadding;
    if (!Number.isFinite(lineHeight) || lineHeight <= 0 || usableHeight <= 0) return 0;
    return Math.min(
      MAX_PANE_SIZE_ROWS,
      Math.max(MIN_PANE_SIZE_ROWS, Math.floor(usableHeight / lineHeight)),
    );
  }

  function beginResizeSettling() {
    resizeFrameBaseline = frame;
    resizeWaitExpired = false;
    if (resizeWaitTimer !== null) clearTimeout(resizeWaitTimer);
    resizeWaitTimer = setTimeout(() => {
      resizeWaitTimer = null;
      resizeWaitExpired = true;
    }, PANE_RESIZE_WAIT_MAX_MS);
  }

  function clearResizeSettling() {
    resizeFrameBaseline = undefined;
    resizeWaitExpired = false;
    if (resizeWaitTimer === null) return;
    clearTimeout(resizeWaitTimer);
    resizeWaitTimer = null;
  }

  function discardPaneSizeLease() {
    leaseGeneration += 1;
    leaseTarget = null;
    lastLeasedColumns = 0;
    lastLeasedRows = 0;
    clearResizeSettling();
    queuedLease = null;
  }

  function releasePaneSizeLease(reportFailure: boolean) {
    const target = leaseTarget;
    discardPaneSizeLease();
    if (!target) return;
    void relayStore.releasePaneSize(target).catch((error) => {
      const connection = $connections.get(target.relay_id);
      if (reportFailure && componentMounted && connection?.status === 'connected') {
        paneSizeLeaseError = `Resize Session release failed: ${(error as Error).message}`;
      }
    });
  }

  function requestPaneSizeLease(force: boolean) {
    const target = agent;
    // A hidden page renews only within the grace window: after it, the
    // relay's lease TTL returns the desktop size, and the refocus handler
    // re-leases the moment the page is visible again.
    if (!paneLeaseAllowed()) return;
    if (!paneSizeLeaseSupported(target)) return;
    // Wide view leases the pane at the relay's cap so ASCII art and wide
    // tables render unwrapped; the view pans sideways to reveal them.
    let columns = wideView ? MAX_PANE_SIZE_COLUMNS : measuredPaneColumns();
    if (columns === null) {
      if (terminalElement && cellMeasureElement) {
        paneSizeLeaseError = 'Resize Session could not measure the terminal cell width.';
      }
      return;
    }
    let rows = paneSizeRowLeaseSupported(target) ? measuredPaneRows() : 0;
    // Font loading and sub-pixel rounding wobble the probe by a column or two
    // between mounts. Wobble must not fight the cache: snap to the cached size
    // when the measurement is within a couple of cells, so a steady-state tab
    // switch requests exactly the cached lease and never re-runs the settle
    // wait (the 'Resizing terminal…' placeholder).
    ({ columns, rows } = stabilizePaneSize(columns, rows, cachedPaneLease));
    // The on-screen keyboard shrinks the terminal while the user types, and
    // leasing that transient height would SIGWINCH the agent twice per
    // keyboard toggle. Every full-height redraw can strand a stale copy of a
    // bottom-anchored status bar in the scrollback, so while a text input
    // owns focus the lease keeps its resting height and may only grow; the
    // resize listeners re-measure the moment the keyboard closes.
    const active = document.activeElement;
    const typing = active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement;
    if (typing && rows && lastLeasedRows && rows < lastLeasedRows) rows = lastLeasedRows;
    const sameTarget = leaseTarget?.pane_id === target.pane_id;
    if (!force && sameTarget && columns === lastLeasedColumns && rows === lastLeasedRows) return;
    if (queuedLease && queuedLease.columns === columns && queuedLease.rows === rows) {
      queuedLease = { columns, rows, force: queuedLease.force || force };
    } else queuedLease = { columns, rows, force };
    if (!leaseInFlight) void flushPaneSizeLease();
  }

  async function flushPaneSizeLease() {
    if (leaseInFlight) return;
    leaseInFlight = true;
    try {
      while (queuedLease) {
        const request = queuedLease;
        queuedLease = null;
        const target = agent;
        if (!paneSizeLeaseSupported(target)) continue;
        if (!request.force
          && leaseTarget?.pane_id === target.pane_id
          && request.columns === lastLeasedColumns
          && request.rows === lastLeasedRows) continue;
        if (leaseTarget && leaseTarget.pane_id !== target.pane_id) {
          releasePaneSizeLease(componentMounted);
        }
        const generation = leaseGeneration;
        leaseTarget = target;
        try {
          if (request.columns !== lastLeasedColumns
            || request.rows !== lastLeasedRows) beginResizeSettling();
          const applied = await relayStore.leasePaneSize(target, request.columns, request.rows);
          // Cache the applied size before the generation check: a quick tab
          // switch bumps the generation and skips the rest, but the relay DID
          // apply this size — skipping the write here is what kept the cache
          // empty and 'Resizing terminal…' on every switch.
          if (!wideView) storePaneSize(applied.columns, applied.rows);
          if (generation !== leaseGeneration
            || leaseTarget?.pane_id !== target.pane_id
            || !paneSizeLeaseSupported(target)) continue;
          const changed = applied.columns !== lastLeasedColumns
            || applied.rows !== lastLeasedRows;
          lastLeasedColumns = applied.columns;
          lastLeasedRows = applied.rows;
          paneSizeLeaseError = '';
          if (changed || !leaseReadDone) {
            // The pane repaints at the new size: read again so the live
            // screen is the resized one. History stays with the relay journal.
            relayStore.readPane(target, true);
          }
          leaseReadDone = true;
        } catch (error) {
          if (generation === leaseGeneration
            && leaseTarget?.pane_id === target.pane_id
            && paneSizeLeaseSupported(target)) {
            queuedLease = null;
            lastLeasedColumns = 0;
            lastLeasedRows = 0;
            clearResizeSettling();
            paneSizeLeaseError = `Resize Session failed: ${(error as Error).message}`;
          }
        }
      }
    } finally {
      leaseInFlight = false;
      if (queuedLease) void flushPaneSizeLease();
    }
  }


  function appendUploadedAttachments(attachments: AttachmentRef[]): void {
    const rejected = attachmentSnapshot?.items.filter((item) => item.state === 'rejected') || [];
    if (!attachments.length) {
      uploadStatus = attachmentCancelRequested
        ? 'Attachment upload canceled.'
        : rejected.length
          ? 'No selected attachments passed validation.'
          : 'No attachments were uploaded.';
      uploadError = !attachmentCancelRequested;
      return;
    }
    const prefix = composer && !composer.endsWith('\n') ? '\n' : '';
    composer += `${prefix}${attachments.map((attachment) => `Attachment: ${attachment.ref}`).join('\n')}\n`;
    uploadStatus = `Attached ${attachments.map((attachment) => attachment.name).join(', ')}${rejected.length ? `; ${rejected.length} rejected` : ''}`;
    uploadError = rejected.length > 0;
    if (!rejected.length) attachmentSnapshot = null;
  }

  function releaseAttachmentController(controller: AttachmentBatchController, force = false): void {
    if (!force && attachmentSnapshot?.items.some((item) => item.state === 'interrupted')) return;
    attachmentUnsubscribe?.();
    attachmentUnsubscribe = null;
    if (attachmentController === controller) attachmentController = null;
  }

  async function filesSelected(files: FileList | File[]) {
    const selected = [...files];
    if (inputLocked || !selected.length || uploadingAttachment) return;
    uploadingAttachment = true;
    uploadStatus = `Uploading ${selected.length} attachment${selected.length === 1 ? '' : 's'}…`;
    uploadError = false;
    attachmentCancelRequested = false;
    let controller: AttachmentBatchController | null = null;
    try {
      const previous = attachmentController;
      if (previous) {
        try {
          await previous.cancel();
        } finally {
          releaseAttachmentController(previous, true);
        }
      }
      controller = relayStore.attachmentController(agent);
      attachmentController = controller;
      attachmentUnsubscribe?.();
      attachmentUnsubscribe = controller.subscribe((snapshot) => {
        attachmentSnapshot = snapshot;
      });
      controller.select(selected);
      const attachments = await controller.upload();
      appendUploadedAttachments(attachments);
    } catch (error) {
      uploadStatus = attachmentCancelRequested
        ? 'Attachment upload canceled.'
        : error instanceof Error && error.message
          ? error.message
          : 'Attachments could not be uploaded.';
      uploadError = !attachmentCancelRequested;
    } finally {
      uploadingAttachment = false;
      if (controller) releaseAttachmentController(controller);
    }
  }
  async function restartAttachmentUpload(): Promise<void> {
    const controller = attachmentController;
    if (inputLocked || !controller || uploadingAttachment) return;
    uploadingAttachment = true;
    uploadStatus = 'Restarting interrupted files from the beginning…';
    uploadError = false;
    attachmentCancelRequested = false;
    try {
      appendUploadedAttachments(await controller.restart());
    } catch (error) {
      uploadStatus = error instanceof Error && error.message
        ? error.message
        : 'Attachments could not be restarted.';
      uploadError = true;
    } finally {
      uploadingAttachment = false;
      releaseAttachmentController(controller);
    }
  }


  async function cancelAttachmentUpload(): Promise<void> {
    const controller = attachmentController;
    if (!controller) return;
    attachmentCancelRequested = true;
    try {
      await controller.cancel();
      attachmentSnapshot = null;
    } catch {
      uploadStatus = 'The relay could not confirm attachment cancellation.';
      uploadError = true;
    } finally {
      releaseAttachmentController(controller, true);
    }
  }

  onDestroy(() => {
    attachmentUnsubscribe?.();
    void attachmentController?.cancel();
  });

  function paste(event: ClipboardEvent) {
    const files = [...(event.clipboardData?.items || [])]
      .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter((file): file is File => Boolean(file));
    if (!files.length) return;
    event.preventDefault();
    void filesSelected(files);
  }

  function menuKeyLabel(keys: string[]): string {
    return keys.map((key) => key === ' ' ? 'Space' : key).join('+');
  }

  function openNext() {
    if (nextBlocked) {
      replaceView({
        view: 'terminal',
        paneId: nextBlocked.pane_id,
        target: targetRefForAgent(nextBlocked) || undefined,
      });
    }
  }
</script>

{#snippet arrowIcon()}
  <svg class="key-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <path d="M12 2v20M2 12h20"></path>
    <path d="m8 6 4-4 4 4M8 18l4 4 4-4M6 8l-4 4 4 4M18 8l4 4-4 4"></path>
  </svg>
{/snippet}

{#snippet arrowUpIcon()}
  <svg class="key-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <path d="M12 19V5M5 12l7-7 7 7"></path>
  </svg>
{/snippet}

{#snippet arrowDownIcon()}
  <svg class="key-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <path d="M12 5v14M5 12l7 7 7-7"></path>
  </svg>
{/snippet}

{#snippet arrowLeftIcon()}
  <svg class="key-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <path d="M19 12H5M12 19l-7-7 7-7"></path>
  </svg>
{/snippet}

{#snippet arrowRightIcon()}
  <svg class="key-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <path d="M5 12h14M12 5l7 7-7 7"></path>
  </svg>
{/snippet}

<!-- Drawn rather than typed: ⇥ and ⇧ resolve to a different fallback font on
     each platform, and their glyphs sit at different heights inside the em box,
     so a text label cannot be centred for Android and the desktop at once. -->
{#snippet tabIcon()}
  <svg class="key-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <path d="M3 12h12M11 8l4 4-4 4M20 6v12"></path>
  </svg>
{/snippet}

{#snippet shiftIcon()}
  <svg class="key-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <path d="M12 4.5 4 12.5h4v7h8v-7h4z"></path>
  </svg>
{/snippet}

{#snippet queueIcon()}
  <svg class="key-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <path d="M17 3h4v4"></path>
    <path d="M21 3 12.5 11.5"></path>
    <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7"></path>
    <path d="M8 16h8"></path>
    <path d="M8 12h5"></path>
  </svg>
{/snippet}
{#snippet wideIcon()}
  <svg class="button-symbol" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <path d="m3 12 4-4m-4 4 4 4m-4-4h8"></path>
    <path d="m21 12-4-4m4 4-4 4m4-4h-8"></path>
  </svg>
{/snippet}

{#snippet copyIcon()}
  <svg class="button-symbol" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <rect x="9" y="9" width="11" height="12" rx="2"></rect>
    <path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"></path>
  </svg>
{/snippet}
{#snippet keyboardIcon()}
  <svg class="button-symbol" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <rect x="2" y="5" width="20" height="14" rx="2"></rect>
    <path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M18 13h.01M9 13h6M7 17h10"></path>
  </svg>
{/snippet}
{#snippet speakerIcon()}
  <svg class="button-symbol" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <path d="M11 5 6 9H2v6h4l5 4z"></path>
    <path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>
    <path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path>
  </svg>
{/snippet}
{#snippet stopIcon()}
  <svg class="button-symbol" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
    <rect x="6" y="6" width="12" height="12" rx="2"></rect>
  </svg>
{/snippet}
{#snippet findPreviousIcon()}
  <svg class="find-action-symbol" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <path d="m6 15 6-6 6 6"></path>
  </svg>
{/snippet}

{#snippet findNextIcon()}
  <svg class="find-action-symbol" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <path d="m6 9 6 6 6-6"></path>
  </svg>
{/snippet}

{#snippet findCloseIcon()}
  <svg class="find-action-symbol" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <path d="m6 6 12 12M18 6 6 18"></path>
  </svg>
{/snippet}


{#snippet arrowPopup()}
  {#if arrowsOpen}
    <div class="arrow-popup">
      <span aria-hidden="true"></span>
      <button class={flashClass('arrow-up')} disabled={readOnly} aria-label="Up — hold to repeat" onpointerdown={popupArrowDown('up')} oncontextmenu={(event) => event.preventDefault()} onpointerup={popupArrowEnd} onpointercancel={popupArrowEnd} onclick={(e) => e.preventDefault()}>↑</button>
      <span aria-hidden="true"></span>
      <button class={flashClass('arrow-left')} disabled={readOnly} aria-label="Left — hold to repeat" onpointerdown={popupArrowDown('left')} oncontextmenu={(event) => event.preventDefault()} onpointerup={popupArrowEnd} onpointercancel={popupArrowEnd} onclick={(e) => e.preventDefault()}>←</button>
      <span aria-hidden="true"></span>
      <button class={flashClass('arrow-right')} disabled={readOnly} aria-label="Right — hold to repeat" onpointerdown={popupArrowDown('right')} oncontextmenu={(event) => event.preventDefault()} onpointerup={popupArrowEnd} onpointercancel={popupArrowEnd} onclick={(e) => e.preventDefault()}>→</button>
      <span aria-hidden="true"></span>
      <button class={flashClass('arrow-down')} disabled={readOnly} aria-label="Down — hold to repeat" onpointerdown={popupArrowDown('down')} oncontextmenu={(event) => event.preventDefault()} onpointerup={popupArrowEnd} onpointercancel={popupArrowEnd} onclick={(e) => e.preventDefault()}>↓</button>
      <span aria-hidden="true"></span>
    </div>
  {/if}
{/snippet}

{#snippet fkeyPopup()}
  {#if fkeysOpen}
    <div class="fkey-popup" role="group" aria-label="Function keys">
      {#each FUNCTION_KEYS as number (number)}
        <button
          disabled={readOnly}
          onpointerdown={(event) => event.preventDefault()}
          onclick={() => sendFunctionKey(number)}
        >F{number}</button>
      {/each}
    </div>
  {/if}
{/snippet}

{#snippet ctrlChordPopup()}
  {#if ctrlChordMenuOpen}
    <div class="ctrl-chord-popup" role="menu" aria-label="{chordSet.title} chords">
      <button class="ctrl-chord-close" aria-label="Close chords" title="Close chords" onpointerdown={(event) => event.preventDefault()} onclick={closeCtrlMenu}>✕</button>
      {#each chordSet.chords as chord (chord.keys.join('+'))}
        <button
          role="menuitem"
          disabled={readOnly}
          title={chord.hint}
          onpointerdown={(event) => event.preventDefault()}
          onclick={() => sendCtrlChord(chord.keys, chord.label)}
        ><kbd>{chord.label}</kbd></button>
      {/each}
      <button
        role="menuitem"
        disabled={readOnly}
        title="Arm Ctrl, type any key"
        onpointerdown={(event) => event.preventDefault()}
        onclick={armCtrlFromMenu}
      ><kbd>^_</kbd></button>
    </div>
  {/if}
{/snippet}

<main
  class:has-actions={inputLocked || nextBlocked}
  class:question-only={questionMode}
  class:find-open={findOpen}
  class:reader={readOnly}
  class="terminal-view"
  aria-label={`${questionMode ? 'Questions' : 'Terminal'} for ${agent.project || agent.name || agent.agent || 'agent'}`}
>
  {#if readOnly}
    <p class="key-feedback" role="status">Reader access is read only. Use a controller device to send input or answer prompts.</p>
  {/if}
  {#if questionMode && interaction}
    <QuestionForm {agent} {interaction} responding={responding.has(agent.pane_id)} />
    <div class="term-keys question-term-keys" aria-label="Terminal fallback keys" aria-busy={keySending}>
      <Button variant="secondary" size="sm" class={flashClass('esc')} onclick={() => sendTerminalKey('Escape', 'Cancelled prompt', 'esc')}>Esc</Button>
      <Button variant="secondary" size="sm" class={flashClass('tab')} aria-label="Tab" title="Send Tab" onclick={sendTab}>{@render tabIcon()}</Button>
      <div class="fkey-menu">
        <Button variant="secondary" size="sm" class={flashClass('fkeys')} aria-label="Function keys" aria-expanded={fkeysOpen} onclick={() => { fkeysOpen = !fkeysOpen; arrowsOpen = false; }}>
          F keys
        </Button>
      </div>
      <div class="arrow-menu">
        <Button variant="secondary" size="sm" class={arrowPadDir !== null ? 'arrow-pad-active' : ''} aria-label="Arrow keys — drag to press, hold to repeat" aria-expanded={arrowsOpen} onpointerdown={arrowPadDown} oncontextmenu={(event) => event.preventDefault()} onpointermove={arrowPadMove} onpointerup={arrowPadEnd} onpointercancel={arrowPadCancel} onclick={arrowPadClick}>
          {@render arrowIcon()}
        </Button>
      </div>
      <Button variant="secondary" size="sm" class={flashClass('enter')} aria-label="Enter" onclick={() => sendTerminalKey('Enter', 'Enter', 'enter')}>Enter</Button>
    </div>
  {/if}
  {#if questionMode && interaction}
    <div class="question-popups">
      {@render fkeyPopup()}
      {@render arrowPopup()}
      {@render ctrlChordPopup()}
    </div>
  {/if}
  <div class:hidden={questionMode} class="terminal-view term">
  {#if findOpen}
    <section class="terminal-find" aria-label="Find in terminal">
      <input
        bind:this={findInputElement}
        bind:value={findQuery}
        type="search"
        aria-label="Find in terminal output"
        placeholder="Find in terminal"
        autocomplete="off"
        autocapitalize="none"
        spellcheck="false"
        oninput={findInputChanged}
        onkeydown={findKeydown}
      />
      {#if findQuery.trim()}
        <span class="terminal-find-count" role="status" aria-live="polite">
          {#if !terminalFind.matches.length}
            No matches
          {:else}
            {activeFindIndex + 1} of {terminalFind.matches.length}{terminalFind.truncated ? '+' : ''}
          {/if}
        </span>
      {/if}
      <Button variant="secondary" size="sm" aria-label="Previous match" disabled={!terminalFind.matches.length} onclick={() => revealFindMatch(activeFindIndex - 1)}>
        {@render findPreviousIcon()}
      </Button>
      <Button variant="secondary" size="sm" aria-label="Next match" disabled={!terminalFind.matches.length} onclick={() => revealFindMatch(activeFindIndex + 1)}>
        {@render findNextIcon()}
      </Button>
      <Button variant="ghost" size="sm" aria-label="Close find" onclick={closeTerminalFind}>
        {@render findCloseIcon()}
      </Button>
    </section>
  {/if}
  <div class="term-wrap">
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
    <!-- Tap-to-focus only raises the software keyboard for the hidden capture
         field; the log itself stays a non-interactive scroll region. -->
  <div
    class:wide-view={wideView}
    class="term-content preserve-layout"
    style={terminalContentStyle}
    data-copy-on-select
    bind:this={terminalElement}
    role="log"
    aria-label="Agent terminal output"
    onscroll={handleScroll}
    onclick={terminalSurfaceClick}
  >
    <span
      bind:this={cellMeasureElement}
      aria-hidden="true"
      style="pointer-events: none; position: absolute; visibility: hidden; white-space: pre;"
    >{CELL_MEASURE_TEXT}</span>
    <span
      bind:this={boldCellMeasureElement}
      aria-hidden="true"
      style="font-weight: 700; pointer-events: none; position: absolute; visibility: hidden; white-space: pre;"
    >{CELL_MEASURE_TEXT}</span>
    {#if historyAvailable}
      <!-- Always present: appearing or vanishing would move every row. -->
      <div class="terminal-history-status" role="status">
        <span>{transcriptStatus}</span>
        {#if transcript?.errorRetryable}
          <button type="button" onclick={(event) => { event.stopPropagation(); transcriptController?.retry(); }}>Retry</button>
        {/if}
      </div>
    {/if}
    <div class="term-screen" data-terminal-row-count={renderedRows.length}>
      {#if virtualTopHeight > 0}
        <span class="terminal-virtual-spacer" style={`height:${virtualTopHeight}px`} aria-hidden="true"></span>
      {/if}
      <!-- Normalized rows are escaped before controlled ANSI spans enter this
           bounded DOM window. Keyed by index so a new frame patches rows in
           place: text selection, node identity, and scroll position survive. -->
      {#each virtualRows as row (row.index)}
        {@html row.html}
      {/each}
      {#if virtualBottomHeight > 0}
        <span class="terminal-virtual-spacer" style={`height:${virtualBottomHeight}px`} aria-hidden="true"></span>
      {/if}
    </div>
  </div>
    {#if jumpVisible}
      <button class="jump-bottom" aria-label="Jump to latest" onclick={jumpToBottom}>↓</button>
    {/if}
    {#if directInput}
      <textarea
        class="direct-capture"
        bind:this={directInputElement}
        aria-label="Direct terminal input"
        autocomplete="off"
        autocorrect="off"
        autocapitalize="none"
        spellcheck="false"
        enterkeyhint="send"
        tabindex="-1"
        rows="1"
        onkeydown={directKeydown}
        oninput={directInputEvent}
        oncompositionstart={directCompositionStart}
        oncompositionend={directCompositionEnd}
      ></textarea>
    {/if}
  </div>
  <textarea
    class="sr-only"
    aria-label="Full terminal transcript"
    readonly
    tabindex="-1"
    bind:this={transcriptElement}
    value={terminalPlainText}
  ></textarea>
  <textarea
    class="sr-only"
    aria-label="Latest final response"
    readonly
    tabindex="-1"
    bind:this={responseElement}
    value={terminalCopyText}
  ></textarea>
  {#if copiedAgentResponseText}
    <section class="agent-response-preview" aria-label="Copied agent response">
      <div class="agent-response-preview-header">
        <strong>Markdown response</strong>
        <div class="agent-response-preview-actions">
          <Button variant="secondary" size="sm" onclick={copyDisplayedAgentResponse}>Copy markdown</Button>
          <Button variant="ghost" size="sm" onclick={dismissCopiedAgentResponse}>Dismiss</Button>
        </div>
      </div>
      <textarea
        aria-label="Copied agent response markdown"
        readonly
        bind:this={agentResponsePreviewElement}
        value={copiedAgentResponseText}
      ></textarea>
    </section>
  {/if}
  <div class="terminal-copy" class:reading={readingScroll}>
    {#if !readOnly}
      <Button
        variant={directInput ? 'default' : 'secondary'}
        size="sm"
        aria-label={directInput ? 'Stop typing directly into the terminal' : 'Type directly into the terminal'}
        aria-pressed={directInput}
        title={directInput ? 'Stop direct typing' : 'Type directly into the terminal'}
        onclick={toggleDirectInput}
      >{@render keyboardIcon()}</Button>
    {/if}
    {#if resizeSessionActive}
      <Button
        variant={wideView ? 'default' : 'secondary'}
        size="sm"
        aria-label="Toggle wide view"
        aria-pressed={wideView}
        title="Wide view — lease the pane at 240 columns so ASCII diagrams and wide tables stay unwrapped; swipe sideways to pan"
        onclick={toggleWideView}
      >{@render wideIcon()}</Button>
    {/if}
    <Button
      variant="secondary"
      size="sm"
      aria-label={copyingAgentResponse ? 'Copying…' : 'Copy'}
      aria-busy={copyingAgentResponse}
      title={copyingAgentResponse ? 'Copying…' : 'Copy output'}
      disabled={copyingAgentResponse || responding.has(agent.pane_id)}
      onclick={copyTerminalOutput}
    >{@render copyIcon()}</Button>
    {#if $speechEnabled}
      <Button
        variant="secondary"
        size="sm"
        aria-label={$speechState === 'speaking' ? 'Stop reading response' : 'Read latest response aloud'}
        title={$speechState === 'speaking' ? 'Stop reading' : `Read latest response in ${speechLanguageLabel($speechLanguage)}`}
        aria-busy={fetchingSpeechText}
        disabled={fetchingSpeechText}
        onclick={() => { void speakTerminalResponse(); }}
      >{#if $speechState === 'speaking'}{@render stopIcon()}{:else}{@render speakerIcon()}{/if}</Button>
    {/if}
  </div>

  <div class="terminal-bottom" onfocusin={focusComposer} onfocusout={blurComposer}>
    {#if directInput}
      <div class="direct-input-bar" role="status">
        <span>Typing straight into the terminal — tap the screen to bring up the keyboard.</span>
        <Button variant="secondary" size="sm" onclick={toggleDirectInput}>Done</Button>
      </div>
    {/if}
    {#if slashMenuOpen}
      <section class="slash-command-popover" aria-label="Command suggestions">
        <header class="slash-command-header">
          <strong>Commands</strong>
          {#if !slashCatalogLoading && !slashCatalogUnavailable}
            <span>{filteredSlashCommands.length}{slashMatchesHidden ? '+' : ''} matching</span>
          {:else}
            <span>Type to filter</span>
          {/if}
        </header>
        {#if slashCatalog.status === 'partial'}
          <p class="slash-command-status" role="status">Runtime command discovery is incomplete. Loaded extensions and prompts may be missing; you can still send a command manually.</p>
        {:else if slashCatalog.status === 'loading'}
          <p class="slash-command-status" role="status">Pi is loading command resources. Refresh when loading finishes.</p>
        {:else if slashCatalog.status === 'unavailable'}
          <p class="slash-command-status" role="status">Runtime command discovery is unavailable. You can still send a command manually.</p>
        {/if}
        <button type="button" onclick={() => void refreshSlashCommands()} disabled={slashCatalogLoading}>
          Refresh commands
        </button>
        {#if slashCatalogLoading}
          <p class="slash-command-status" role="status">{slashCatalog.commands.length ? 'Refreshing commands…' : 'Loading commands…'}</p>
        {:else if slashCatalogUnavailable}
          <p class="slash-command-status" role="status">Suggestions unavailable — you can still send this command.</p>
        {:else if !filteredSlashCommands.length}
          <p class="slash-command-status" role="status">No matching command — you can still send it.</p>
        {/if}
        <div
          id="slash-command-options"
          class="slash-command-menu"
          role="listbox"
          aria-label="Slash commands"
          aria-busy={slashCatalogLoading}
        >
          {#each filteredSlashCommands as entry, index (entry.command)}
            <button
              id={`slash-command-option-${index}`}
              type="button"
              role="option"
              tabindex="-1"
              class:active={index === effectiveSlashIndex}
              aria-selected={index === effectiveSlashIndex}
              onpointerdown={(event) => event.preventDefault()}
              onpointerenter={() => { activeSlashIndex = index; }}
              onclick={() => selectSlashCommand(entry)}
            >
              <span class="slash-command-name">
                <strong>{entry.command}</strong>
                {#if entry.argument_hint}<small>{entry.argument_hint}</small>{/if}
              </span>
              <span class="slash-command-description">{entry.description}</span>
              {#if entry.source !== 'builtin'}<em class="slash-command-source">{entry.source}</em>{/if}
            </button>
          {/each}
        </div>
        {#if !slashCatalogLoading && slashCatalog.truncated}
          <p class="slash-command-limit" role="status">Command suggestions may be incomplete because a discovery limit was reached. Typing searches only loaded suggestions; you can still send a command manually.</p>
        {/if}
        {#if !slashCatalogLoading && slashMatchesHidden}
          <p class="slash-command-display-limit" role="status">More matching commands are hidden; keep typing to narrow the list.</p>
        {/if}
      </section>
    {/if}
    {#if noEchoActive}
      <section class="secret-prompt" aria-label="Hidden terminal prompt">
        <p id="secret-prompt-line" role="status">
          The terminal is asking for a hidden value: <strong>{noEchoPrompt}</strong>
        </p>
        {#if secretInputSupported}
          <div class="secret-prompt-row">
            <input
              bind:value={secretValue}
              type="password"
              aria-label="Value for the hidden terminal prompt"
              aria-describedby="secret-prompt-line"
              autocomplete="off"
              autocapitalize="none"
              spellcheck="false"
              enterkeyhint="send"
              disabled={readOnly || sendingSecret}
              onkeydown={secretKeydown}
            />
            <Button
              size="sm"
              disabled={readOnly || !secretValue || sendingSecret}
              aria-label="Send hidden value"
              onclick={submitSecret}
            >{sendingSecret ? '…' : 'Send'}</Button>
          </div>
          <p class="hint">Typed straight into the terminal: never saved on this phone and never written to activity.</p>
        {:else}
          <p class="hint">This computer’s relay is too old to accept a hidden value from the phone; answer it at the computer.</p>
        {/if}
      </section>
    {/if}
    <div class="term-input">
      <!-- Images get their own input: a mixed accept list makes Android offer
           the generic file picker instead of the photo picker, hiding
           screenshots behind a Files detour. -->
      <div class="attach-stack">
      <Button variant="ghost" size="icon" disabled={inputLocked || uploadingAttachment} aria-label="Attach photos" onclick={() => imageInput.click()}>
        <svg class="button-symbol" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
          <rect x="3" y="4" width="18" height="16" rx="2"></rect>
          <circle cx="8.5" cy="9" r="1.5"></circle>
          <path d="m4 17 4.5-4.5 3.5 3.5 2.5-2.5L20 19"></path>
        </svg>
      </Button>
      <Button variant="ghost" size="icon" disabled={inputLocked || uploadingAttachment} aria-label="Attach files" onclick={() => fileInput.click()}>
        <svg class="button-symbol" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
          <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"></path>
        </svg>
      </Button>
      </div>
      <div class:awaiting-approval={approvalMode && !composerFocused} class:has-text={Boolean(composer)} class="composer-field">
        <textarea
          bind:this={composerElement}
          bind:value={composer}
          rows="1"
          disabled={composerLocked}
          readonly={$dictationState === 'listening'}
          inputmode={$dictationState === 'listening' ? 'none' : undefined}
          placeholder={approvalMode
            ? 'Approval pending — use buttons'
            : terminalTextMode
              ? terminalTextMode === 'filter' ? 'Type filter text…' : 'Type terminal input…'
              : inspectionMode
                ? 'Needs inspection — use terminal controls'
                : 'Type a reply…'}
          role="combobox"
          aria-label="Prompt"
          aria-autocomplete="list"
          aria-haspopup="listbox"
          aria-expanded={slashMenuOpen}
          aria-controls={slashMenuOpen ? 'slash-command-options' : undefined}
          aria-activedescendant={slashMenuOpen && effectiveSlashIndex >= 0 ? `slash-command-option-${effectiveSlashIndex}` : undefined}
          autocomplete="off"
          autocorrect="on"
          autocapitalize="sentences"
          spellcheck="true"
          enterkeyhint="enter"
          oninput={composerInput}
          onkeydown={keydown}
          oncompositionstart={(event: CompositionEvent) => composerComposition('compositionstart', event)}
          oncompositionend={(event: CompositionEvent) => composerComposition('compositionend', event)}
          onpaste={paste}
        ></textarea>
        {#if composer}<button class="input-clear" aria-label="Clear prompt text" onclick={clearComposer}>×</button>{/if}
      </div>
      <div class="send-stack">
      {#if dictationSupported}
        <Button
          variant={$dictationState === 'listening' ? 'default' : 'ghost'}
          size="icon"
          class={$dictationState === 'listening' ? 'listening' : undefined}
          disabled={composerLocked}
          aria-label={$dictationState === 'listening' ? 'Stop dictation' : 'Dictate prompt'}
          aria-pressed={$dictationState === 'listening'}
          title={$dictationState === 'listening' ? 'Stop dictation' : 'Dictate with the phone microphone (long-press: copy dictation log)'}
          onpointerdown={() => { suppressDictationClick = false; }}
          oncontextmenu={(event) => {
            event.preventDefault();
            suppressDictationClick = true;
            const trace = `${localStorage.getItem('herdr_dictation_trace') || '[]'}\n${localStorage.getItem('herdr_input_trace') || '[]'}`;
            void navigator.clipboard?.writeText(trace).then(
              () => relayStore.showToast('Dictation log copied.'),
              () => relayStore.showToast(trace.slice(0, 120), true),
            );
          }}
          onclick={(event) => {
            if (suppressDictationClick) { suppressDictationClick = false; event.preventDefault(); return; }
            toggleDictation();
          }}
        >
          <svg class="button-symbol" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
            <rect x="9" y="2" width="6" height="12" rx="3"></rect>
            <path d="M5 10a7 7 0 0 0 14 0"></path>
            <path d="M12 17v5"></path>
          </svg>
        </Button>
      {/if}
      <Button size="icon" disabled={!composer.replace(/[\r\n]+$/g, '') || composerLocked || sendingPrompt || uploadingAttachment} aria-label={sendingPrompt ? 'Submitting input' : terminalTextMode === 'filter' ? 'Send filter text' : inspectionMode ? 'Submit terminal text' : 'Send prompt'} onclick={sendPrompt}>{sendingPrompt ? '…' : '➤'}</Button>
      </div>
      <input bind:this={imageInput} type="file" accept="image/*" multiple hidden onchange={(event) => { void filesSelected(event.currentTarget.files || []); event.currentTarget.value = ''; }} />
      <input bind:this={fileInput} type="file" accept="image/png,image/jpeg,image/gif,image/webp,text/plain,text/markdown,text/csv,application/json,application/pdf,.docx,.xlsx,.pptx,.odt,.ods,.odp" multiple hidden onchange={(event) => { void filesSelected(event.currentTarget.files || []); event.currentTarget.value = ''; }} />
    </div>
    {#if attachmentSnapshot?.items.length}
      <AttachmentProgress snapshot={attachmentSnapshot} restartDisabled={inputLocked} oncancel={cancelAttachmentUpload} onrestart={restartAttachmentUpload} />
    {/if}
    {#if uploadStatus}<p class:error={uploadError} class="upload-status" role="status">{uploadStatus}</p>{/if}
    {#if draftPersistenceWarning}<p class="upload-status error" role="status">{draftPersistenceWarning}</p>{/if}
    {#if paneSizeLeaseError}<p class="upload-status error" role="alert">{paneSizeLeaseError}</p>{/if}
    {#if historyTruncated}
      <p class="upload-status" role="status">Older terminal history is not shown; this pane response was limited.</p>
    {/if}

    {#if visibleTerminalMenu}
      <section class="generic-menu-actions" aria-label={`Terminal menu: ${visibleTerminalMenu.title}`} aria-busy={keySending}>
        <header>
          <strong>{visibleTerminalMenu.title}</strong>
          <span>Detected from terminal key hints</span>
          <button type="button" aria-label="Dismiss detected menu actions" onclick={() => { dismissedMenuSignature = visibleTerminalMenu.signature; }}>×</button>
        </header>
        <div>
          {#each visibleTerminalMenu.actions as action (action.keys.join('+'))}
            <Button
              variant={action.cancel ? 'secondary' : 'default'}
              size="sm"
              disabled={readOnly}
              aria-label={action.label}
              data-keys={action.keys.join('+')}
              onpointerdown={menuActionDown(action)} oncontextmenu={(event) => event.preventDefault()}
              onpointerup={menuActionEnd}
              onpointercancel={menuActionEnd}
              onclick={(event) => event.preventDefault()}
            >{#if action.keys.length === 1 && action.keys[0] === 'Up'}{@render arrowUpIcon()}{:else if action.keys.length === 1 && action.keys[0] === 'Down'}{@render arrowDownIcon()}{:else if action.keys.length === 1 && action.keys[0] === 'Left'}{@render arrowLeftIcon()}{:else if action.keys.length === 1 && action.keys[0] === 'Right'}{@render arrowRightIcon()}{:else}<kbd>{menuKeyLabel(action.keys)}</kbd>{action.label}{/if}</Button>
          {/each}
        </div>
      </section>
    {/if}

    {#if approvalMode && !readOnly && !responding.has(agent.pane_id)}
      <div class="quick-actions" aria-label="Approval choices">
        {#each options as option, index (`${index}:${option}`)}
          <Button
            variant={approvalButtonTone(option, index, options.length) === 'deny' ? 'danger' : approvalButtonTone(option, index, options.length) === 'trust' ? 'trust' : 'default'}
            onclick={() => relayStore.respond(agent, index, options.length, option)}
          >{option}</Button>
        {/each}
        {#if nextBlocked}<Button variant="secondary" onclick={openNext}>Next blocked →</Button>{/if}
      </div>
    {:else if nextBlocked}
      <div class="quick-actions"><Button variant="secondary" onclick={openNext}>Next blocked →</Button></div>
    {/if}

    <div class="term-keys" aria-busy={keySending}>
      <Button variant="secondary" size="sm" disabled={readOnly} class={flashClass('esc')} onpointerdown={(event) => event.preventDefault()} onclick={() => sendTerminalKey('Escape', 'Cancelled prompt', 'esc')}>Esc</Button>
      <Button variant="secondary" size="sm" disabled={readOnly} class={flashClass('tab')} aria-label="Tab" title="Send Tab" onpointerdown={(event) => event.preventDefault()} onclick={sendTab}>{@render tabIcon()}</Button>
      <div class="modifier-menu">
        <input
          id="modifier-key-input"
          class="modifier-key-input"
          bind:this={modifierInputElement}
          disabled={readOnly || sendingFilter}
          aria-label="Modifier shortcut character"
          autocomplete="off"
          autocapitalize="none"
          maxlength="1"
          spellcheck="false"
          oninput={modifierInput}
          onkeydown={modifierKeydown}
          onblur={modifierBlur}
        />
        <Button
          variant="secondary"
          size="sm"
          disabled={readOnly}
          aria-controls="modifier-key-input"
          aria-pressed={shiftArmed}
          aria-label="Shift"
          title="Arm Shift; combine it with Ctrl or Alt"
          onpointerdown={(event) => event.preventDefault()}
          onclick={toggleShift}
        >{@render shiftIcon()}</Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={readOnly}
          class={flashClass('ctrl')}
          aria-controls="modifier-key-input"
          aria-pressed={ctrlArmed}
          aria-expanded={ctrlChordMenuOpen}
          aria-label="Ctrl chords"
          title="Common Ctrl chords; arm Ctrl to type your own"
          onpointerdown={(event) => event.preventDefault()}
          onclick={toggleCtrlMenu}
        ><span class="key-caret">^</span></Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={readOnly}
          aria-controls="modifier-key-input"
          aria-pressed={altArmed}
          title="Arm Alt; combine it with Ctrl or Shift"
          onpointerdown={(event) => event.preventDefault()}
          onclick={toggleAlt}
        >Alt</Button>
      </div>
      <div class="fkey-menu">
        <Button
          variant="secondary"
          size="sm"
          disabled={readOnly}
          class={flashClass('fkeys')}
          aria-label="Function keys"
          aria-expanded={fkeysOpen}
          onpointerdown={(event) => event.preventDefault()}
          onclick={() => { fkeysOpen = !fkeysOpen; arrowsOpen = false; ctrlChordMenuOpen = false; }}
        >F keys</Button>
      </div>
      <div class="arrow-menu">
        <Button
          variant="secondary"
          size="sm"
          disabled={readOnly}
          class={arrowPadDir !== null ? 'arrow-pad-active' : ''}
          aria-label="Arrow keys — drag to press, hold to repeat"
          aria-expanded={arrowsOpen}
          onpointerdown={arrowPadDown} oncontextmenu={(event) => event.preventDefault()}
          onpointermove={arrowPadMove}
          onpointerup={arrowPadEnd}
          onpointercancel={arrowPadCancel}
          onclick={arrowPadClick}
        >
          {@render arrowIcon()}
        </Button>
      </div>
      <Button variant="secondary" size="sm" disabled={readOnly || keySending || sendingPrompt} aria-label="Ctrl+Enter — queue the typed follow-up" title="Queue the typed text (Ctrl+Enter)" onpointerdown={(event) => event.preventDefault()} onclick={() => { void sendCtrlEnter(); }}>{@render queueIcon()}</Button>
      <Button variant="secondary" size="sm" disabled={readOnly} class={flashClass('enter')} aria-label="Enter" onpointerdown={(event) => event.preventDefault()} onclick={() => sendTerminalKey('Enter', 'Enter', 'enter')}>Enter</Button>
    </div>

    <!-- Popups live outside the scrollable .term-keys: overflow-x:auto would
         clip them vertically and they'd never paint. Anchored to
         .terminal-bottom (position:relative) instead. -->
    {@render fkeyPopup()}
    {@render arrowPopup()}
    {@render ctrlChordPopup()}
  </div>
</div>
</main>
