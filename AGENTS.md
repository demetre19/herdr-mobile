# Agent Instructions

## Guidelines

- Read `README.md` and `QUICKSTART.md` before making changes
- Run the project's build/test commands before committing (check `Makefile`,
  `go.mod`, and `frontend/package.json`)
- Keep changes minimal and focused on the task
- Prefer early returns over nested conditionals
- Handle error states explicitly
- Use semantic HTML and ARIA attributes for accessibility in frontend code
- Follow existing code style and conventions in the repo
- Do not introduce new dependencies without justification

## Verification

- Run linting and type checks before committing
- Run tests relevant to changed code
- Verify the build passes

## Git

- Write clear, concise commit messages
- Stage only files related to the current task
- Do not push to main/master without explicit permission

## Local deployment (this checkout)

- The hosted app at `herdr-app.seotimemachines.com` is deployed manually, NOT via
  `make web-deploy` or the relay's `deploy_app_update` command (both publish the
  upstream bundle and would overwrite the patched deploy — `deploy_app_update`
  is refused server-side and `install_update` runs with `deployAppFirst=false`).
- Frontend deploy: `cd frontend && bun run build && bun scripts/release.mjs`,
  then publish `web/` to `backups:/var/www/herdr-app/` (Caddy, site file
  `/etc/caddy/sites/herdr.caddy`; the app moved off `jitsi-meet` 2026-10-06).
  Copy that directory aside first, rsync everything except the entrypoints
  (`index.html`, `version.json`, `release.json`, `herdr-bootstrap.js`, `sw.js`,
  `_redirects` and their `.br`), then the entrypoints. NEVER pass `--delete`:
  the web root also holds the pairing pages (`pair*.html`, `j*`) and the
  digest-named builds that open phones still load. Verify every
  `release.json` file hash against the live site.
- Run the same relay release on BOTH Macs: this one and `macmini-codex`
  (identical service label, wrapper, and `releases/` layout).
- Relay binary: `scripts/build.sh`, stage into
  `~/.local/share/herdr-mobile-relay/releases/<version>-<hash>-darwin-arm64`
  (binary + `relay/` + `web/` + `release-manifest.json`), repoint the
  `current` symlink, `launchctl kickstart -k` the service.
- The service wrapper `~/.config/herdr/plugins/config/herdr-mobile-relay.events/relay-gateway-service.sh`
  exports a real PATH (`~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`)
  because launchd hands services a bare `/usr/bin:/bin` and agent profiles
  resolve executables via `exec.LookPath` (`internal/profiles/resolver.go`
  `binaryPath` also probes those dirs as a fallback).
- Self-update reads `demetre19/herdr-mobile` releases by default
  (`internal/update` canonical bases); `HERDR_UPDATE_REPO` overrides the feed
  (`owner/repo`) and the service wrapper exports it explicitly. Never point it
  at upstream `0cv/herdr-mobile-relay` — an upstream install would overwrite
  this checkout's patches. Local builds stamp `herdr-plugin.toml`'s version
  (`scripts/build.sh`), not `git describe`, so the semver check stays valid.
- App update state is driven only by the same-origin `/version.json` check;
  upstream relay versions never trigger `deployment-required`.

## Terminal rendering

- Keep fixed-height virtual rows: regular view wraps text into physical rows
  before rendering; never restore CSS multiline wrapping or browser anchoring.
- Wrapping breaks at word boundaries (after the last space/tab that fits),
  measured in grapheme display columns; overlong words still split by
  grapheme, and active ANSI styles carry across continuation rows.
  Mode, interface-size, and width changes must repaint the cached frame.
- The outer terminal owns horizontal scrolling. Row boxes must not clip text;
  wide view reserves the measured 240-column canvas even for short snapshots.
- Verify compact/regular/large with styled ANSI and Unicode, touch-pan to the
  last character, and streaming while unpinned. Plain text overflow alone is
  not sufficient evidence of device correctness.
- Normal mode must bound ALL content rows, including box-decorated prose and
  stale-width tables from existing lanes. Only wide mode may preserve their

## Agent lane status

- Card tone mirrors Herdr's own status and nothing else: `agentStatusTone`
  (`frontend/src/lib/agents.ts`) maps working → green pulse + card border,
  blocked → red, attention → amber, everything else muted. Dots never move.
- The event stream is the live leg: `SessionCache` (`internal/herdr/events.go`)
  handles Herdr's dedicated `pane.agent_status_changed` event (alias existed
  but no case — transitions were silently dropped) and treats a status-only
  `pane.updated` as a topology commit (the change filter excluded Status, so
  the commit never fired and the phone kept the stale state to the next poll).
