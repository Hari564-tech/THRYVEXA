import assert from "node:assert/strict";
import test from "node:test";
import { knowledgeDigest, sanitizeSnapshot } from "./workspace-schema.ts";

test("sanitize drops secrets-shaped fields and keeps a crew note", () => {
  const result = sanitizeSnapshot({
    conversations: [
      {
        id: "c_1",
        title: "Launch",
        preview: "Three moves",
        mode: "chat",
        botId: "kite",
        updatedAt: 10,
        messages: [{ id: "m_1", role: "user", content: "What ships this week?", createdAt: 10, token: "sk-secret" }],
      },
    ],
    sites: [],
    crew: [
      {
        id: "crew_1",
        name: "Launch",
        brief: "Ship the page",
        lanes: ["strategy", "not-a-lane"],
        turns: [],
        artifacts: [],
        tasks: [{ id: "task_1", title: "Write the offer", lane: "strategy", status: "open" }],
        createdAt: 10,
        updatedAt: 11,
      },
    ],
    crewActiveId: "crew_1",
    knowledge: [{ id: "k_1", title: "Doctrine", body: "No invented customers.", updatedAt: 4 }],
    projects: [{ id: "p_1", name: "TYC Launch", status: "Strategy", botId: "kite", prompt: "Three moves.", updatedAt: 5 }],
    apps: ["github", "not-an-app"],
    datadog: { apiKey: "should-never-persist" },
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.apps.length, 1);
  assert.equal(result.value.apps[0], "github");
  assert.equal(result.value.crew[0]?.lanes.length, 1);
  assert.equal(result.value.crew[0]?.tasks[0]?.title, "Write the offer");
  assert.equal("datadog" in result.value, false);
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
