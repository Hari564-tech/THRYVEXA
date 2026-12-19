import assert from "node:assert/strict";
import test from "node:test";
import { knowledgeDigest, sanitizeSnapshot } from "./workspace-schema.ts";

test("sanitize drops secrets-shaped fields and keeps valid THRYVEXA workspace entries", () => {
  const result = sanitizeSnapshot({
    conversations: [
      {
        id: "c_1",
        title: "Launch",
        preview: "Three moves",
        mode: "chat",
        agentId: "planner",
        updatedAt: 10,
        messages: [
          {
            id: "m_1",
            role: "user",
            content: "What ships this week?",
            createdAt: 10,
            token: "sk-secret",
          },
        ],
      },
    ],
    sites: [],
    knowledge: [{ id: "k_1", title: "Doctrine", body: "No invented customers.", updatedAt: 4 }],
    projects: [
      {
        id: "p_1",
        name: "THRYVEXA Launch",
        status: "Strategy",
        agentId: "architect",
        prompt: "Three moves.",
        updatedAt: 5,
      },
      {
        id: "p_bad",
        name: "Invalid",
        status: "Open",
        agentId: "nonexistent-agent",
        prompt: "Should drop.",
        updatedAt: 5,
      },
    ],
    apiKeys: { openai: "sk-should-never-persist" },
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.conversations[0]?.agentId, "planner");
  assert.equal(result.value.projects.length, 1);
  assert.equal(result.value.projects[0]?.agentId, "architect");
  assert.equal("apiKeys" in result.value, false);
  assert.equal("token" in result.value.conversations[0].messages[0], false);
  assert.equal(result.value.knowledge[0]?.title, "Doctrine");
});

test("knowledge digest prefers a note that matches the question", () => {
  const text = knowledgeDigest(
    [
      { id: "a", title: "Design system", body: "Near-black field and hairline borders.", updatedAt: 1 },
      { id: "b", title: "Launch GTM", body: "No ads before five founders return.", updatedAt: 2 },
    ],
    "Should we run advertising before founders return?",
  );
  assert.match(text, /Launch GTM/);
  assert.doesNotMatch(text, /Design system/);
});