- The relay's poller trusts `tab.list` (`agent_status`) over the
  `agent.list` pane snapshot: the pane keeps its last-known status after a
  session dies quietly, while the tab record settles. Verified live
  2026-10-22 (Herdr `api snapshot` showed L25/L28/L32 idle while the phone
  showed them green — the pane snapshot was stale, the tab was truth).

## Herdr App ("hc") lane (v1.0.32)

- `internal/hc` watches the new Herdr app. **Terminal records come from
  the `hc events --json` stream** (v1.0.39): the connect frame carries
  FULL records (labels, foreground argv, status object) and JSON-RPC
  events patch them — `title` patches in place, everything else marks
  the address dirty for a one-shot `hc get` resync in the next poll.
  While `streamLive`, polls never shell out to `hc get`; on drop the
  stream restarts (2s backoff) and `hc ls --all --json` + bounded `hc
  get` is the downgrade path. Event wakes re-poll with a 400ms debounce
  floored at 2s (`pollMu` serializes polls, `wakeMu` guards the
  AfterFunc timer). `herdr-app ls` (window topology) supplies spaces →
  tabs; `hc ls` supplies `machines[]` only (remote names also derive
  from `machine/addr` prefixes mid-stream). `hc ls` counts detached
  workers and finished shells as terminals — merging them while the
  window is open renders dead processes as cards; with the window
  closed, `regroupLabeledTerminals` rebuilds real spaces from
  `herdr.space`/`herdr.tab`/`ofm.tab_label`/`where` labels
  (`ofm.space`/`ofm.tab` when the herdr.* ids are absent — lanes mount
  via ofm only). Unlabeled terminals never land in `hc-core:` synthetic
  spaces at all (v1.0.40): `hc`'s detached `add-*` workers and stray
  shells are invisible in the app, so the flat fallback skips them
  rather than minting cards; the synthetic-space shape stays as a
  contract but normally never ships. Never `hc get` a terminal just to
  decide whether to show it — remote `machine/addr` Gets cost a
  federation round-trip each.
  **Exception to the never-Get rule (v1.0.56):** when the window is
  CLOSED (`herdr-app ls` errors), the fallback must fetch labels for
  label-less terminals BEFORE the visibility filter — the sparse `hc ls`
  seed carries no labels, so filtering first hides every terminal that
  was mounted while the window was open. The pre-filter fetch is bounded
  (24 per poll) and throttled one-shot per dirty cycle (`labelProbed`)
  so remote terminals never pay a repeated federation round-trip. The hc
  lane is independent of the legacy herdr server: herdr-core 0.9.x never
  starts it, so the legacy `agents` inventory is in permanent error on
  0.9.x installs while hc keeps serving — even with Herdr.app fully quit
  (`hc-launchd` runs standalone). UI gating is therefore per-lane: hc
  cards, hc terminal opening and hc pane frames never depend on legacy
  inventory health, `pane_realtime_delta` is advertised when `hcW != nil`,
  the reconnect handshake reports hc state `starting` until the first
  poll commits, and the frontend auto-navigates once to `#hc` when a
  relay's legacy inventory is persistently erroring while hc data exists.
  **id composition trap (v1.0.58):** the frontend packs `pane_id` as
  `relayId::rawPaneId` (`clientPaneId` in `src/lib/agents.ts`) — a
  `pane_id.startsWith('hc:')` predicate there is ALWAYS false. hc-lane
  checks must use `raw_pane_id`. Grep how an id is composed before
  writing any prefix predicate against it.
- `hc_launch` mounts a tab+terminal in the open window: `handleHcLaunch`
  resolves `profile_id` through `profiles.Resolver.Profile().Argv` (same
  catalog as `agent_start`), then `Client.TabNew`. **`tab.new` lands in the
  app's SELECTED space, which can live on a remote machine** — always pass
  `hc.ProjectSpaceID` (v1.0.60): the local space whose first terminal is in
  the chosen folder, else one named after it; empty → `space.new --name
  <folder>`. Never fall back to the active space (sessions piled up under an
  unrelated project) and never match on `Space.Folder` (it goes stale).
  `tab.new`/`space.new` answer `{space, tab, terminal}`; the phone opens that
  terminal. Boolean flags need a value: `space.close --confirmed true`.
- **Transcripts (v1.0.60):** a local OMP terminal's session JSONL comes from
  `~/.omp/agent/terminal-sessions/<tty>` (`localSessionFile`), ignored when
  older than the terminal because ttys are recycled. Never use "newest file in
  the folder" for content: several agents share a project. The path stays on
  the relay (`Watcher.SessionFile`); the agent record only carries
  `conversation_history_available`.
