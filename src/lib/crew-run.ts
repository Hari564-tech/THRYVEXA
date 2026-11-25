import { toast } from "sonner";
import { streamChat } from "./ai-client";
import { findBot } from "./bots";
import {
  findLane,
  orderedLanes,
  parseArtifact,
  sharedDigest,
  type LaneId,
} from "./crew";
import { activeCrew, useCrew } from "./crew-store";
import { currentWorkspaceBrief } from "./integrations-store";
import { seatsForMessage, isBuildOrAssignRequest, type GroupStep } from "./group";
import { siteTitleFrom, extractHtml } from "./parse-site";
import { useTYC } from "./store";

let activeAbort: AbortController | null = null;
let stopRequested = false;

export function stopCrew() {
  stopRequested = true;
  activeAbort?.abort();
}

function projectOrBail(projectId: string) {
  return useCrew.getState().projects.find((p) => p.id === projectId);
}

async function speak(opts: {
  projectId: string;
  lane?: LaneId;
  botId: ReturnType<typeof findLane>["botId"];
  intent: "pass" | "ask" | "ship";
  user: string;
  tools?: { web: boolean; think: boolean; build: boolean };
  mode?: "chat" | "build" | "think";
}) {
  const project = projectOrBail(opts.projectId);
  if (!project) return { text: "", aborted: true, tokens: 0 };
  const bot = findBot(opts.botId);
  const turnId = useCrew.getState().pushTurn(opts.projectId, {
    author: opts.botId,
    lane: opts.lane,
    content: "",
    streaming: true,
  });
  useCrew.getState().setRun(true, opts.lane ?? null, bot.phases[0]);
  const abort = new AbortController();
  activeAbort = abort;
  let acc = "";
  const started = performance.now();
  try {
    const fresh = projectOrBail(opts.projectId) ?? project;
    const result = await streamChat({
      messages: [{ role: "user", content: opts.user }],
      mode: opts.mode ?? bot.mode,
      tools: opts.tools ?? { web: false, think: false, build: false },
      model: useTYC.getState().model,
      botId: opts.botId,
      workspace: currentWorkspaceBrief(),
      signal: abort.signal,
      crew: {
        project: fresh.name,
        brief: fresh.brief,
        lane: opts.lane ? findLane(opts.lane).label : "Room",
        owner: bot.name,
        shared: sharedDigest(fresh, opts.intent === "pass" ? opts.lane : undefined),
        intent: opts.intent,
      },
      onDelta: (chunk) => {
        acc += chunk;
        useCrew.getState().setRun(true, opts.lane ?? null, "Writing");
        useCrew.getState().patchTurn(opts.projectId, turnId, acc, true);
      },
      onStatus: (phase) => {
        if (useCrew.getState().phase !== "Writing") useCrew.getState().setRun(true, opts.lane ?? null, phase);
      },
    });
    const text = result.text || acc;
    useCrew.getState().patchTurn(opts.projectId, turnId, text, false);
    useTYC.getState().recordUsage(result.tokens, (performance.now() - started) / 1000);
    return { text, aborted: result.aborted, tokens: result.tokens };
  } catch (err) {
    if (abort.signal.aborted) {
      useCrew.getState().patchTurn(opts.projectId, turnId, acc || "Stopped.", false);
      return { text: acc, aborted: true, tokens: 0 };
    }
    const message = err instanceof Error ? err.message : "The crew could not finish that.";
    useCrew.getState().patchTurn(opts.projectId, turnId, message, false);
    toast.error(message);
    return { text: "", aborted: true, tokens: 0 };
  } finally {
    if (activeAbort === abort) activeAbort = null;
  }
}

