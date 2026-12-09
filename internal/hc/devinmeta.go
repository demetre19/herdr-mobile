package hc

// Role/model/effort chips for devin terminals. Devin persists every
// session in ~/.local/share/devin/cli/sessions.db (SQLite, WAL) keyed by
// session id, and ties a running session to its process through
// session_locks/<id>.lock — the file content is the pid of the session's
// `devin acp` child process, whose parent is the foreground `devin` TUI
// the terminal record carries. The model column updates live when the
// user switches with /model, and devin model ids embed the thinking tier
// (swe-2-1-medium → family swe-2-1, effort medium), so one query yields
// both chips. Local terminals resolve with plain file reads and one ps
// scan; remote federation terminals resolve through `hc exec --on`.

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// devinMetaState caches one terminal's resolution. The session id is
// stable for the life of the foreground process; only the model re-reads
// on a TTL because /model rewrites the row mid-session.
type devinMetaState struct {
	pid       int64
	sessionID string
	probed    time.Time // last resolution attempt (success or not)
	model     string
	effort    string
	modelAt   time.Time
}

const (
	devinRelocalRefresh  = 15 * time.Second
	devinReRemoteRefresh = 60 * time.Second
	devinReprobeFailed   = 10 * time.Second
)

// devinCliDir is the devin CLI data dir: $XDG_DATA_HOME/devin/cli when
// set, else ~/.local/share/devin/cli — matching the CLI's own layout on
// macOS and Linux.
func devinCliDir(home string) string {
	if xdg := os.Getenv("XDG_DATA_HOME"); xdg != "" {
		return filepath.Join(xdg, "devin", "cli")
	}
	if home == "" {
		return ""
	}
	return filepath.Join(home, ".local", "share", "devin", "cli")
}

// devinMetaFor returns the model/effort chips for a devin terminal,
// cached per address. Empty model means unresolvable (no foreground pid,
// no matching lock, or sqlite unavailable) — the card simply shows no
// chips, exactly like a flag-less non-omp agent.
func (w *Watcher) devinMetaFor(ctx context.Context, address string, full *CoreTerminal) (string, string) {
	if full == nil || full.Foreground == nil || full.Foreground.Pid <= 0 {
		return "", ""
	}
	pid := full.Foreground.Pid
	state := w.devinStates[address]
	if state != nil && state.pid != pid {
		state = nil // restarted foreground: the old session binding is gone
	}
	remote := strings.Contains(address, "/")
	if state == nil {
		state = &devinMetaState{}
		if w.devinStates == nil {
			w.devinStates = make(map[string]*devinMetaState)
		}
		w.devinStates[address] = state
	}
	if state.sessionID == "" {
		// Negative results re-probe on a short leash: a session that
		// just started may not have written its lock yet.
		if !state.probed.IsZero() && time.Since(state.probed) < devinReprobeFailed {
			return state.model, state.effort
		}
		state.probed = time.Now()
		state.pid = pid
		if remote {
			state.sessionID, state.model = w.remoteDevinSession(ctx, address, pid)
			state.effort = ""
			if state.model != "" {
				state.model, state.effort = splitDevinModel(state.model)
			}
			state.modelAt = time.Now()
			return state.model, state.effort
		}
		state.sessionID = localDevinSessionID(pid)
	}
	if state.sessionID == "" {
		return "", ""
	}
	refresh := devinRelocalRefresh
	if remote {
		refresh = devinReRemoteRefresh
	}
	if time.Since(state.modelAt) < refresh {
		return state.model, state.effort
	}
	state.modelAt = time.Now()
	var model string
	if remote {
		_, model = w.remoteDevinSession(ctx, address, pid)
		if model == "" {
			return state.model, state.effort // keep the last good read
		}
	} else {
		model = localDevinModel(state.sessionID)
		if model == "" {
			return state.model, state.effort
		}
	}
	state.model, state.effort = splitDevinModel(model)
	return state.model, state.effort
}

// localDevinSessionID scans devin's session locks for one whose pid is
// the foreground process itself or its direct child (the acp worker).
// One ps table scan covers every lock file.
func localDevinSessionID(fgPid int64) string {
	dir := devinCliDir(os.Getenv("HOME"))
	if dir == "" {
		return ""
	}
	locks, err := readDevinLocks(filepath.Join(dir, "session_locks"))
	if err != nil || len(locks) == 0 {
		return ""
	}
	parents, err := psParentTable()
	if err != nil {
		return ""
	}
	return matchDevinLock(locks, parents, fgPid)
}

// readDevinLocks reads every <id>.lock file in dir as id → pid. Lock
// files are one number written once; unreadable or malformed ones are
// skipped because a stray file must not cost the real sessions.
func readDevinLocks(dir string) (map[string]int64, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	locks := make(map[string]int64, len(entries))
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || !strings.HasSuffix(name, ".lock") {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			continue
		}
		pid, err := strconv.ParseInt(strings.TrimSpace(string(raw)), 10, 64)
		if err != nil || pid <= 0 {
			continue
		}
		locks[strings.TrimSuffix(name, ".lock")] = pid
	}
	return locks, nil
}

// psParentTable snapshots pid → ppid for every process on the machine.
func psParentTable() (map[int64]int64, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "ps", "-eo", "pid=,ppid=").Output()
	if err != nil {
		return nil, err
	}
	return parsePsTable(string(out)), nil
}