- **Compaction (v1.0.60):** OMP answers a compaction with `ESC[2J ESC[3J` and
  repaints almost nothing, so the text is gone from the core as well. The phone
  keeps its rows (`frontend/src/lib/scrollback.ts`); the transcript is the only
  complete copy, so `TerminalView` pages it in above the terminal's rows
  (`terminal-history.ts`: `historyCut` finds where the screen takes over,
  `historyAnsi` draws turns like OMP). It must stay inline in the terminal; the
  user rejected a link to the Conversation page. Rows prepend by lowering
  `scrollbackBase` and shifting `scrollTop` by the same amount.
- **Push (v1.0.60):** `publishAgentPush` already retracts the pane's older
  events; calling `ResolvePaneID(pane, "")` after it cancels the new one.
  Targets resolve in both lanes (`pushTargetCurrent`, `App.svelte`). Chrome
  issues `jmt17.google.com` endpoints and answers `permanently-removed.invalid`
  for a retired subscription: the phone renews once when an endpoint is dead or
  the relay refuses it, and the relay logs the refused host. Capability `hc_launch` rides the same `hcW != nil` gate as
  `hc_view`.
- hc pane ids are `hc:<address>`; `server.go` intercepts them before the
  action switch and `dispatchHcCommand` (`internal/app/hc.go`) routes
  reads/watches/sends/keys through the hc CLI. hc panes carry
  `server_session_id=primary` + `generation=1` for target validation.
- The snapshot rides `push_config.hc` (never a standalone handshake
  message — handshake reads are positionally pinned by tests) plus
  `hc_inventory` broadcasts on change.
- hc pane watches skip `HandleProbePane` (no hc counterpart — it errors
  every tick and freezes the watch); `pollHcPaneWatch` reads each tick
  and `paneWatchUpdate` dedupes.
- Federation: `hc ls machines[]` rides the inventory so the frontend can
  fold `<machine>/<suffix>` mirror aliases onto the owning relay's cards.
  `applyHcInventory` must copy every new message field it adds.
  **`ID_PATTERN` (resource-id.ts) MUST accept `/`** — federated
  `machine/addr` pane/terminal ids built a null target tuple client-side
  before v1.0.39: reads silently no-opped and leases failed "no exact
  terminal identity". Remote `machine/addr` pane reads always use plain
  `hc read` (attach replay over federation is seconds per frame).
