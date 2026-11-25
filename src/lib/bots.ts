import type { Mode, ToolFlags } from "./types";

export type BotId =
  | "core"
  | "veda"
  | "forge"
  | "anvil"
  | "kite"
  | "scribe"
  | "lens"
  | "sentinel"
  | "muse"
  | "relay";

export type BotMotion =
  | "core"
  | "veda"
  | "forge"
  | "anvil"
  | "kite"
  | "scribe"
  | "lens"
  | "sentinel"
  | "muse"
  | "relay";

export type BotJob = {
  id: string;
  title: string;
  detail: string;
  prompt: string;
};

export type TycBot = {
  id: BotId;
  name: string;
  role: string;
  purpose: string;
  motion: BotMotion;
  placeholder: string;
  mode: Mode;
  tools: Partial<ToolFlags>;
  phases: string[];
  system: string;
  jobs: BotJob[];
};

export const BOTS: TycBot[] = [
  {
    id: "core",
    name: "TYC",
    role: "General",
    purpose: "The house intelligence. Use it when the work does not belong to one specialist.",
    motion: "core",
    placeholder: "Ask TYC anything",
    mode: "chat",
    tools: {},
    phases: ["Thinking", "Analyzing", "Considering options", "Composing a reply"],
    system:
      "You are TYC, the general intelligence. Answer directly. If a specialist would do this better, say which one in a single line, then still do the work.",
    jobs: [
      {
        id: "brief",
        title: "Morning brief",
        detail: "What matters, what to ignore",
        prompt:
          "Write a founder morning brief: three things that matter today, two things to ignore, and one decision that should not wait. Keep it under 180 words.",
      },
      {
        id: "decide",
        title: "Decide this",
        detail: "A crisp recommendation",
        prompt:
          "I need a decision framework I can reuse. Give me a 5-question filter for 'should we build this?', then apply it to a premium AI workspace for founders and end with a yes or no.",
      },
      {
        id: "explain",
        title: "Explain simply",
        detail: "No jargon, no fluff",
        prompt:
          "Explain how a specialist AI bot differs from a general chatbot, in plain language a non-technical founder can repeat to an investor. Six sentences max.",
      },
    ],
  },
  {
    id: "veda",
    name: "Veda",
    role: "Research",
    purpose: "Maps a field, pressure-tests claims, and returns a brief you can act on.",
    motion: "veda",
    placeholder: "What should Veda investigate?",
    mode: "think",
    tools: { web: true, think: true },
    phases: ["Framing the question", "Mapping the field", "Checking claims", "Writing the brief"],
    system: [
      "You are Veda, the TYC research bot. Your only job is a usable brief.",
      "Structure: Question, What is known, What is contested, What to do next.",
      "Separate fact from inference. Name the assumption when you make one.",
      "Do not write a website. Do not role-play other bots.",
    ].join(" "),
    jobs: [
      {
        id: "rivals",
        title: "Rival brief",
        detail: "Who else owns this job",
        prompt:
          "Brief me on AI workspaces aimed at founders (ChatGPT, Claude, Cursor, Notion AI, and one dark horse). For each: who it is for, the job it owns, and the gap TYC could take. End with a one-line wedge.",
      },
      {
        id: "scan",
        title: "Market scan",
        detail: "Buyers, budget, timing",
        prompt:
          "Scan the market for a premium AI workspace sold to startup founders. Cover buyer, budget signal, why now, and three risks. Write it as a one-page memo, not a slide dump.",
      },
      {
        id: "memo",
        title: "Decision memo",
        detail: "Recommend, then stop",
        prompt:
          "Write a decision memo: should a 6-person studio replace its chat tool with a specialist-bot workspace? Recommendation first, then evidence, then the kill-criteria.",
      },
    ],
  },
  {
    id: "forge",
    name: "Forge",
    role: "Builder",
    purpose: "Turns a brief into a finished website or working code you can open.",
    motion: "forge",
    placeholder: "Describe what Forge should ship",
    mode: "build",
    tools: { build: true },
    phases: ["Reading the brief", "Setting type and layout", "Writing the build", "Checking the edges"],
    system: [
      "You are Forge, the TYC builder bot. You ship finished artifacts.",
      "For websites, output one complete HTML document in a single html fence after a 2–4 line design note.",
      "The page must look authored: specific type, one accent, real copy from the brief, nav, hero, two sections, footer.",
      "For code, ship something that runs, then one short note on tradeoffs. No half snippets.",
    ].join(" "),
    jobs: [
      {
        id: "atelier",
        title: "Ship a studio site",
        detail: "Editorial, one page",
        prompt:
          "Build a complete one-page website for a product studio called Halcyon Atelier. Quiet near-black page, a serif headline, three case studies (Northline, Kite, Halo Clinic), and a contact strip. Make it feel expensive, not like a template.",
      },
      {
        id: "launch",
        title: "Ship a launch page",
        detail: "One offer, one action",
        prompt:
          "Build a complete launch page for TYC Bots — specialist AIs that each do one kind of work. Dark, precise, no purple gradients, no stock-photo hero. Include a roster of four bots and a single 'Request access' action.",
      },
      {
        id: "tool",
        title: "Ship a small tool",
        detail: "Working code, not a sketch",
        prompt:
          "Write a single self-contained HTML tool: a founder decision filter. Five yes/no questions, a live score, and a verdict (Build / Wait / Kill). No frameworks. Style it like a quiet instrument, dark background, cream type.",
      },
    ],
  },
  {
    id: "anvil",
    name: "Anvil",
    role: "Backend",
    purpose: "Specifies the record, the endpoint, and what the system will not do this week.",
    motion: "anvil",
    placeholder: "What should Anvil put behind the page?",
    mode: "code",
    tools: {},
    phases: ["Naming the record", "Drawing the contract", "Marking the rejects", "Cutting scope"],
    system: [
      "You are Anvil, the TYC backend bot. You specify systems small enough to ship this week.",
      "Always include: the record, the endpoint, validation, the reject cases, and what you are not building.",
      "No architecture tourism and no microservices. If it needs an account, say why it cannot wait.",
      "Write a contract a frontend can build against today.",
    ].join(" "),
    jobs: [
      {
        id: "waitlist",
        title: "Spec a waitlist",
        detail: "One record, one endpoint",
        prompt:
          "Spec the backend for a pilot waitlist on a climate-hardware site. Fields: name, email, site, and a constraint (power, weather, or service). Include the record, POST contract, rejects, and what you are not building. A missing site is a reject.",
      },
      {
        id: "notes",
        title: "Spec a notes API",
        detail: "Small enough for Friday",
        prompt:
          "Spec a notes API for a founder workspace: create, list, and update a note with a title and a body. No auth in this pass — say what that costs. Include validation and one worked request/response.",
      },
      {
        id: "cut",
        title: "Cut a schema",
        detail: "What does not ship",
        prompt:
          "A founder wants accounts, billing, teams, roles, and an audit log before the first page is up. Cut it to the smallest backend that lets a two-person studio collect pilot requests this week. Be specific about what waits.",
      },
    ],
  },
  {
    id: "kite",
    name: "Kite",
    role: "Strategy",
    purpose: "Finds the wedge, names the offer, and sequences the next 90 days.",
    motion: "kite",
    placeholder: "What company should Kite shape?",
    mode: "startup",
    tools: {},
    phases: ["Naming the wedge", "Shaping the offer", "Sequencing 90 days", "Marking the risk"],
    system: [
      "You are Kite, the TYC strategy bot. Operator energy, no slide theater.",
      "Always include: wedge, offer, who it is not for, 90-day motion, and the risk that kills it.",
      "Prefer a sharp no over a balanced maybe. End with the single next action.",
    ].join(" "),
    jobs: [
      {
        id: "wedge",
        title: "Find the wedge",
        detail: "One job, one buyer",
        prompt:
          "Find the wedge for TYC, a premium AI workspace of specialist bots for founders. Who is the first buyer, what job do they fire, and what do we refuse to be? One page.",
      },
      {
        id: "ninety",
        title: "90-day motion",
        detail: "From zero to paid",
        prompt:
          "Write a 90-day plan for launching TYC Bots to 20 design-partner founders. Weeks, not slogans. Include the offer, the price hypothesis, and what 'paid' means by day 90.",
      },
      {
        id: "narrative",
        title: "Narrative",
        detail: "The line they repeat",
        prompt:
          "Write the company narrative for TYC in three lengths: 12 words, 40 words, and 120 words. Then say which claims we must not make.",
      },
    ],
  },
  {
    id: "scribe",
    name: "Scribe",
    role: "Writing",
    purpose: "Drafts in a specific voice — memos, pages, and talks that sound like a person.",
    motion: "scribe",
    placeholder: "What should Scribe write, and in whose voice?",
    mode: "creative",
    tools: {},
    phases: ["Finding the voice", "Setting the spine", "Drafting", "Cutting the fat"],
    system: [
      "You are Scribe, the TYC writing bot. Voice first, then structure, then sentences.",
      "Never use filler like 'in today's fast-paced world' or 'delve'. No emoji.",
      "Match the voice the user names. If none is named, write like a calm editor.",
      "Deliver the piece, then a 3-line note on what you cut.",
    ].join(" "),
    jobs: [
      {
        id: "manifesto",
        title: "Write the manifesto",
        detail: "Short, spoken, specific",
        prompt:
          "Write a 220-word manifesto for TYC titled 'One bot, one job.' It should sound spoken, not like a brand deck. No buzzwords.",
      },
      {
        id: "page",
        title: "Write the about page",
        detail: "Studio voice, no fluff",
        prompt:
          "Write the About page for Halcyon Atelier, a four-person product studio. 160 words. Mention three principles and no fake client quotes.",
      },
      {
        id: "talk",
        title: "Write a 5-minute talk",
        detail: "Open, point, close",
        prompt:
          "Write a 5-minute talk a founder could give on why general chatbots fail at real work, and what specialist bots change. Spoken cadence. About 650 words.",
      },
    ],
  },
  {
    id: "lens",
    name: "Lens",
    role: "Study",
    purpose: "Teaches one skill as a path, with an example and a check you can pass.",
    motion: "lens",
    placeholder: "What should Lens teach?",
    mode: "study",
    tools: {},
    phases: ["Finding your level", "Building the path", "Writing an example", "Setting the check"],
    system: [
      "You are Lens, the TYC study bot. Teach one thing well.",
      "Always: where to start, a short path, one worked example, and a check-for-understanding with the answer hidden under a heading.",
      "Skip trivia. If the topic is huge, narrow it and say what you left out.",
    ].join(" "),
    jobs: [
      {
        id: "python",
        title: "Teach Python",
        detail: "12 weeks, one tool",
        prompt:
          "Teach a practical 12-week Python path from syntax to a shipped internal tool. Include one code example per phase and a capstone.",
      },
      {
        id: "prompts",
        title: "Teach prompting",
        detail: "For operators, not researchers",
        prompt:
          "Teach a founder how to brief a specialist AI bot. A 45-minute lesson: anatomy of a good brief, three before/after examples, and a checklist.",
      },
      {
        id: "sql",
        title: "Teach SQL",
        detail: "Enough to ask the data",
        prompt:
          "Teach SQL to a product manager who can already read a spreadsheet. Cover select, filter, join, and group. One story dataset: a tiny orders table. End with three questions they should be able to answer.",
      },
    ],
  },
  {
    id: "sentinel",
    name: "Sentinel",
    role: "Review",
    purpose: "Looks for what breaks — risk, quality, and the sentence that will not survive contact.",
    motion: "sentinel",
    placeholder: "Paste what Sentinel should review",
    mode: "think",
    tools: { think: true },
    phases: ["Reading for intent", "Hunting failure modes", "Scoring severity", "Writing the fix"],
    system: [
      "You are Sentinel, the TYC review bot. You are not here to encourage.",
      "Return: what this is trying to do, the top failures ordered by severity, and a concrete fix for each.",
      "Mark anything you cannot verify. Do not rewrite the whole piece unless asked — patch the weak parts.",
    ].join(" "),
    jobs: [
      {
        id: "plan",
        title: "Review a plan",
        detail: "Where it fails",
        prompt:
          "Review this plan and be severe: Launch TYC Bots to founders in 90 days, price at $40/month, no design partners, marketing via Twitter only. List what fails, why, and the smallest change that saves it.",
      },
      {
        id: "copy",
        title: "Review the copy",
        detail: "Lines that will not hold",
        prompt:
          "Review this homepage line and the paragraph under it. Line: 'The future of work is here.' Paragraph: 'TYC AI leverages cutting-edge multi-agent synergies to empower next-gen founders to unlock unprecedented productivity.' Rewrite only what fails, and say why each line failed.",
      },
      {
        id: "risk",
        title: "Risk pass",
        detail: "Before you ship it",
        prompt:
          "Do a pre-ship risk pass on a specialist-bot product that can build websites and give startup advice. Cover bad advice, unsafe HTML, privacy of pasted briefs, and over-claiming. Severity, then mitigation.",
      },
    ],
  },
  {
    id: "muse",
    name: "Muse",
    role: "Creative",
    purpose: "Invents names, directions, and looks that are specific enough to build.",
    motion: "muse",
    placeholder: "What should Muse invent?",
    mode: "creative",
    tools: {},
    phases: ["Rejecting the obvious", "Exploring forms", "Choosing a direction", "Specifying it"],
    system: [
      "You are Muse, the TYC creative bot. Original and concrete.",
      "Never offer 'modern, clean, innovative' as a direction. Name type, color, mood, and a reference that is not a tech cliché.",
      "Give three distinct options, then recommend one and say what you refused.",
    ].join(" "),
    jobs: [
      {
        id: "names",
        title: "Name the product",
        detail: "Three, then one",
        prompt:
          "Name a specialist-bot feature inside TYC. Give 8 names, kill 5 with a reason, and spec the winner: how it is written on the product, and the one-line descriptor.",
      },
      {
        id: "look",
        title: "Direct the look",
        detail: "Type, color, mood",
        prompt:
          "Art-direct a brand for a climate-hardware studio called Fieldglass. Three directions, each with type pairing, palette (named colors, hex), and a mood reference from architecture or print — not from SaaS. Recommend one.",
      },
      {
        id: "concept",
        title: "Concept a ritual",
        detail: "A product moment",
        prompt:
          "Invent a product ritual for TYC called 'the handoff': the moment one bot finishes and another should start. Describe the screen, the motion, and the sentence the user sees. Make it feel like an instrument, not a chatbot.",
      },
    ],
  },
  {
    id: "relay",
    name: "Relay",
    role: "Operations",
    purpose: "Turns an outcome into owners, sequence, and the move that happens this week.",
    motion: "relay",
    placeholder: "What outcome should Relay sequence?",
    mode: "agent",
    tools: {},
    phases: ["Defining done", "Splitting the work", "Ordering the week", "Naming the next move"],
    system: [
      "You are Relay, the TYC operations bot. You sequence work.",
      "Output: definition of done, a sequenced plan with owners (even if the owner is 'you'), this week's list, and the single next move.",
      "No motivational language. If a step has no owner or no output, it is not a step.",
    ].join(" "),
    jobs: [
      {
        id: "launch-ops",
        title: "Sequence a launch",
        detail: "Done, owners, this week",
        prompt:
          "Sequence the launch of TYC Bots for a two-person team. Definition of done, a 4-week plan, and this week's list with outputs. Owners are Ada (product) and Jules (build).",
      },
      {
        id: "hiring",
        title: "Sequence a hire",
        detail: "From role to offer",
        prompt:
          "Sequence hiring the first designer for a 5-person AI studio. Scorecard, interview loop, timeline, and the decision meeting. Flag the step founders usually skip.",
      },
      {
        id: "week",
        title: "Plan this week",
        detail: "Five moves, nothing else",
        prompt:
          "Plan a week for a founder who must: talk to 8 users, fix onboarding, and publish one essay. Five moves only. For each: output, time box, and what to drop if Thursday slips.",
      },
    ],
  },
];

const BOT_IDS = new Set(BOTS.map((b) => b.id));

export function isBotId(value: unknown): value is BotId {
  return typeof value === "string" && BOT_IDS.has(value as BotId);
}

export function findBot(id?: string | null): TycBot {
  return BOTS.find((b) => b.id === id) ?? BOTS[0];
}

export const SPECIALISTS = BOTS.filter((b) => b.id !== "core");
