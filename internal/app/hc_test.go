package app

import (
	"testing"

	"github.com/0cv/herdr-mobile-relay/internal/coordinator"
	"github.com/0cv/herdr-mobile-relay/internal/hc"
	"github.com/0cv/herdr-mobile-relay/internal/push"
)

// An App terminal's status changes must reach the push queue and stay there:
// the retraction that clears a pane's older notification once cancelled the
// "finished" one queued in the same step, so none was ever delivered.
func TestHcTransitionsQueuePushes(t *testing.T) {
	server := testServer()
	manager, err := push.NewManager(t.TempDir(), server.logger)
	if err != nil {
		t.Fatal(err)
	}
	server.pushM = manager
	policy := push.DefaultDevicePolicy("phone", "en")
	policy.Categories[push.CategoryFinished] = true
	if err := manager.SetPolicy(policy); err != nil {
		t.Fatal(err)
	}
	subscription := push.Subscription{Endpoint: "https://jmt17.google.com/fcm/send/x", DeviceID: "phone"}
	subscription.Keys.P256dh, subscription.Keys.Auth = "key", "auth"
	if err := manager.Subscribe(subscription); err != nil {
		t.Fatal(err)
	}

	queuedAfter := func(status string) []push.Category {
		server.publishHcTransitions(hc.Snapshot{Agents: []*coordinator.AgentState{{
			PaneID: "hc:t1", TerminalID: "t1", Generation: 1, Status: status,
		}}})
		var categories []push.Category
		for _, key := range manager.RecoveredKeys() {
			categories = append(categories, key.Category)
		}
		return categories
	}
	for _, step := range []struct {
		status string
		want   []push.Category
	}{
		{"working", nil},
		{"done", []push.Category{push.CategoryFinished}},
		{"working", nil}, // resumed before delivery: nothing left to say
		{"blocked", []push.Category{push.CategoryAttention}},
		{"idle", nil},
	} {
		got := queuedAfter(step.status)
		if len(got) != len(step.want) || (len(got) == 1 && got[0] != step.want[0]) {
			t.Fatalf("after %q queue = %v, want %v", step.status, got, step.want)
		}
	}
}
