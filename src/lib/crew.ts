import type { BotId } from "./bots";

export type LaneId =
  | "strategy"
  | "research"
  | "frontend"
  | "backend"
  | "marketing"
  | "brand"
  | "ops"
  | "review";

export type ArtifactStatus = "ready" | "blocked" | "draft";

export type TaskStatus = "open" | "doing" | "done";

export type CrewTask = {
  id: string;
  title: string;
  lane: LaneId;
  status: TaskStatus;
};

export type CrewArtifact = {
  lane: LaneId;
  title: string;
  body: string;
  status: ArtifactStatus;
  updatedAt: number;
};

export type CrewTurn = {
  id: string;
  author: "user" | BotId;
  lane?: LaneId;
  content: string;
  streaming?: boolean;
  createdAt: number;
};

export type CrewProject = {
  id: string;
  name: string;
  brief: string;
  lanes: LaneId[];
  turns: CrewTurn[];
  artifacts: CrewArtifact[];
  tasks: CrewTask[];
  siteHtml?: string;
  createdAt: number;
  updatedAt: number;
};

export type LaneDef = {
  id: LaneId;
  label: string;
  botId: BotId;
  hint: string;
  pass: string;
};

export const LANES: LaneDef[] = [
  {
    id: "strategy",
    label: "Strategy",
    botId: "kite",
    hint: "Wedge, offer, risk",
    pass: "Name the wedge, the offer, who it is not for, the 90-day motion, and the risk that kills it. End with the single next action for another lane.",
  },
  {
    id: "research",
    label: "Research",
    botId: "veda",
    hint: "Known, contested, next",
    pass: "Write what the others can trust. Question, what is known, what is contested, and what the next lane should assume.",
  },
  {
    id: "frontend",
    label: "Frontend",
    botId: "forge",
    hint: "Screens and type",
    pass: "Specify the interface: type, color, the rooms of the page, and what you are refusing. Do not output HTML. Name what the backend must provide.",
  },
  {
    id: "backend",
    label: "Backend",
    botId: "anvil",
    hint: "Data and APIs",
    pass: "Specify the system behind the page: the record, the endpoint, validation, and what you are not building. Small enough to ship this week.",
  },
  {
    id: "marketing",
    label: "Marketing",
    botId: "scribe",
    hint: "Lines we will say",
    pass: "Write the lines the page and the founders will actually use. 12 words, 40 words, and the hero line. Say what you cut.",
  },
  {
    id: "brand",
    label: "Brand",
    botId: "muse",
    hint: "Look and mood",
    pass: "Direct the look: type, named colors, and a mood from outside SaaS. One recommendation, and what you refused.",
  },
  {
    id: "ops",
    label: "Operations",
    botId: "relay",
    hint: "This week",
    pass: "Definition of done, this week's list, and the single next move. Owners can be the bots already in the room.",
  },
  {
    id: "review",
    label: "Review",
    botId: "sentinel",
    hint: "What must not ship",
    pass: "Review the shared artifacts. Severity order. Use STATUS blocked if something must not ship. Name the lane that should change.",
  },
];

export const LANE_ORDER: LaneId[] = LANES.map((l) => l.id);

export const PRESETS: { id: string; label: string; detail: string; lanes: LaneId[] }[] = [
  {
    id: "product",
    label: "Product",
    detail: "Strategy, build, words, review",
    lanes: ["strategy", "frontend", "backend", "marketing", "review"],
  },
  {
    id: "launch",
    label: "Launch",
    detail: "Research through the week",
    lanes: ["strategy", "research", "marketing", "brand", "ops"],
  },
  {
    id: "build",
    label: "Build",
    detail: "Frontend, backend, review",
    lanes: ["frontend", "backend", "review"],
  },
  {
    id: "full",
    label: "Full crew",
    detail: "Every specialist, in order",
    lanes: LANE_ORDER,
  },
];

export function findLane(id?: string | null): LaneDef {
  return LANES.find((l) => l.id === id) ?? LANES[0];
}

export function orderedLanes(lanes: LaneId[]): LaneDef[] {
  return LANE_ORDER.map((id) => findLane(id)).filter((l) => lanes.includes(l.id));
}

export function nextLane(lanes: LaneId[], current: LaneId): LaneDef | undefined {
  const order = orderedLanes(lanes);
  const i = order.findIndex((l) => l.id === current);
  if (i === -1) return order[0];
  return order[i + 1] ?? order.find((l) => l.id !== current);
}

export const SEED_CREW: CrewProject[] = [];

export function parseArtifact(
  text: string,
  fallbackTitle: string,
): { title: string; body: string; status: ArtifactStatus; isArtifact: boolean } {
  const titleLine = text.match(/^TITLE:\s*(.+)$/m);
  const statusLine = text.match(/^STATUS:\s*(ready|blocked|draft)\b/im);
  const note = /^NOTE:/m.test(text) && !titleLine;
  if (note || !titleLine) {
    const heading = text.match(/^#\s+(.+)$/m);
    return {
      title: (heading?.[1] ?? fallbackTitle).slice(0, 80),
      body: text.trim(),
      status: (statusLine?.[1].toLowerCase() as ArtifactStatus) ?? "ready",
      isArtifact: false,
    };
  }
  const fence = text.indexOf("---");
  const body = (fence >= 0 ? text.slice(fence + 3) : text.replace(titleLine[0], "")).trim();
  const status = (statusLine?.[1].toLowerCase() as ArtifactStatus) ?? "ready";
  return {
    title: titleLine[1].trim().slice(0, 80),
    body: body || text.trim(),
    status,
    isArtifact: true,
  };
}

export function laneState(project: CrewProject, lane: LaneId): ArtifactStatus | "empty" {
  return project.artifacts.find((a) => a.lane === lane)?.status ?? "empty";
}

export function boardText(project: CrewProject) {
  const parts = [
    `# ${project.name}`,
    project.brief,
    ...orderedLanes(project.lanes).map((lane) => {
      const artifact = project.artifacts.find((a) => a.lane === lane.id);
      const head = `## ${lane.label}`;
      if (!artifact) return `${head}\nNothing yet.`;
      return `${head} · ${artifact.title} (${artifact.status})\n${artifact.body}`;
    }),
  ];
  const open = project.tasks.filter((t) => t.status !== "done");
  if (open.length) {
    parts.push(
      `## Open work\n${open.map((t) => `- ${findLane(t.lane).label}: ${t.title} (${t.status})`).join("\n")}`,
    );
  }
  return parts.join("\n\n");
}

export function sharedDigest(project: CrewProject, except?: LaneId) {
  const parts = orderedLanes(project.lanes)
    .map((lane) => project.artifacts.find((a) => a.lane === lane.id))
    .filter((a): a is CrewArtifact => Boolean(a && a.lane !== except))
    .map((a) => {
      const lane = findLane(a.lane);
      return `### ${lane.label} · ${a.title} (${a.status})\n${a.body.slice(0, 700)}`;
    });
  const talk = project.turns
    .filter((t) => !t.streaming && t.content.trim())
    .slice(-6)
    .map((t) => {
      const who = t.author === "user" ? "User" : t.author;
      return `${who}: ${t.content.replace(/\s+/g, " ").slice(0, 320)}`;
    });
  const open = project.tasks
    .filter((t) => t.status !== "done")
    .map((t) => `- ${findLane(t.lane).label} · ${t.title} (${t.status})`);
  return [
    ...parts,
    open.length ? `Open work:\n${open.join("\n")}` : "",
    talk.length ? `Recent talk:\n${talk.join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n\n")
    .slice(0, 7000);
}
