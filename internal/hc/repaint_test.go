package hc

import (
	"fmt"
	"strings"
	"testing"
)

func plainVT(stream string, cols, rows, history int) string {
	return sgrPattern.ReplaceAllString(RenderVT([]byte(stream), cols, rows, history), "")
}

// inlineRepaint is how an inline TUI redraws its live region: relative
// moves only, autowrap off, inside a synchronized-update bracket.
func inlineRepaint(boat, status string) string {
	return "\x1b[?2026h\x1b[?7l\x1b[1A\r" + "\x1b[2K" + boat + "\r\n" + "\x1b[2K" + status + "\x1b[?7h\x1b[?2026l"
}

// The keyboard-protocol sequences share the final byte of "restore
// cursor". Misread, they send the cursor home and the next relative repaint
// leaves a second boat and status bar at the top of the screen.
func TestKeyboardProtocolDoesNotMoveCursor(t *testing.T) {
	for _, seq := range []string{"\x1b[=5;1u", "\x1b[>1u", "\x1b[<u", "\x1b[?u", "\x1b[2 q", "\x1b[!p"} {
		out := plainVT("one\r\ntwo\r\nthree\r\nBOAT0\r\nSTATUS0"+seq+inlineRepaint("BOAT1", "STATUS1"), 40, 10, 50)
		if want := "one\ntwo\nthree\nBOAT1\nSTATUS1"; out != want {
			t.Errorf("%q: got %q, want %q", seq, out, want)
		}
	}
}

func TestAutowrapOffClipsOverlongRows(t *testing.T) {
	stream := "top\r\nBOAT0\r\nSTATUS0"
	for i := range 5 {
		stream += inlineRepaint("BOAT"+strings.Repeat("~", 60), fmt.Sprintf("STATUS%d", i))
	}
	out := plainVT(stream, 20, 8, 50)
	if want := "top\nBOAT" + strings.Repeat("~", 16) + "\nSTATUS4"; out != want {
		t.Fatalf("got %q, want %q", out, want)
	}
}

func TestFullHistoryDropsOldestRow(t *testing.T) {
	var b strings.Builder
	for i := range 30 {
		fmt.Fprintf(&b, "line%02d\r\n", i)
	}
	b.WriteString("end")
	got := strings.Split(plainVT(b.String(), 20, 4, 5), "\n")
	if len(got) != 9 || got[0] != "line22" || got[7] != "line29" || got[8] != "end" {
		t.Fatalf("history is not contiguous with the screen: %q", got)
	}
}

// Every chunk split must render the same grid, and nothing inside an open
// bracket may be visible before it closes.
func TestSyncBracketSplitAcrossChunks(t *testing.T) {
	stream := []byte("top\r\nBOAT0\r\nSTATUS0" + inlineRepaint("BOAT1", "STATUS1"))
	end := len(stream) - len(syncEnd)
	for cut := 1; cut < len(stream); cut++ {
		e := newEmu(40, 8, 50)
		e.feed(append([]byte(nil), stream[:cut]...))
		if cut > end-10 && strings.Contains(e.serialize(), "BOAT1") {
			t.Fatalf("cut %d: open bracket leaked into the grid", cut)
		}
		e.feed(append([]byte(nil), stream[cut:]...))
		if got := sgrPattern.ReplaceAllString(e.serialize(), ""); got != "top\nBOAT1\nSTATUS1" {
			t.Fatalf("cut %d: got %q", cut, got)
		}
	}
}

func TestWideEmojiAndMarksKeepColumns(t *testing.T) {
	out := plainVT("✅ e\u0301\x1b[7Gx", 20, 3, 0)
	// ✅ holds columns 1-2 (its second cell serializes as a space).
	if want := "✅  e\u0301  x"; out != want {
		t.Fatalf("got %q, want %q", out, want)
	}
}
