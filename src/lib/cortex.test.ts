import assert from "node:assert/strict";
import test from "node:test";
import { answerLocally, isSocial, siteTitle } from "./cortex.ts";

test("hi is social and gets a greeting", () => {
  assert.equal(isSocial("hi"), true);
  assert.equal(isSocial("Hello!"), true);
  assert.equal(isSocial("build a website for a studio"), false);
  const answer = answerLocally({
    messages: [{ role: "user", content: "hi" }],
    botId: "core",
    mode: "chat",
  });
  assert.match(answer.text, /I'm TYC/);
  assert.equal(answer.engine, "local");
});

test("website briefs include a full document", () => {
  const answer = answerLocally({
    messages: [{ role: "user", content: "Build a landing page for a ceramic studio called Kiln" }],
    botId: "forge",
    mode: "build",
    tools: { web: false, think: false, build: true },
  });
  assert.match(answer.text, /<!DOCTYPE html>/);
  assert.match(answer.text, /Kiln/);
  assert.doesNotMatch(answer.text, /<script/i);
});

test("crew pass emits an artifact header", () => {
  const answer = answerLocally({
    messages: [{ role: "user", content: "Write your lane." }],
    botId: "veda",
    crew: { project: "Fieldglass", brief: "A quiet studio page.", lane: "Research", owner: "Veda", intent: "pass" },
  });
  assert.match(answer.text, /^TITLE:/);
  assert.match(answer.text, /STATUS: ready/);
});

test("siteTitle strips keywords only on word boundaries so words like workspaces never truncate to Worksp Ces", () => {
  assert.equal(siteTitle("Build a website for workspaces"), "Workspaces");
  assert.equal(siteTitle("Create a homepage for teams"), "Teams");
  assert.doesNotMatch(siteTitle("Manage modern workspaces"), /worksp\s+ces/i);
});
