import { findBot } from "./bots";
import { LANES, type LaneId } from "./crew";

export type GroupActionId = "share" | "bugs" | "ux" | "best" | "build";

export type GroupStep = {
  lane: LaneId;
  user: string;
};

export type GroupAction = {
  id: GroupActionId;
  label: string;
  detail: string;
  intro: string;
  steps: GroupStep[];
};

const ARTIFACT = "Use exactly this shape so the shared project updates:\nTITLE: <six words or fewer>\nSTATUS: ready\n---\n<the note>";

const BLOCKED =
  "Use exactly this shape so the shared project updates:\nTITLE: <six words or fewer>\nSTATUS: blocked or ready\n---\n<the note>";

export const GROUP_LANES: LaneId[] = ["strategy", "frontend", "backend", "marketing", "brand", "review"];

export const SHARE_SLOTS: { lane: LaneId; label: string; hint: string }[] = [
  { lane: "frontend", label: "Frontend", hint: "Screens, type, states" },
  { lane: "backend", label: "Backend", hint: "Records and the API" },
  { lane: "marketing", label: "Marketing", hint: "Lines we will say" },
  { lane: "brand", label: "UI & UX", hint: "Look, flow, friction" },
  { lane: "review", label: "Bugs", hint: "What must not ship" },
];

export const GROUP_ACTIONS: GroupAction[] = [
  {
    id: "share",
    label: "Share the work",
    detail: "Frontend, backend, and marketing each post what they own",
    intro: "Share the work. Frontend, backend, and marketing — put your part on the project.",
    steps: [
      {
        lane: "frontend",
        user: [
          "You are Forge in a group working on one project. Anvil owns backend. Scribe owns marketing.",
          "Post only your share: the screens, the type and color, what you need from Anvil, and what you need Scribe to write.",
          "Do not output HTML. Do not do their jobs.",
          ARTIFACT,
        ].join(" "),
      },
      {
        lane: "backend",
        user: [
          "You are Anvil. Read Forge before you write.",
          "Post the record, the endpoint, validation, the rejects, and any promise marketing must not make.",
          "Small enough to ship this week. No architecture tour.",
          ARTIFACT,
        ].join(" "),
      },
      {
        lane: "marketing",
        user: [
          "You are Scribe. Read Forge and Anvil before you write.",
          "Post a 12-word line, the hero line, and the claim you are cutting because the product cannot keep it.",
          ARTIFACT,
        ].join(" "),
      },
    ],
  },
  {
    id: "bugs",
    label: "Fix the bugs",
    detail: "Sentinel finds them. Forge and Anvil patch the project",
    intro: "Find the bugs in this project and fix them together.",
    steps: [
      {
        lane: "review",
        user: [
          "You are Sentinel. Read every shared note on this one project.",
          "List the bugs: broken contracts between frontend and backend, a flow that strands a first visit, and claims the product cannot keep.",
          "Severity order. Name the owner of each bug: Forge, Anvil, or Scribe.",
          BLOCKED,
        ].join(" "),
      },
      {
        lane: "frontend",
        user: [
          "You are Forge. Read Sentinel's bug list and fix only what is yours: screens, empty, loading, error, and anywhere a first visit gets stuck.",
          "Concrete changes. If a bug needs Anvil, name the exact field.",
          "Do not output HTML.",
          ARTIFACT,
        ].join(" "),
      },
      {
        lane: "backend",
        user: [
          "You are Anvil. Read Sentinel and Forge. Patch the contract: fields, rejects, and any promise the page made that the API will not do.",
          ARTIFACT,
        ].join(" "),
      },
    ],
  },
  {
    id: "ux",
    label: "Fix UI & UX",
    detail: "Muse directs the flow. Forge rebuilds the screens",
    intro: "Fix the UI and the UX. One direction, then rebuild the screens.",
    steps: [
      {
        lane: "brand",
        user: [
          "You are Muse. Direct the UI and UX of this one project.",
          "Cover hierarchy, type, the first action, the empty state, and the friction you are removing.",
          "One direction. Name what you refused. Do not output HTML.",
          ARTIFACT,
        ].join(" "),
      },
      {
        lane: "frontend",
        user: [
          "You are Forge. Apply Muse's direction. Rewrite the screens, the type, the color, and the empty, loading, and error states.",
          "Say what a first-time user can finish in one minute. Do not output HTML.",
          ARTIFACT,
        ].join(" "),
      },
      {
        lane: "review",
        user: [
          "You are Sentinel. Walk the flow as someone who has never seen the product.",
          "Block anything that strands them or still looks unfinished. Under 140 words.",
          BLOCKED,
        ].join(" "),
      },
    ],
  },
  {
    id: "best",
    label: "Make it the best",
    detail: "Strategy sets the bar. The others rewrite until it clears",
    intro: "Make this the best version of the brief. Set the bar, then rewrite.",
    steps: [
      {
        lane: "strategy",
        user: [
          "You are Kite. Set the bar for this project.",
          "Five checks a stranger could score: offer, interface, system, words, and what must not ship.",
          "What is merely fine does not pass.",
          ARTIFACT,
        ].join(" "),
      },
      {
        lane: "frontend",
        user: [
          "You are Forge. Rewrite the interface against Kite's checks and any UI note already on the board.",
          "Cut what is merely fine. Do not output HTML.",
          ARTIFACT,
        ].join(" "),
      },
      {
        lane: "backend",
        user: [
          "You are Anvil. Rewrite the system so every promise on the page has a field and a reject.",
          "Cut scope that does not serve Kite's checks.",
          ARTIFACT,
        ].join(" "),
      },
      {
        lane: "marketing",
        user: [
          "You are Scribe. Rewrite the lines so each one survives Kite's checks.",
          "Cut the claim that is merely fine, and say what you cut.",
          ARTIFACT,
        ].join(" "),
      },
    ],
  },
  {
    id: "build",
    label: "Assign work & Build",
    detail: "Break down into tasks, coordinate seats, and build live project",
    intro: "Assign work across the team, write specifications, and build the project.",
    steps: [
      {
        lane: "strategy",
        user: [
          "You are Kite. Define the product scope, core requirements, and wedge for this project.",
          "Be concrete. Name what Forge must build on the frontend and what Anvil must build on the backend.",
          ARTIFACT,
        ].join(" "),
      },
      {
        lane: "frontend",
        user: [
          "You are Forge. Read Kite's strategy. Specify the UI screen hierarchy, styling, states, and components.",
          "State clearly what you need from Anvil's backend. Do not output HTML yet.",
          ARTIFACT,
        ].join(" "),
      },
      {
        lane: "backend",
        user: [
          "You are Anvil. Read Kite and Forge. Specify the database models, API endpoints, validations, and rejection rules.",
          ARTIFACT,
        ].join(" "),
      },
      {
        lane: "review",
        user: [
          "You are Sentinel. Audit the specifications across strategy, frontend, and backend. Verify contracts align and list QA checks.",
          BLOCKED,
        ].join(" "),
      },
    ],
  },
];