export async function runCrew(projectId: string, mode: "all" | "open" = "open") {
  const store = useCrew.getState();
  if (store.running || useTYC.getState().isThinking) return;
  const project = store.projects.find((p) => p.id === projectId);
  if (!project || !project.lanes.length) return;
  const lanes = orderedLanes(project.lanes);
  const queue =
    mode === "all"
      ? lanes
      : lanes.filter((lane) => {
          const artifact = project.artifacts.find((a) => a.lane === lane.id);
          return !artifact || artifact.status !== "ready";
        });
  if (!queue.length) {
    toast.message("Every lane is ready. Run the full crew if you want them rewritten.");
    return;
  }
  stopRequested = false;
  store.setRun(true, queue[0].id, "Gathering the crew");
  try {
    for (const lane of queue) {
      if (stopRequested) break;
      const spoken = await speak({
        projectId,
        lane: lane.id,
        botId: lane.botId,
        intent: "pass",
        user: `Do your ${lane.label} pass now. ${lane.pass} Read the shared board first. Do not redo another lane's job. If Review marked something blocked, do not repeat that claim.`,
      });
      if (spoken.aborted || stopRequested) break;
      if (!spoken.text) continue;
      const parsed = parseArtifact(spoken.text, `${lane.label} note`);
      const body = parsed.isArtifact ? parsed.body : spoken.text;
      const last = projectOrBail(projectId)?.turns.at(-1);
      if (last && parsed.isArtifact) useCrew.getState().patchTurn(projectId, last.id, body, false);
      useCrew.getState().upsertArtifact(projectId, {
        lane: lane.id,
        title: parsed.isArtifact ? parsed.title : `${lane.label} note`,
        body,
        status: parsed.isArtifact ? parsed.status : "ready",
      });
    }
  } finally {
    useCrew.getState().setRun(false, null, "");
  }
}

export async function askCrew(
  projectId: string,
  content: string,
  target: "room" | LaneId,
  display?: string,
) {
  const text = content.trim();
  if (!text) return;
  const store = useCrew.getState();
  if (store.running || useTYC.getState().isThinking) return;
  const project = store.projects.find((p) => p.id === projectId);
  if (!project) return;
  const lane = target === "room" ? undefined : findLane(target);
  if (lane && !project.lanes.includes(lane.id)) {
    useCrew.getState().setLanes(projectId, [...project.lanes, lane.id]);
  }
  store.pushTurn(projectId, {
    author: "user",
    lane: lane?.id,
    content: (display ?? text).trim(),
  });
  const botId = lane?.botId ?? "core";
  stopRequested = false;
  store.setRun(true, lane?.id ?? null, "Reading the board");
  try {
    const spoken = await speak({
      projectId,
      lane: lane?.id,
      botId,
      intent: "ask",
      user: text,
    });
    if (!spoken.aborted && spoken.text && lane) {
      const parsed = parseArtifact(spoken.text, lane.label);
      if (parsed.isArtifact) {
        const last = projectOrBail(projectId)?.turns.at(-1);
        if (last) useCrew.getState().patchTurn(projectId, last.id, parsed.body, false);
        useCrew.getState().upsertArtifact(projectId, {
          lane: lane.id,
          title: parsed.title,
          body: parsed.body,
          status: parsed.status,
        });
      }
    }
  } finally {
    useCrew.getState().setRun(false, null, "");
  }
}

export async function readRoom(projectId: string) {
  return askCrew(
    projectId,
    "Read the shared board. In under 160 words: what is already decided, what is blocked, and the single next lane that should move. Do not rewrite artifacts. Do not emit a TITLE line.",
    "room",
    "Read the room.",
  );
}

export async function standup(projectId: string) {
  const project = projectOrBail(projectId);
  if (!project) return;
  if (!project.lanes.includes("ops")) {
    useCrew.getState().setLanes(projectId, [...project.lanes, "ops"]);
  }
  return askCrew(
    projectId,
    "Sequence the shared board. Definition of done, this week's list, owners are the bots already in the room, and the single next move. Use TITLE / STATUS / --- so the Operations artifact replaces itself.",
    "ops",
    "Sequence this week.",
  );
}

