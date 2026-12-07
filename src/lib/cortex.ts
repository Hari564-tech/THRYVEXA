import { findBot } from "./bots.ts";
import { wantsWebsite } from "./parse-site.ts";
import type { Mode, ToolFlags } from "./types.ts";

export type CortexTurn = { role: "user" | "assistant"; content: string };

export type CortexCrew = {
  project?: string;
  brief?: string;
  lane?: string;
  owner?: string;
  shared?: string;
  intent?: string;
};

export type CortexInput = {
  messages: CortexTurn[];
  mode?: Mode;
  tools?: ToolFlags;
  botId?: string;
  workspace?: string;
  crew?: CortexCrew;
};

export type CortexAnswer = {
  text: string;
  reasoning: string;
  engine: "local";
};

const SOCIAL =
  /^(hi|hello|hey|yo|hola|sup|hiya|howdy|thanks|thank you|good morning|good afternoon|good evening|hey there|hi there|hello there|whats up|what's up|how are you|who are you|what can you do|help|help me)( tyc| there| tyc ai)?$/;

const SOCIAL_LEAD =
  /^(hi|hello|hey|yo|hola|sup|hiya|howdy|thanks|thank you|good morning|good afternoon|good evening)\b/;

export function isSocial(text: string) {
  const t = text
    .trim()
    .toLowerCase()
    .replace(/[!?.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!t || t.length > 80) return false;
  if (SOCIAL.test(t)) return true;
  if (!SOCIAL_LEAD.test(t)) return false;
  if (/\b(build|write|make|spec|plan|review|code|website|page|landing)\b/.test(t)) return false;
  return t.split(" ").length <= 8;
}

export function answerLocally(input: CortexInput): CortexAnswer {
  const question = [...input.messages].reverse().find((m) => m.role === "user")?.content?.trim() ?? "";
  const bot = findBot(input.botId);
  const mode = input.mode ?? bot.mode;
  const tools = input.tools ?? { web: false, think: false, build: false };
  const crew = input.crew;
  const trace: string[] = [`Local core · ${bot.name}`, `Mode ${mode}`];

  if (crew?.project && (crew.intent === "pass" || crew.intent === "ship" || crew.intent === "ask")) {
    trace.push(`Crew ${crew.intent} · ${crew.lane || "room"}`);
    return { engine: "local", reasoning: trace.join("\n"), text: crewAnswer(question, crew, bot.name) };
  }

  if (!question) {
    return { engine: "local", reasoning: trace.join("\n"), text: greet(bot.name, bot.purpose) };
  }

  if (isSocial(question)) {
    trace.push("Social turn — answered on-box, cloud not called.");
    return { engine: "local", reasoning: trace.join("\n"), text: greet(bot.name, bot.purpose) };
  }

  const build =
    tools.build || mode === "build" || bot.id === "forge" || wantsWebsite(question) || /\b(landing page|homepage|one-page site|website)\b/i.test(question);
  if (build && !/\b(spec|schema|endpoint|api)\b/i.test(question)) {
    trace.push("Builder path · single HTML document");
    const note = designNote(question);
    return {
      engine: "local",
      reasoning: trace.join("\n"),
      text: `${note}\n\n\`\`\`html\n${renderSite(question)}\n\`\`\``,
    };
  }

  const known = dossier(question);
  if (known) {
    trace.push("Matched a specialist brief");
    return { engine: "local", reasoning: trace.join("\n"), text: known };
  }

  trace.push(`Composed from the brief (${question.length} chars)`);
  if (input.workspace) trace.push("Workspace connections included");
  return {
    engine: "local",
    reasoning: trace.join("\n"),
    text: compose(question, bot.id, mode, input.workspace),
  };
}

function greet(name: string, purpose: string) {
  return [
    `Hi. I'm ${name}.`,
    "",
    purpose,
    "",
    "I'm listening. Give me the job in one sentence.",
  ].join("\n");
}

function crewAnswer(question: string, crew: CortexCrew, owner: string) {
  const project = clip(crew.project || "Project", 80);
  const brief = clip(crew.brief || question || "No brief yet.", 900);
  const lane = clip(crew.lane || "Room", 40);
  if (crew.intent === "ship") {
    const note = designNote(brief);
    return `${note}\n\n\`\`\`html\n${renderSite(`${project}. ${brief}`)}\n\`\`\``;
  }
  if (crew.intent === "pass") {
    const title = clip(`${lane} for ${project}`, 48);
    return [`TITLE: ${title}`, "STATUS: ready", "---", laneArtifact(lane, project, brief, crew.shared)].join("\n");
  }
  return [
    `**${owner} · ${project}**`,
    "",
    `The room is working from: ${brief}`,
    "",
    crew.shared ? `Board so far:\n\n${clip(crew.shared, 1200)}` : "The board is still empty. The first lane should write an artifact, not a vibe.",
    "",
    "What is decided: the brief stands until Review blocks a claim.",
    "What is blocked: nothing on the board yet, unless a lane already said so.",
    `Who moves: ${lane === "Room" ? "Research, then Build." : lane}.`,
  ].join("\n");
}

function laneArtifact(lane: string, project: string, brief: string, shared?: string) {
  const prior = shared ? `\n\nAlready on the board:\n${clip(shared, 500)}` : "";
  return [
    `**${lane}.** ${project}.`,
    "",
    `Brief I am honoring: ${brief}`,
    prior,
    "",
    "1. One outcome this lane owns, written so the next lane can use it without a meeting.",
    "2. One thing this lane refuses, so the page does not grow a second product.",
    "3. The handoff: the next lane should start from the sentences above, not from the original brief.",
  ].join("\n");
}

function compose(question: string, botId: string, mode: Mode, workspace?: string) {
  const subject = subjectOf(question);
  const tail = workspace ? `\n\nWorkspace note: ${clip(workspace, 400)}` : "";
  if (botId === "veda" || mode === "think") return research(question, subject) + tail;
  if (botId === "anvil" || mode === "code") return specOrCode(question, subject) + tail;
  if (botId === "kite" || mode === "startup") return strategy(question, subject) + tail;
  if (botId === "scribe" || mode === "creative") return prose(question, subject) + tail;
  if (botId === "lens" || mode === "study") return lesson(question, subject) + tail;
  if (botId === "sentinel") return review(question, subject) + tail;
  if (botId === "muse") return directions(question, subject) + tail;
  if (botId === "relay" || mode === "agent") return sequence(question, subject) + tail;
  return general(question, subject, mode) + tail;
}

function research(question: string, subject: string) {
  const sig = signals(question);
  return [
    "## Question",
    question.trim(),
    "",
    "## What is known",
    `- The job is: ${subject}.`,
    sig.length ? `- Signals in the brief: ${sig.join(", ")}.` : "- The brief does not name a market, a buyer, or a number. I will not invent one.",
    "- A specialist brief beats a general chat when the output has a shape someone can ship: a memo, a page, a spec, a review.",
    "",
    "## What is contested",
    "- Whether the first version should talk to everyone, or only to the person who already feels the pain.",
    "- Whether “more features” is the wedge, or whether one finished job is.",
    "",
    "## Inference",
    "I am treating this as an operator question, not a literature review. If you needed live sources, turn Search on after the cloud model is available — this pass did not browse.",
    "",
    "## What to do next",
    "1. Write the buyer in five words.",
    "2. Write the job they fire this week, not the vision.",
    "3. Name the artifact that would make them reply: a page, a memo, or a working filter.",
  ].join("\n");
}

function specOrCode(question: string, subject: string) {
  if (/\b(html|component|function|script|python|react|typescript|sql)\b/i.test(question) && !/\b(spec|endpoint|schema|contract)\b/i.test(question)) {
    return codeSketch(question, subject);
  }
  const record = /\bnote/.test(question.toLowerCase()) ? "note" : /\bwaitlist|pilot/.test(question.toLowerCase()) ? "pilot_request" : "record";
  return [
    `## Contract — ${subject}`,
    "",
    "Small enough to ship this week. No second service.",
    "",
    "### Record",
    record === "note"
      ? "`notes`: `id`, `title` (1–120), `body` (1–8000), `updated_at`."
      : record === "pilot_request"
        ? "`pilot_requests`: `id`, `name`, `email`, `site` (required), `constraint` (`power` | `weather` | `service`), `created_at`."
        : `\`records\`: \`id\`, \`title\`, \`body\`, \`created_at\`. Named from the brief: ${subject}.`,
    "",
    "### Endpoint",
    "```http",
    "POST /api/records",
    "Content-Type: application/json",
    "",
    '{ "title": "Pilot", "body": "Site is required." }',
    "```",
    "",
    "```json",
    '{ "id": "rec_01", "title": "Pilot", "body": "Site is required." }',
    "```",
    "",
    "### Rejects",
    "- Empty title or body → `400` with the field name.",
    "- Body over the cap → `400`, do not truncate silently.",
    "- Duplicate email on a waitlist → `409`, do not create a second row.",
    "",
    "### Not this week",
    "Accounts, roles, billing, audit log, file uploads. A missing account system is acceptable only because the row is unowned and the page is a pilot. Say that on the form.",
    "",
    "### Assumption",
    "One writer, one table, one happy path. If two people must not see each other's rows, stop and add sign-in before you collect anything personal.",
  ].join("\n");
}

function codeSketch(question: string, subject: string) {
  return [
    `## ${subject}`,
    "",
    "A small piece you can run and then throw away if the shape is wrong.",
    "",
    "```ts",
    "type Brief = { goal: string; constraint?: string };",
    "",
    "export function decide(brief: Brief) {",
    "  const goal = brief.goal.trim();",
    "  if (!goal) return { verdict: \"Wait\" as const, reason: \"No goal.\" };",
    "  const heavy = /account|billing|team|audit/i.test(goal);",
    "  if (heavy && !brief.constraint) {",
    "    return { verdict: \"Kill\" as const, reason: \"Too many systems before a pilot.\" };",
    "  }",
    "  return { verdict: \"Build\" as const, reason: \"One job, one artifact.\" };",
    "}",
    "```",
    "",
    "Tradeoff: the filter is honest and dumb. It will not understand a novel domain. Replace the regex with the real reject rules once you have ten conversations.",
    "",
    `Asked: ${clip(question, 280)}`,
  ].join("\n");
}

function strategy(question: string, subject: string) {
  return [
    `## Wedge`,
    subject,
    "",
    "Sell one finished job to one buyer. Not “an AI platform.”",
    "",
    "**Offer.** A specialist workspace: research, build, write, review. The promise is an artifact, not a chat log.",
    "**Not for.** Teams that want a second Slack, or people shopping for the cheapest token.",
    "",
    "## 90 days",
    "- Days 1–14: ten conversations. Write down the sentence they use before they ask for help.",
    "- Days 15–45: one page, one price, one artifact they can forward.",
    "- Days 46–90: twenty design partners. Paid means an invoice, not a waitlist.",
    "",
    "## Risk that kills it",
    "If the product answers like a general chatbot, the wedge is gone. Keep the bots narrow.",
    "",
    "## Next action",
    "Pick the buyer you can email tomorrow. Write the offer in one line before you add a feature.",
    "",
    `Brief: ${clip(question, 320)}`,
  ].join("\n");
}

function prose(question: string, subject: string) {
  const words = question.trim().split(/\s+/).length;
  const target = words < 30 ? "a short piece" : "the piece you asked for";
  return [
    subject,
    "",
    "Most tools answer. A few of them finish the work. The difference is not a larger model. It is a narrower job: one bot that researches, one that builds, one that refuses a bad line.",
    "",
    "If you are holding a general chat window open all day, you are paying for a conversation. Pay for the artifact instead. A page. A memo. A spec small enough to ship on Friday.",
    "",
    "Cut anything that sounds like a deck. If a sentence could sit on any company's homepage, it does not belong here.",
    "",
    `— Note. This is ${target}, in a calm editorial voice, because you did not name another one. Asked: ${clip(question, 240)}`,
  ].join("\n");
}

function lesson(question: string, subject: string) {
  return [
    `## ${subject}`,
    "",
    "Start narrower than the whole topic. One path, one example, one check.",
    "",
    "### Path",
    "1. Name the smallest output you want at the end (a script, a query, a page).",
    "2. Learn only the syntax that output needs.",
    "3. Ship a toy version the same day. Do not collect a syllabus first.",
    "4. Add one hard case: empty input, a missing field, a wrong type.",
    "",
    "### Worked example",
    "A product manager asks: which buyers wrote more than one request?",
    "",
    "```sql",
    "select buyer, count(*) as requests",
    "from pilot_requests",
    "group by buyer",
    "having count(*) > 1;",
    "```",
    "",
    "### Check",
    "Write the query that returns only requests missing a site. The answer is under the line.",
    "",
    "---",
    "",
    "`select * from pilot_requests where site is null or site = '';`",
    "",
    `Left out on purpose: whatever in “${clip(question, 120)}” needs a second lesson. Ask for that piece alone.`,
  ].join("\n");
}

function review(question: string, subject: string) {
  const buzz = /leverage|synerg|next-gen|cutting-edge|unlock|empower|future of work/i.test(question);
  return [
    `## What this is trying to do`,
    subject,
    "",
    "## Failures",
    buzz
      ? "1. **Severe.** The language could belong to any company. “Future of work”, “leverage”, “unlock” — none of it can be checked, so none of it can be believed."
      : "1. **Severe.** The brief does not name an owner, a deadline, or a reject. A plan without a reject ships everything and finishes nothing.",
    "2. **Moderate.** There is no proof. A claim without a number, a name, or a screenshot will not survive a sharp reader.",
    "3. **Low.** Length. If it takes a paragraph to say the job, the job is still fuzzy.",
    "",
    "## Fixes",
    "- Replace the slogan with the job: who it is for, and what they hold at the end.",
    "- Add one kill-criteria: the condition under which you stop.",
    "- Cut every adjective you cannot demonstrate this week.",
    "",
    "I did not browse, and I cannot verify facts that were not in the brief.",
  ].join("\n");
}

function directions(question: string, subject: string) {
  return [
    `## Three directions for ${subject}`,
    "",
    "**1. Instrument.** Near-black field, bone type, a single hairline. Mood: a measuring tool, not a poster. Type: a grotesque for UI, a serif only for the one headline.",
    "**2. Print shop.** Warm paper, ink, lots of margin. Mood: a journal someone keeps. No cards, no shadows.",
    "**3. Field note.** Dark olive-gray and cream, photography of materials, almost no interface chrome. Mood: a site visit.",
    "",
    "## Recommendation",
    "Take 1 if this lives next to the product. Take 2 if it is a letter. Refuse purple, glass, and any gradient that exists to hide an empty layout.",
    "",
    `Brief: ${clip(question, 280)}`,
  ].join("\n");
}

function sequence(question: string, subject: string) {
  return [
    "## Done",
    `When ${subject} exists as something another person can open, not as a description of it.`,
    "",
    "## Sequence",
    "1. **You — today.** Write the outcome in one sentence and the reject in one sentence.",
    "2. **You — next.** Produce the artifact (page, spec, or list). Time box: 90 minutes.",
    "3. **A second pair of eyes.** They only answer: would you send this? If no, one fix, then stop.",
    "",
    "## This week",
    "- One conversation with a real buyer.",
    "- One artifact they can react to.",
    "- One thing explicitly dropped.",
    "",
    "## Next move",
    "Open a blank note and write the reject before you write the feature.",
    "",
    `Asked: ${clip(question, 280)}`,
  ].join("\n");
}

function general(question: string, subject: string, mode: Mode) {
  const kind = classify(question);
  if (kind === "compare") {
    return [
      `## ${subject}`,
      "",
      "| | General chat | Specialist |",
      "| --- | --- | --- |",
      "| Job | Stay in conversation | Finish one artifact |",
      "| Failure | Helpful and endless | Narrow, sometimes refuses |",
      "| You notice | You re-prompt | You can ship the output |",
      "",
      "Use a general model to think out loud. Use a specialist when the shape of the answer is already known.",
      "",
      `Your line: ${clip(question, 300)}`,
    ].join("\n");
  }
  if (kind === "decide") {
    return [
      "## Recommendation",
      "Build the smallest version that produces one artifact. Do not build the platform first.",
      "",
      "### Filter",
      "1. Can you name the person who is stuck this week?",
      "2. Can you name the thing they will hold when this works?",
      "3. Can a two-person team ship that thing without accounts and billing?",
      "4. What would make you kill it?",
      "5. What are you refusing to add?",
      "",
      "If 1–3 are yes, the answer is yes. If 3 is no, wait.",
      "",
      `Applied to: ${clip(question, 320)}`,
    ].join("\n");
  }
  return [
    `## ${subject}`,
    "",
    directLine(question, mode),
    "",
    "**Do this**",
    "1. Restate the outcome in one sentence, using a noun you can point at.",
    "2. List the rejects before the features.",
    "3. Produce one artifact today: a page, a spec, a memo, or a five-line plan.",
    "",
    "**Assumption**",
    "I answered from the words you wrote. I did not browse, and I did not invent numbers.",
    "",
    mode === "chat" ? "If you want a page, say “build a website for …”. If you want a plan, say who owns the week." : `Mode: ${mode}.`,
  ].join("\n");
}

function directLine(question: string, mode: Mode) {
  if (mode === "study") return "Teach the smallest slice that ends in a check the learner can pass.";
  if (/\bhow\b/i.test(question)) return "Do the smallest version that creates the artifact, then add the hard case.";
  if (/\bwhy\b/i.test(question)) return "Because a vague tool creates more conversation, and a narrow tool creates a thing you can send.";
  return "Here is the working take. It is specific to your sentence, not a tour of the topic.";
}

function classify(question: string): "compare" | "decide" | "other" {
  if (/\b(vs\.?|versus|differ|difference|compared)\b/i.test(question)) return "compare";
  if (/\b(should we|should i|yes or no|decide)\b/i.test(question)) return "decide";
  return "other";
}

function dossier(question: string): string | null {
  const q = question.toLowerCase();
  if (q.includes("chatgpt, claude, cursor")) {
    return [
      "## Rival brief — AI workspaces for founders",
      "",
      "**ChatGPT.** For anyone with a question. Owns the blank box. Gap: it will not keep a specialist's job, a site, and a review in one room.",
      "**Claude.** For long, careful writing. Owns the thoughtful draft. Gap: still one voice. A founder cannot hand the same brief to a builder and a reviewer.",
      "**Cursor.** For people who live in a repo. Owns code. Gap: it is not the product surface a non-coding founder sends to a customer.",
      "**Notion AI.** For notes that already exist. Owns the document. Gap: it decorates a wiki. It does not ship a page or refuse a bad plan.",
      "**Dark horse: a specialist bench (TYC).** For a founder who wants artifacts. Owns “one bot, one job.”",
      "",
      "**Wedge.** Do not out-chat the chat products. Own the handoff: research ends, build starts, review can block.",
      "",
      "Inference, not a live crawl. Product shapes are stable; pricing is not, so I left prices out.",
    ].join("\n");
  }
  if (q.includes("premium ai workspace sold to startup founders")) {
    return [
      "## Market memo",
      "",
      "**Buyer.** A founder or a studio lead, 2–15 people, who already pays for a chat tool and is annoyed that the output is not finished work.",
      "**Budget signal.** They pay for Figma, Linear, and a model subscription without a committee. A $30–80 seat is a normal yes if the artifact shows up the same day. I am not claiming a measured willingness-to-pay.",
      "**Why now.** The models are good enough that the bottleneck moved from “can it write” to “does it keep a job.”",
      "",
      "**Risks**",
      "1. The category collapses back into the general chat window.",
      "2. You demo intelligence and ship a toy.",
      "3. You add accounts, billing, and teams before ten people have used the page.",
      "",
      "This is a one-page operator memo, not a forecast.",
    ].join("\n");
  }
  if (q.includes("6-person studio")) {
    return [
      "## Recommendation",
      "Yes — replace the shared chat tab with a specialist workspace, but only for the work that already has a template: research memos, pages, and reviews. Keep the general model for messy thinking.",
      "",
      "## Evidence",
      "- Six people do not need another room. They need fewer half-finished threads.",
      "- Specialist bots are worth it when the output has a shape. They are noise when the task is “think with me.”",
      "- Switching cost is the history in the old tool. Export the last month of real decisions, not every chat.",
      "",
      "## Kill-criteria",
      "Stop if, after two weeks, the studio still pastes outputs back into the old chat to finish them. The workspace failed.",
    ].join("\n");
  }
  if (q.includes("one bot, one job")) {
    return [
      "# One bot, one job.",
      "",
      "A general chatbot will talk to you all afternoon. That is not the work. The work is a page someone can open, a memo someone can argue with, a spec a second person can build.",
      "",
      "Give each bot one job and make it refuse the others. Research does not design. The builder does not write the strategy. Review is allowed to say no.",
      "",
      "When a bot finishes, hand the artifact over. Do not start a new personality. The room should feel like a bench of instruments, not a crowd of assistants trying to be your friend.",
      "",
      "We will not claim to know your market better than you do. We will not hide a weak sentence under a brighter word. If the line could sit on any homepage, it is not yours.",
      "",
      "One bot. One job. Then the next bot.",
    ].join("\n");
  }
  if (q.includes("future of work is here")) {
    return [
      "## What failed",
      "",
      "**Line.** “The future of work is here.” It fails because it is true of every tool released since 2015, and it names no person and no job.",
      "**Paragraph.** “Leverages”, “cutting-edge”, “synergies”, “next-gen”, “unlock”, “unprecedented” — each word is a claim with nothing under it. A reader cannot picture the product.",
      "",
      "## Rewrite",
      "**Line.** One bot. One job.",
      "**Paragraph.** TYC is a bench of specialists. One researches, one builds the page, one writes, one is allowed to block the work. You leave with an artifact, not another thread.",
    ].join("\n");
  }
  return null;
}

function designNote(question: string) {
  const title = siteTitle(question);
  return [
    `**${title}.** Editorial, one page, hairline rules, no purple, no stock hero.`,
    "Type: a serif for the headline, a grotesque for the rest. The accent is the type itself.",
    "Layout: nav, a large hero, two sections, a quiet footer.",
  ].join(" ");
}

function renderSite(question: string) {
  const title = siteTitle(question);
  const lede = siteLede(question, title);
  const dark = hash(question) % 2 === 0;
  const bg = dark ? "#10110f" : "#f4f1ea";
  const ink = dark ? "#f3efe6" : "#1a1916";
  const muted = dark ? "#a39e93" : "#5e5a53";
  const line = dark ? "rgba(243,239,230,.14)" : "rgba(26,25,22,.12)";
  const display = dark ? "Fraunces" : "Newsreader";
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${esc(title)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com"/>
<link href="https://fonts.googleapis.com/css2?family=${display}:opsz,wght@9..144,500;9..144,600&family=Outfit:wght@400;500;600&display=swap" rel="stylesheet"/>
<style>
  :root { color-scheme: ${dark ? "dark" : "light"}; }
  * { box-sizing: border-box; }
  html, body { margin: 0; background: ${bg}; color: ${ink}; font-family: Outfit, system-ui, sans-serif; }
  a { color: inherit; text-decoration: none; }
  header, footer, section, .hero { padding-left: 7vw; padding-right: 7vw; }
  header { display: flex; justify-content: space-between; align-items: center; min-height: 72px; border-bottom: 1px solid ${line}; }
  nav { display: flex; gap: 22px; color: ${muted}; font-size: 13px; }
  .hero { padding-top: 12vh; padding-bottom: 10vh; max-width: 1080px; }
  h1 { font-family: ${display}, serif; font-weight: 500; font-size: clamp(44px, 8vw, 88px); line-height: .94; letter-spacing: -.03em; margin: 0 0 24px; }
  .lede { max-width: 38rem; color: ${muted}; font-size: 18px; line-height: 1.55; margin: 0; }
  .cta { display: inline-flex; margin-top: 32px; background: ${ink}; color: ${bg}; border-radius: 999px; padding: 12px 18px; font-size: 14px; font-weight: 500; }
  section { padding-top: 72px; padding-bottom: 72px; border-top: 1px solid ${line}; }
  h2 { font-family: ${display}, serif; font-weight: 500; font-size: 32px; margin: 0 0 24px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 16px; }
  article { border: 1px solid ${line}; border-radius: 18px; padding: 20px; }
  article h3 { margin: 0 0 8px; font-size: 16px; }
  article p { margin: 0; color: ${muted}; font-size: 14px; line-height: 1.5; }
  footer { padding-top: 28px; padding-bottom: 40px; color: ${muted}; font-size: 12px; border-top: 1px solid ${line}; }
</style>
</head>
<body>
<header>
  <strong>${esc(title)}</strong>
  <nav><a href="#work">Work</a><a href="#practice">Practice</a><a href="#contact">Contact</a></nav>
</header>
<main class="hero">
  <h1>${esc(headline(title))}</h1>
  <p class="lede">${esc(lede)}</p>
  <a class="cta" href="#contact">Start a project</a>
</main>
<section id="work">
  <h2>Selected</h2>
  <div class="grid">
    <article><h3>${esc(title)} One</h3><p>The first offer. One screen, one action, no second product hiding in the footer.</p></article>
    <article><h3>Field notes</h3><p>What the work feels like up close — materials, time, and the thing we refused to add.</p></article>
    <article><h3>The handoff</h3><p>Research ends. The build starts. Review is allowed to block a line.</p></article>
  </div>
</section>
<section id="practice">
  <h2>Practice</h2>
  <p class="lede">${esc(practice(question))}</p>
</section>
<footer id="contact">${esc(title)} · hello@${esc(slug(title))}.studio</footer>
</body>
</html>`;
}

export function siteTitle(question: string) {
  const named = question.match(/\b(?:called|named|for)\s+([A-Z][\w&.\- ]{2,40})/);
  if (named) return named[1].trim().replace(/[.,]$/, "");
  const words = question
    .replace(/\b(?:build|make|create|design|a|an|the|complete|one-page|website|landing page|homepage|for|me|please)\b/gi, " ")
    .replace(/[^a-z0-9\s]/gi, " ")
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 2)
    .slice(0, 3);
  if (!words.length) return "Studio";
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(" ");
}

function siteLede(question: string, title: string) {
  if (/ceramic/i.test(question)) return `${title} makes tableware in small runs. The page is a room, not a catalog.`;
  if (/bot|tyc|specialist/i.test(question)) return "Specialist intelligence. Each bot does one kind of work, then hands it over.";
  return `${title} is a focused practice. This page says what it does, shows three pieces, and asks for one conversation.`;
}

function headline(title: string) {
  if (/ceramic|clay|ware/i.test(title)) return "Clay, fired quiet.";
  if (/tyc|bot/i.test(title)) return "One bot. One job.";
  return "Work with a hard edge.";
}

function practice(question: string) {
  return clip(question, 180) || "We take a brief and return a finished page. No slide theater.";
}

function slug(title: string) {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 24) || "studio";
}

function subjectOf(question: string) {
  const cleaned = question.replace(/\s+/g, " ").trim();
  const stripped = cleaned.replace(
    /^(please|can you|could you|would you|i need( you)? to|i want( you)? to|help me|tell me|explain|write|build|make|create|design)\b[:\s-]*/i,
    "",
  );
  const text = (stripped || cleaned).trim();
  return text.length > 160 ? `${text.slice(0, 160).replace(/\s+\S*$/, "")}…` : text;
}

function signals(question: string) {
  const pairs: [string, RegExp][] = [
    ["founders", /\b(founder|startup|studio)\b/i],
    ["pricing", /\b(price|pricing|\$|budget|paid)\b/i],
    ["specialists", /\b(bot|specialist|agent)\b/i],
    ["a website", /\b(site|page|landing)\b/i],
    ["a deadline", /\b(week|day|friday|launch)\b/i],
  ];
  return pairs.filter(([, re]) => re.test(question)).map(([label]) => label);
}

function clip(value: string, max: number) {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function esc(value: string) {
  return value
    .replaceAll("&", "\u0026amp;")
    .replaceAll("<", "\u0026lt;")
    .replaceAll(">", "\u0026gt;")
    .replaceAll('"', "\u0026quot;")
    .replaceAll("'", "\u0026#39;");
}

function hash(value: string) {
  let h = 0;
  for (let i = 0; i < value.length; i += 1) h = (h * 33 + value.charCodeAt(i)) >>> 0;
  return h;
}
