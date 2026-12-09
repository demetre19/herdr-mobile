package hc

import (
	"os"
	"testing"
)

// Live smoke against the machine's real devin store: HC_LIVE_SMOKE=1 only.
// Resolves any devin session lock whose pid is alive, then reads its model —
// proves the lock scan, ps walk and sqlite read work on this machine's real
// data, not fixtures.
func TestLiveDevinResolve(t *testing.T) {
	if os.Getenv("HC_LIVE_SMOKE") != "1" {
		t.Skip("HC_LIVE_SMOKE=1 only")
	}
	dir := devinCliDir(os.Getenv("HOME"))
	locks, err := readDevinLocks(dir + "/session_locks")
	if err != nil || len(locks) == 0 {
		t.Fatalf("no locks: %v", err)
	}
	parents, err := psParentTable()
	if err != nil {
		t.Fatalf("ps: %v", err)
	}
	matched := ""
	for id, lockPid := range locks {
		if pp := parents[lockPid]; pp > 1 {
			if got := matchDevinLock(map[string]int64{id: lockPid}, parents, pp); got != "" {
				matched = got
				break
			}
		}
	}
	if matched == "" {
		t.Fatal("no live devin session matched any lock")
	}
	model := localDevinModel(matched)
	if model == "" {
		t.Fatalf("no model for live session %q", matched)
	}
	m, e := splitDevinModel(model)
	t.Logf("session %q model %q → chips (%q, %q)", matched, model, m, e)
}