export async function handoff(projectId: string, from: LaneId, to: LaneId) {
  const project = projectOrBail(projectId);
  if (!project || useCrew.getState().running) return;
  const source = project.artifacts.find((a) => a.lane === from);
  const excerpt = source ? `${source.title}\n${source.body.slice(0, 900)}` : project.brief;
  if (!project.lanes.includes(to)) {
    useCrew.getState().setLanes(projectId, [...project.lanes, to]);
  }
  await askCrew(
    projectId,
    `Hand-off from ${findLane(from).label}. Update your own artifact from this shared work:\n\n${excerpt}\n\nUse TITLE / STATUS / --- so the board replaces your lane.`,
    to,
    `Hand ${findLane(from).label} to ${findLane(to).label}.`,
  );
}

export async function shipCrewPage(projectId: string) {
  if (useCrew.getState().running || useTYC.getState().isThinking) return;
  const project = projectOrBail(projectId);
  if (!project) return;
  const blocked = project.artifacts.some((a) => a.status === "blocked" && project.lanes.includes(a.lane));
  if (blocked) {
    toast.message("A lane is blocked. Forge was told to leave that claim out.");
  }
  stopRequested = false;
  useCrew.getState().setRun(true, "frontend", "Composing the page");
  try {
    const spoken = await speak({
      projectId,
      lane: "frontend",
      botId: "forge",
      intent: "ship",
      mode: "build",
      tools: { web: false, think: false, build: true },
      user: `Ship the one-page site for ${project.name}. Use the shared board. Do not invent a different company. Do not add claims Review marked blocked.`,
    });
    if (spoken.aborted || !spoken.text) return;
    const html = extractHtml(spoken.text);
    if (!html) {
      toast.error("Forge replied, but the page was incomplete. Try Ship page again.");
      return;
    }
    const title = siteTitleFrom(html, project.name);
    useCrew.getState().setSite(projectId, html);
    useTYC.getState().saveSite({ title, html, prompt: project.brief });
    useTYC.getState().setPreview(html, title);
    const turn = activeCrew()?.turns.at(-1);
    if (turn && turn.author === "forge") {
      useCrew.getState().patchTurn(
        projectId,
        turn.id,
        `Shipped “${title}”. The page is on the board and in Sites.`,
        false,
      );
    }
  } finally {
    useCrew.getState().setRun(false, null, "");
  }
}

export async function runGroupRound(projectId: string, intro: string, steps: GroupStep[]) {
  const store = useCrew.getState();
  if (store.running || useTYC.getState().isThinking) return;
  const project = store.projects.find((p) => p.id === projectId);
  if (!project || !steps.length) return;
  const needed = steps.map((step) => step.lane).filter((lane) => !project.lanes.includes(lane));
  if (needed.length) {
    useCrew.getState().setLanes(projectId, [...project.lanes, ...needed]);
  }
  stopRequested = false;
  store.pushTurn(projectId, { author: "user", content: intro });
  store.setRun(true, steps[0].lane, "Gathering the group");
  try {
    for (let i = 0; i < steps.length; i++) {
      if (stopRequested) break;
      const step = steps[i];
      const lane = findLane(step.lane);
      const spoken = await speak({
        projectId,
        lane: step.lane,
        botId: lane.botId,
        intent: "pass",
        user: `${step.user} This is seat ${i + 1} of ${steps.length}. Read the shared board and what the other seats just wrote. Do not redo their job.`,
      });
      if (spoken.aborted || stopRequested) break;
      if (!spoken.text) continue;
      commitLane(projectId, step.lane, spoken.text, true);
    }
  } finally {
    useCrew.getState().setRun(false, null, "");
  }
}