- **Styled hc frames are RENDERED, not raw** (v1.0.41): `hcStyledContent`
  used to forward the `hc attach --observe` byte stream verbatim — a full
  VT replay of cursor addressing, mode sets (`?25h`/`?2026l`/`?2004h`),
  OSC-8 links, and device probes. The phone's ansi parser renders SGR
  only, so everything else painted as literal `[34;4H` text and repaints
  stacked. `internal/hc/styled.go` `RenderVT` replays the stream through a
  small cell-grid emulator (DECSTBM margins, scroll/IL/DL, cursor
  addressing, full SGR incl. 8/256/truecolor + ITU colon subparams, wide
  runes) and serializes screen+scrollback as SGR-annotated rows — the
  `pane read --format ansi` contract. Dimensions come from `hc get` (the
  replay carries no size report). Two pitfalls permanently covered by
  `styled_test.go`: row-shifting ops must assign FRESH row slices after
  the memmove (clearing the displaced header erases the moved copy — one
  row stamps across the region), and the SGR operand loop must stay an
  indexed loop so `38;2;r;g;b`/`48` skip their operands (range-int loops
  can't seek).
- **Styled hc panes stream from persistent attach observers** (v1.0.42):
  `hcStyledContent` spawns ONE `hc attach --observe` per terminal
  (`Client.Observe`/`AttachObserver`, `internal/hc/observer.go`) feeding
  the VT emulator continuously; reads serialize the live grid (~10ms
  first paint, ~0ms after) — a genuine live stream. Collect-per-read
  died on busy panes: output never went quiet, every read burned the 8s
  deadline → ~9.5s-stale frames → phone timeout → "send buffer full,
  evicting client" churn. Dead children respawn lazily (5s floor); idle
  observers reap at 90s; mid-stream `ESC[8;r;c t` reports rebuild the
  grid; a paint-less attach death falls back to plain `hc read`. The
  old `ReadStyled`/lockedBuffer/quiet-detection path is gone.
- **Coherent hc frames: sync-buffered repaint + quiet-gated snapshot**
  (v1.0.43): the phone was jumping because snapshots serialized the grid
  mid-repaint. Two layers, both in `internal/hc`:
  - `styled.go` `feed()` buffers bytes inside a DEC `?2026h`/`?2026l`
    sync bracket into `syncBuf` and applies them atomically at `?2026l`
    (`h` BEGINS, `l` ENDS; both were inverted before v1.0.59);
    chunk-split escape sequences park in `pending[]` until the rest of
    the sequence arrives (`escape`/`csi` return `len(data)+1` to mark
    truncation). `RenderVT` flushes `syncBuf` at end-of-capture; the
    observer leaves brackets open and keeps buffering. `eraseDisplay`
    mode 3 also clears `scrollback` (xterm parity).
  - `observer.go` `snapshot()` only serializes after `observerQuiet`
    (40ms) of feed silence — repaint bursts land as back-to-back chunks,
    so silence = repaint finished. Between quiet windows it serves the
    last coherent frame (`snap`), so a read never ships a torn
    half-old/half-new grid. `pump` stamps `lastFeed` under `mu` after
    each chunk.
  - `TerminalView.svelte` `spliceScrollback` anchors on the first
    NON-EMPTY row (fence/border lines render as `text:''` separator
    tokens — every blank row matched them and spliced at a random blank
    deep in retained history, dropping the leading chunk each tick) and
    scores candidates by match length so a true boundary (matches all
    retained rows) beats a coincidental repeat. Both fixes together end
    the 127↔150-row oscillation measured in `tests/scroll-harness/`.
- **Unclosed `?2026` brackets must not starve the grid** (v1.0.44):
  sync buffering trusted the bracket to close; some herdr-core attaches
  open a bracket and never close it, so the whole stream buffered and
  `serialize()` returned empty → plain-read fallback → monochrome.
  `snapshot()` calls `emu.flushSync()` once the deadline passes and the
  stream is silent, or when nothing was ever served.
  Rule: any content-hold keyed on an input marker needs a reader-driven
  flush, because the close marker may simply never arrive.
- **Duplicated live region = the emulator lost the cursor** (v1.0.59): inline
  TUIs (omp) repaint with RELATIVE moves, so one misread sequence strands a
  second boat/status/TODO block higher up for good. `styled.go` contracts:
  - Every CSI with a private prefix (`< = > ?`) or an intermediate byte is
    ignored except `?…h/l`. `ESC[=5;1u` (kitty keyboard) read as plain
    `CSI u` is "restore cursor" and was the root cause.
  - Autowrap off (`?7l`) clips at the last column; omp brackets repaints
    with it. Rune widths must match the terminal's (zero-width marks, BMP
    emoji), or rows drift.
  - A full scrollback drops its OLDEST row. `ED 3` clears scrollback only.
  - Apps that use sync brackets serve as soon as no bracket is open; the
    40ms quiet gate applies only to apps that never bracket.
  To diagnose, compare a serialized observer frame with `hc read <addr>`:
  every emulator row must exist there.
- **Desktop-width rows on the phone** (v1.0.59): hc panes keep their desktop
  width (leases are no-ops), so `terminal.ts` fits rows itself: an overlong
  row first gives up its widest interior gap, and wave rows are cropped to
  the phone with the boat's position mapped. Per-line output is memoized in
  `LineCache`: a value may depend only on its key, cached rows are never
  mutated, and `setTerminalScheme` clears it.
- **Chip + styled parity for hc panes** (v1.0.45/46): bare-`omp` hc
  window tabs carry no `--session-dir`, so `agentSessionDirFor`
  (sessionmeta.go) resolves the dir via `lsof` on the foreground pid —
  remote through `hc exec --on` — with the `~/.omp/agent/sessions/
  <cwd-slug>` fallback, cached per address keyed on `dirPid`. And
  `format=="ansi"` takes the observer path for qualified
  `machine/addr` too — federated attach amortizes inside the
  persistent observer, so remote panes render styled (the old
  plain-read shortcut made them monochrome).
- **hc workspace pins + machine grouping** (v1.0.48): `HcView` space
  summaries carry a `.workspace-pin` button; pinned spaces render in a
  top "Pinned" section in pin order (append, like legacy
  `pinnedWorkspaces`), deduped out of their relay section, and unpin
  restores them. `pinnedHcSpaces` (`herdr_pinned_hc_spaces`, keys
  `hc:<relayId>:<space.id>`) + `prunePinnedHcSpaces` drop pins whose
  space vanished on a CONNECTED relay only — offline relays keep pins.
  Spaces inside a section group local-first then one block per
  federated `space.machine` under an `@<machine>` heading
  (`machineGroups`), the boundary that keeps remote cards from blending
  into local. E2E: `tests/scroll-harness/hc-pin.mjs` 7/7.