func parsePsTable(text string) map[int64]int64 {
	table := make(map[int64]int64, 512)
	for _, line := range strings.Split(text, "\n") {
		fields := strings.Fields(line)
		if len(fields) != 2 {
			continue
		}
		pid, err1 := strconv.ParseInt(fields[0], 10, 64)
		ppid, err2 := strconv.ParseInt(fields[1], 10, 64)
		if err1 != nil || err2 != nil {
			continue
		}
		table[pid] = ppid
	}
	return table
}

// matchDevinLock picks the session whose lock pid is the foreground
// process or within its descendant tree (the acp child, depth-bounded —
// devin never nests deeper than a handful of helper processes).
func matchDevinLock(locks map[string]int64, parents map[int64]int64, fgPid int64) string {
	for id, lockPid := range locks {
		if lockPid == fgPid {
			return id
		}
		cur, depth := lockPid, 0
		for depth < 8 {
			ppid, ok := parents[cur]
			if !ok || ppid <= 1 || ppid == cur {
				break
			}
			if ppid == fgPid {
				return id
			}
			cur, depth = ppid, depth+1
		}
	}
	return ""
}

// localDevinModel reads the live model for one session out of devin's
// SQLite store. -readonly keeps the WAL untouched; a missing sqlite3 or
// an unknown id simply yields no chips.
func localDevinModel(sessionID string) string {
	if !validDevinSessionID(sessionID) {
		return ""
	}
	dir := devinCliDir(os.Getenv("HOME"))
	if dir == "" {
		return ""
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "sqlite3", "-readonly",
		filepath.Join(dir, "sessions.db"),
		fmt.Sprintf("SELECT model FROM sessions WHERE id='%s';", sessionID)).Output()
	if err != nil {
		return ""
	}
	model := strings.TrimSpace(string(out))
	if !validDevinModel(model) {
		return ""
	}
	return model
}

// validDevinSessionID gates what reaches a SQL string: devin ids are
// lowercase word-and-dash slugs, anything else is not a session id.
func validDevinSessionID(id string) bool {
	if id == "" || len(id) > 128 {
		return false
	}
	for _, r := range id {
		if (r < 'a' || r > 'z') && (r < '0' || r > '9') && r != '-' {
			return false
		}
	}
	return true
}

// validDevinModel is the same belt for the value coming back out — a
// model id is lowercase alphanumeric plus dash/dot/underscore.
func validDevinModel(model string) bool {
	if model == "" || len(model) > 128 {
		return false
	}
	for _, r := range model {
		if (r < 'a' || r > 'z') && (r < '0' || r > '9') && r != '-' && r != '.' && r != '_' {
			return false
		}
	}
	return true
}

// splitDevinModel parts a devin model id into family and effort chips.
// Devin embeds the thinking tier in the id (swe-2-1-medium, swe-2-xhigh,
// swe-2-1-low-lightning): the optional -lightning speed suffix comes off
// first, then a trailing effort token — xhigh before high, since xhigh
// ends with high. Ids with no effort token (claude-opus-5-5, gpt-6)
// render as a bare model chip.
func splitDevinModel(id string) (model, effort string) {
	rest := strings.TrimSuffix(id, "-lightning")
	for _, token := range []string{"xhigh", "medium", "high", "low", "max"} {
		suffix := "-" + token
		if strings.HasSuffix(rest, suffix) {
			return strings.TrimSuffix(rest, suffix), token
		}
	}
	return rest, ""
}

// remoteDevinSession resolves session id and model on the terminal's own
// machine through one `hc exec --on` round-trip. The shell side mirrors
// the local logic: scan the locks, accept the lock whose pid is the
// foreground process or whose parent is (the acp child), then read the
// model out of sqlite when sqlite3 exists there.
func (w *Watcher) remoteDevinSession(ctx context.Context, address string, fgPid int64) (string, string) {
	machine, _, ok := strings.Cut(address, "/")
	if !ok {
		return "", ""
	}
	script := `dir="$HOME/.local/share/devin/cli"; ` +
		`[ -n "$XDG_DATA_HOME" ] && dir="$XDG_DATA_HOME/devin/cli"; ` +
		`fg="$1"; ` +
		`for f in "$dir"/session_locks/*.lock; do ` +
		`[ -f "$f" ] || continue; ` +
		`lp=$(tr -d ' \n\r\t' <"$f" 2>/dev/null); ` +
		`case "$lp" in ''|*[!0-9]*) continue;; esac; ` +
		`pp=$(ps -o ppid= -p "$lp" 2>/dev/null | tr -d ' '); ` +
		`if [ "$lp" = "$fg" ] || [ "$pp" = "$fg" ]; then ` +
		`sid=$(basename "$f" .lock); ` +
		`case "$sid" in *[!a-z0-9-]*) continue;; esac; ` +
		`m=$(sqlite3 -readonly "$dir/sessions.db" "SELECT model FROM sessions WHERE id='$sid';" 2>/dev/null | head -n 1); ` +
		`printf '%s %s\n' "$sid" "$m"; exit 0; ` +
		`fi; done; exit 3`
	out, err := w.client.execOn(ctx, machine, "/bin/sh", "-c", script, "sh",
		fmt.Sprint(fgPid))
	if err != nil {
		return "", ""
	}
	fields := strings.Fields(strings.TrimSpace(string(out)))
	if len(fields) == 0 || !validDevinSessionID(fields[0]) {
		return "", ""
	}
	model := ""
	if len(fields) > 1 && validDevinModel(fields[1]) {
		model = fields[1]
	}
	return fields[0], model
}