export async function assignAndBuildGroupProject(projectId: string, instruction?: string) {
  const store = useCrew.getState();
  if (store.running || useTYC.getState().isThinking) return;
  const project = projectOrBail(projectId);
  if (!project) return;

  const text = instruction?.trim() || project.brief || project.name;
  stopRequested = false;

  const coreLanes: LaneId[] = ["strategy", "frontend", "backend", "review"];
  const needed = coreLanes.filter((l) => !project.lanes.includes(l));
  if (needed.length) {
    useCrew.getState().setLanes(projectId, [...project.lanes, ...needed]);
  }

  store.pushTurn(projectId, {
    author: "user",
    content: instruction?.trim() || `Assign the work and build the project: ${project.name}`,
  });

  const tasksToAssign: { title: string; lane: LaneId }[] = [
    { title: `Define product wedge, user flow & architecture for ${project.name}`, lane: "strategy" },
    { title: `Design interactive UI layout, styling & screen hierarchy`, lane: "frontend" },
    { title: `Specify data schemas, API routes & state contracts`, lane: "backend" },
    { title: `QA audit, edge case verification & error handling`, lane: "review" },
  ];

  for (const t of tasksToAssign) {
    const exists = project.tasks.some((existing) => existing.lane === t.lane && existing.status !== "done");
    if (!exists) {
      store.addTask(projectId, t);
    }
  }

  store.setRun(true, "strategy", "Assigning tasks across the crew");

  try {
    // 1. TYC Core coordinates and announces the plan
    await speak({
      projectId,
      botId: "core",
      intent: "ask",
      user: [
        `You are TYC coordinating the group build for "${project.name}".`,
        `Brief: ${project.brief}`,
        `User instruction: ${text}`,
        "Break down the goals and announce task assignments for Strategy (@Kite), Frontend (@Forge), Backend (@Anvil), and QA (@Sentinel).",
        "Explain what each seat owns in under 120 words. State that execution starts immediately and Forge will ship the live preview once specs are ready.",
      ].join("\n"),
    });

    if (stopRequested) return;

    // 2. Each specialist produces their technical artifact
    const specialistPasses: { lane: LaneId; botId: ReturnType<typeof findLane>["botId"]; instruction: string }[] = [
      {
        lane: "strategy",
        botId: "kite",
        instruction: [
          `You are Kite. Lead product strategy for "${project.name}".`,
          `User goal: ${text}. Brief: ${project.brief}.`,
          "Define the product wedge, target user, core interactive features, and 90-day execution milestones.",
          "State the exact requirements that Forge (Frontend) and Anvil (Backend) must implement.",
          "Use exactly this shape:\nTITLE: Product Strategy & Wedge\nSTATUS: ready\n---\n<your strategy>",
        ].join(" "),
      },
      {
        lane: "frontend",
        botId: "forge",
        instruction: [
          `You are Forge. Lead the frontend architecture for "${project.name}".`,
          "Read Kite's strategy on the board.",
          "Specify the screen views, component hierarchy, design tokens (fonts, colors), interactive states, and what data you need from Anvil's API.",
          "Do not output HTML yet. Keep it concrete.",
          "Use exactly this shape:\nTITLE: Frontend Architecture\nSTATUS: ready\n---\n<your frontend spec>",
        ].join(" "),
      },
      {
        lane: "backend",
        botId: "anvil",
        instruction: [
          `You are Anvil. Lead the backend system design for "${project.name}".`,
          "Read Kite and Forge before you write.",
          "Specify the database tables/models, REST/API endpoints, input validation, and rejection boundaries.",
          "Use exactly this shape:\nTITLE: Backend API & Data Schema\nSTATUS: ready\n---\n<your backend spec>",
        ].join(" "),
      },
      {
        lane: "review",
        botId: "sentinel",
        instruction: [
          `You are Sentinel. Audit the project specifications for "${project.name}".`,
          "Inspect Kite, Forge, and Anvil's notes. Verify contract alignment between frontend and backend.",
          "List QA checks and confirm the system is ready to compile and ship.",
          "Use exactly this shape:\nTITLE: QA Audit & Verification\nSTATUS: ready\n---\n<your review note>",
        ].join(" "),
      },
    ];

    for (const pass of specialistPasses) {
      if (stopRequested) break;
      const curProj = projectOrBail(projectId) ?? project;
      const t = curProj.tasks.find((task) => task.lane === pass.lane && task.status === "open");
      if (t) store.cycleTask(projectId, t.id); // open -> doing

      const spoken = await speak({
        projectId,
        lane: pass.lane,
        botId: pass.botId,
        intent: "pass",
        user: pass.instruction,
      });

      if (spoken.aborted || stopRequested) break;
      if (spoken.text) {
        commitLane(projectId, pass.lane, spoken.text, true);
        const updProj = projectOrBail(projectId) ?? project;
        const doingTask = updProj.tasks.find((task) => task.lane === pass.lane && task.status === "doing");
        if (doingTask) store.cycleTask(projectId, doingTask.id); // doing -> done
      }
    }

    if (stopRequested) return;

    // 3. Forge compiles and ships the live application
    toast.message("Specifications complete. Forge is now building and shipping the live project...");
    await shipCrewPage(projectId);
  } finally {
    useCrew.getState().setRun(false, null, "");
  }
}