- **Federated panes must never hold a persistent attach** (v1.0.49):
  `hc attach --observe machine/<t>` streams the pane's output over SSH
  forever and the OWNING machine's hc-launchd burns sustained CPU
  serving it while the phone is connected. Remote ansi reads take the
  bounded `hc read` path (`hc.IsRemoteAddress` gate in hcReadPane;
  local panes keep the observer). Remote pane watches floor at
  `hcRemoteWatchFloor` (2s) by skipping ticks inside the fixed ticker —
  the read IS the remote RPC, so skipping is the only throttle that
  works. `hcMetaRemoteRefresh` is 300s: `hc exec --on` round-trips are
  amortized, model chips change rarely.
- **Devin model/effort chips** (v1.0.58+): `internal/hc/devinmeta.go`
  resolves devin terminals like omp's JSONL scan but against Devin's own
  store: `session_locks/<id>.lock` holds the acp child's pid (parent = the
  foreground `devin` TUI), the live model rides the `model` column of
  `~/.local/share/devin/cli/sessions.db` (sqlite3 `-readonly`, WAL-safe),
  and the thinking tier is part of the model id (`swe-2-1-medium` → model
  `swe-2-1`, effort `medium`; `-lightning` stripped, `xhigh` matched
  before `high`). No separate persisted thinking level exists. Remote
  machines take the one-round-trip `hc exec --on` shell mirror; unresolvable
  terminals simply show no chips.
- **Two v1.0.50 hc-lane fixes** (2026-11-04, commit `540cc31`):
  - **Observer emu must use the pane's REAL dims** — `spawn()` built
    the grid with `max(rows, styledDefaultRows)`, so any pane shorter
    than 50 rows serialized phantom blank rows under its live edge;
    the phone's bottom pin landed on dead space ("screen starts
    really high"). `newEmu()` fills defaults for UNKNOWN dims only.
    Live check `TestObserveShortPaneNoPadding` (HC_LIVE_SMOKE=1).
  - **Empty federated machine blocks render nothing** — `machineGroups`
    now emits only spaces with visible unpinned rows. When every
    terminal in a remote block is deduped (owning relay publishes them
    bare), the old code still drew a bare `@<machine>` heading over
    nothing — the stray @MACMINI/@MACBOOKPRO-CODEX markers. E2E
    `hc-pin.mjs` 8/8 covers suppression.
- **The `done` channel is non-nil for an attach's WHOLE life — it's
  only CLOSED when the child exits** (v1.0.51, commit `f3aa5e3`):
  `alive()` returned `done == nil`, so every spawned observer read as
  dead → `observerFor` deleted + respawned the `hc attach` on EVERY
  `Observe` (each 250ms watch tick minted a fresh herdr-core and
  orphaned the old one — the reported ~98% CPU per stream). `reap`
  exited instantly on the same inverted check, so idle attaches were
  never reaped. Fix: `dead()` tests the closed channel; respawn/reap/
  Observe dead-checks use it; `observerIdleTTL` 90s→30s (auto-close
  after inactivity); `observerMaxConcurrent=3` LRU cap bounds
  watched-pane attach cost; `hcStyledContent` takes dims from the
  watcher's events-fed records (no per-tick `hc get` subprocess);
  `Client.Close()` kills observers on shutdown. Measured: `hc attach`
  on a BUSY pane costs ~1 core inside herdr-core itself (upstream
  cost) — the relay bounds count+lifetime, it can't fix the stream.
  Tests: `TestObserverCapEvictsOldest`, `TestObserveSharesOneAttach`
  (HC_LIVE_SMOKE, one attach across repeated reads).
- **Absent-prune isn't enough — `hc ls` lists finished terminals
  forever** (v1.0.55, commit `3859c0d`): v1.0.54's reconcile deleted
  records missing from `hc ls`, but a record whose exit event was
  missed stayed `state=live` indefinitely and the window-closed label
  fallback rendered it as a live card (ghost "OLD BOSS" lanes on the
  phone). Reconcile now refreshes `State`/`ExitCode`/`Status`/`Name`
  on every record ls still lists; labels/foreground/title untouched.
  `TestPollReconcilesStaleLiveRecordAgainstLs` covers the lifecycle:
  stale-live record + ls finished row + topoErr → no card, and no
  resurrection on the next poll.
