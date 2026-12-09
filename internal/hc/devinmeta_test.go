package hc

import "testing"

func TestSplitDevinModel(t *testing.T) {
	cases := []struct {
		id, model, effort string
	}{
		{"swe-2-1-medium", "swe-2-1", "medium"},
		{"swe-2-1", "swe-2-1", ""},
		{"swe-2-1-low", "swe-2-1", "low"},
		{"swe-2-1-high", "swe-2-1", "high"},
		{"swe-2-1-xhigh", "swe-2-1", "xhigh"},
		{"swe-2-1-max", "swe-2-1", "max"},
		{"swe-2-1-low-lightning", "swe-2-1", "low"},
		{"swe-2-1-medium-lightning", "swe-2-1", "medium"},
		{"swe-2-1-max-lightning", "swe-2-1", "max"},
		{"swe-2-medium", "swe-2", "medium"},
		{"swe-2-flash-medium", "swe-2-flash", "medium"},
		{"claude-opus-5-5", "claude-opus-5-5", ""},
		{"gpt-6", "gpt-6", ""},
		// xhigh ends with high: the xhigh token must win.
		{"swe-2-xhigh", "swe-2", "xhigh"},
	}
	for _, c := range cases {
		model, effort := splitDevinModel(c.id)
		if model != c.model || effort != c.effort {
			t.Errorf("splitDevinModel(%q) = (%q, %q), want (%q, %q)",
				c.id, model, effort, c.model, c.effort)
		}
	}
}

func TestMatchDevinLock(t *testing.T) {
	// fg 100 (devin TUI) → acp 101 child; a grandchild helper 102 hangs
	// under 101. An unrelated devin in another terminal is 200/201.
	parents := map[int64]int64{
		100: 1,
		101: 100,
		102: 101,
		200: 1,
		201: 200,
	}
	locks := map[string]int64{
		"four-kicker": 101,
		"other-one":   201,
	}
	if got := matchDevinLock(locks, parents, 100); got != "four-kicker" {
		t.Errorf("child match = %q, want four-kicker", got)
	}
	// The lock can also sit on a deeper descendant.
	locksDeep := map[string]int64{"deep-one": 102}
	if got := matchDevinLock(locksDeep, parents, 100); got != "deep-one" {
		t.Errorf("grandchild match = %q, want deep-one", got)
	}
	// The foreground pid itself holding the lock matches too.
	locksSelf := map[string]int64{"self-one": 100}
	if got := matchDevinLock(locksSelf, parents, 100); got != "self-one" {
		t.Errorf("self match = %q, want self-one", got)
	}
	// No relationship → no chips, never a wrong session.
	if got := matchDevinLock(locks, parents, 999); got != "" {
		t.Errorf("unrelated match = %q, want empty", got)
	}
	// A lock whose process is gone (missing from the table) never matches.
	if got := matchDevinLock(map[string]int64{"stale": 7777}, parents, 100); got != "" {
		t.Errorf("stale match = %q, want empty", got)
	}
}

func TestParsePsTable(t *testing.T) {
	table := parsePsTable("  100     1\n  101   100\nbad line\n  102   101\n")
	if table[101] != 100 || table[102] != 101 || table[100] != 1 {
		t.Errorf("parsePsTable = %v", table)
	}
	if len(table) != 3 {
		t.Errorf("parsePsTable kept malformed rows: %v", table)
	}
}

func TestValidDevinSessionID(t *testing.T) {
	for _, ok := range []string{"four-kicker", "a", "abc-123-x"} {
		if !validDevinSessionID(ok) {
			t.Errorf("validDevinSessionID(%q) = false, want true", ok)
		}
	}
	for _, bad := range []string{"", "a'b", "a;b", "A-upper", "with space", "x/inj"} {
		if validDevinSessionID(bad) {
			t.Errorf("validDevinSessionID(%q) = true, want false", bad)
		}
	}
}
