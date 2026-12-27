package hc

import (
	"crypto/sha256"
	"encoding/json"
)

// snapshotFingerprint hashes everything the phone renders so polls that
// produce identical output do not re-broadcast.
func snapshotFingerprint(s Snapshot) string {
	type agentKey struct {
		PaneID      string `json:"p"`
		Status      string `json:"st"`
		TabID       string `json:"ti"`
		TabLabel    string `json:"tl"`
		WorkspaceID string `json:"w"`
		SessionName string `json:"sn"`
		Agent       string `json:"a"`
		Name        string `json:"n"`
		Cwd         string `json:"c"`
		Focused     bool   `json:"f"`
		Role        string `json:"r"`
		Model       string `json:"m"`
		Effort      string `json:"e"`
		Attention   string `json:"at"`
		Prompt      string `json:"pr"`
		History     bool   `json:"h"`
	}
	agents := make([]agentKey, 0, len(s.Agents))
	for _, a := range s.Agents {
		if a == nil {
			continue
		}
		agents = append(agents, agentKey{
			PaneID: a.PaneID, Status: a.Status, TabID: a.TabID,
			TabLabel: a.TabLabel, WorkspaceID: a.WorkspaceID,
			SessionName: a.SessionName, Agent: a.Agent, Name: a.Name,
			Cwd: a.Cwd, Focused: a.Focused,
			Role: a.AgentRole, Model: a.AgentModel, Effort: a.AgentEffort,
			Attention: string(a.AttentionKind), Prompt: a.Prompt,
			History: a.ConversationHistoryAvailable,
		})
	}
	encoded, err := json.Marshal(struct {
		Available bool       `json:"a"`
		Message   string     `json:"m"`
		ServerID  string     `json:"s"`
		Machines  []string   `json:"mc"`
		Spaces    []Space    `json:"sp"`
		Agents    []agentKey `json:"ag"`
	}{
		Available: s.Available, Message: s.Message, ServerID: s.ServerID,
		Machines: s.Machines, Spaces: s.Spaces, Agents: agents,
	})
	if err != nil {
		return ""
	}
	sum := sha256.Sum256(encoded)
	return string(sum[:])
}
