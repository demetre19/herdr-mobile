package hc

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestSessionDirFromCwd(t *testing.T) {
	home := t.TempDir()
	sess := filepath.Join(home, ".omp", "agent", "sessions",
		"-Documents-DEV-WORK-Web Factory")
	if err := os.MkdirAll(sess, 0o755); err != nil {
		t.Fatal(err)
	}
	got := sessionDirFromCwd(home+"/Documents/DEV-WORK/Web Factory", home)
	if got != sess {
		t.Fatalf("sessionDirFromCwd = %q, want %q", got, sess)
	}
	if got := sessionDirFromCwd(home+"/no/such/dir", home); got != "" {
		t.Fatalf("missing dir = %q, want empty", got)
	}
	if got := sessionDirFromCwd("", home); got != "" {
		t.Fatalf("empty cwd = %q, want empty", got)
	}
}

func TestSessionFileForTTY(t *testing.T) {
	home := t.TempDir()
	crumbs := filepath.Join(home, ".omp", "agent", "terminal-sessions")
	if err := os.MkdirAll(crumbs, 0o755); err != nil {
		t.Fatal(err)
	}
	transcript := filepath.Join(home, "a.jsonl")
	if err := os.WriteFile(transcript, []byte("{}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	write := func(tty, body string) {
		if err := os.WriteFile(filepath.Join(crumbs, tty), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write("ttys001", "/proj\n"+transcript+"\ncwdstat 1 2\n")
	write("ttys002", "/proj\n"+filepath.Join(home, "unborn.jsonl")+"\nfresh\n")
	write("ttys003", "/proj\n")
	started := time.Now().Add(-time.Minute)
	if got := sessionFileForTTY(home, "ttys001", started); got != transcript {
		t.Fatalf("live breadcrumb = %q", got)
	}
	// A recycled tty must never surface the previous terminal's conversation.
	if got := sessionFileForTTY(home, "ttys001", time.Now().Add(time.Minute)); got != "" {
		t.Fatalf("stale breadcrumb = %q", got)
	}
	for _, tty := range []string{"ttys002", "ttys003", "ttys404"} {
		if got := sessionFileForTTY(home, tty, started); got != "" {
			t.Fatalf("%s = %q", tty, got)
		}
	}
}