export async function talkToGroup(projectId: string, content: string, target: "room" | LaneId) {
  const text = content.trim();
  if (!text) return;
  if (target !== "room") {
    if (target === "frontend" && isBuildOrAssignRequest(text)) {
      return shipCrewPage(projectId);
    }
    return askCrew(projectId, text, target);
  }
  const store = useCrew.getState();
  if (store.running || useTYC.getState().isThinking) return;
  const project = projectOrBail(projectId);
  if (!project) return;

  if (isBuildOrAssignRequest(text)) {
    return assignAndBuildGroupProject(projectId, text);
  }

  const lanes = seatsForMessage(text);
  stopRequested = false;
  store.pushTurn(projectId, { author: "user", content: text });
  store.setRun(true, lanes[0] ?? null, "Reading the group");
  try {
    if (!lanes.length) {
      await speak({
        projectId,
        botId: "core",
        intent: "ask",
        user: `${text}\n\nYou are TYC in the group chat. Answer in under 120 words. Name the one specialist who should move next. Do not emit a TITLE line.`,
      });
      return;
    }
    const needed = lanes.filter((lane) => !project.lanes.includes(lane));
    if (needed.length) useCrew.getState().setLanes(projectId, [...project.lanes, ...needed]);
    for (const laneId of lanes) {
      if (stopRequested) break;
      const lane = findLane(laneId);
      const spoken = await speak({
        projectId,
        lane: laneId,
        botId: lane.botId,
        intent: "ask",
        user: `The group was just told:\n${text}\n\nReply in the shared chat in under 140 words. React to what the other seats just said. Ask one of them for something specific if you are blocked. Only emit TITLE / STATUS / --- if you are replacing your ${lane.label} note.`,
      });
      if (spoken.aborted || stopRequested) break;
      if (!spoken.text) continue;
      commitLane(projectId, laneId, spoken.text, false);
    }
  } finally {
    useCrew.getState().setRun(false, null, "");
  }
}

function commitLane(projectId: string, lane: LaneId, text: string, force: boolean) {
  const parsed = parseArtifact(text, `${findLane(lane).label} note`);
  if (!parsed.isArtifact && !force) return;
  const body = parsed.isArtifact ? parsed.body : text;
  const last = projectOrBail(projectId)?.turns.at(-1);
  if (last && parsed.isArtifact) useCrew.getState().patchTurn(projectId, last.id, body, false);
  useCrew.getState().upsertArtifact(projectId, {
    lane,
    title: parsed.isArtifact ? parsed.title : `${findLane(lane).label} note`,
    body,
    status: parsed.isArtifact ? parsed.status : "ready",
  });
}
