import { findBot } from "@/lib/bots";
import { useTYC } from "@/lib/store";
import { sendPrompt } from "@/lib/send-prompt";

export function SuggestionCards() {
  const busy = useTYC((s) => s.isThinking);
  const bot = findBot(useTYC((s) => s.activeBot));
  return (
    <div className="mx-auto flex w-full max-w-xl flex-wrap justify-center gap-2">
      {bot.jobs.map((job) => (
        <button
          key={job.id}
          type="button"
          onClick={() => !busy && void sendPrompt(job.prompt)}
          className="h-9 rounded-full border border-line px-3.5 text-sm text-mist hover:border-ink/20 hover:text-ink"
        >
          {job.title}
        </button>
      ))}
    </div>
  );
}
