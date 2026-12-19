import { useTYC } from "@/lib/store";
import { sendPrompt } from "@/lib/send-prompt";

const STARTER_PROMPTS = [
  {
    id: "scaffold",
    title: "Scaffold full-stack SaaS",
    prompt: "Plan and scaffold a full-stack TypeScript SaaS dashboard with auth, PostgreSQL schema, API validation, and tests.",
  },
  {
    id: "audit",
    title: "Security & quality audit",
    prompt: "Inspect this workspace for authentication gaps, secret leaks, input validation issues, and missing tests.",
  },
  {
    id: "ui-polish",
    title: "Design system review",
    prompt: "Review the UI layout hierarchy, 4px/8px grid spacing, contrast ratios, and mobile responsiveness.",
  },
  {
    id: "debug",
    title: "Fix build & test errors",
    prompt: "Diagnose the current typecheck, lint, or test failures and propose the minimal verified fix.",
  },
];

export function SuggestionCards() {
  const busy = useTYC((s) => s.isThinking);
  return (
    <div className="mx-auto flex w-full max-w-xl flex-wrap justify-center gap-2">
      {STARTER_PROMPTS.map((item) => (
        <button
          key={item.id}
          type="button"
          onClick={() => !busy && void sendPrompt(item.prompt)}
          className="tvx-interactive h-9 rounded-full border border-line bg-panel px-3.5 text-xs text-mist hover:border-accent/40 hover:text-ink"
        >
          {item.title}
        </button>
      ))}
    </div>
  );
}