export function findGroupAction(id: string) {
  return GROUP_ACTIONS.find((action) => action.id === id) ?? GROUP_ACTIONS[0];
}

export function isBuildOrAssignRequest(text: string): boolean {
  const t = text.toLowerCase();
  return /\b(build|create|make|develop|implement|ship|construct|assign|allocate|tasks?|work on|start project|start building|generate site|generate app|build project|build app|build website|new app|new website|new project)\b/.test(t);
}

export function seatsForMessage(text: string): LaneId[] {
  const t = text.toLowerCase();
  const mentioned: LaneId[] = [];
  for (const lane of LANES) {
    const name = findBot(lane.botId).name.toLowerCase();
    if (t.includes(`@${name}`)) mentioned.push(lane.id);
  }
  if (mentioned.length) return mentioned.slice(0, 4);
  if (/@tyc\b/.test(t)) return [];

  if (isBuildOrAssignRequest(t) || /\b(everyone|all of you|whole group|all bots|whole team|work together|team)\b/.test(t)) {
    return ["strategy", "frontend", "backend", "review"];
  }

  const hits: LaneId[] = [];
  const add = (id: LaneId) => {
    if (!hits.includes(id)) hits.push(id);
  };
  if (/\b(bug|bugs|broken|error|crash|fail|fix|issue|audit|qa)\b/.test(t)) add("review");
  if (/\b(ui|ux|interface|layout|usability|friction|empty state|wireframe)\b/.test(t)) add("brand");
  if (/\b(front|page|screen|component|css|html|button|view|web|site)\b/.test(t)) add("frontend");
  if (/\b(back|api|endpoint|schema|database|server|auth|model|table|route)\b/.test(t)) add("backend");
  if (/\b(copy|market|headline|tagline|launch|words|campaign|content)\b/.test(t)) add("marketing");
  if (/\b(strategy|offer|price|wedge|position|scope|goal)\b/.test(t)) add("strategy");
  if (/\b(research|competitor|benchmark|market)\b/.test(t)) add("research");
  if (/\b(week|sequence|owner|ops|schedule|milestone)\b/.test(t)) add("ops");
  if (/\b(look|type|color|brand|visual|font|palette)\b/.test(t)) add("brand");
  return hits.slice(0, 4);
}
