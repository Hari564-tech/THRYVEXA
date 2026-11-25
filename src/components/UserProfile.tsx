import { findModel } from "@/lib/models";
import { useTYC } from "@/lib/store";
import { cn } from "@/lib/utils";

export function UserProfile({ collapsed }: { collapsed?: boolean }) {
  const setSettingsOpen = useTYC((s) => s.setSettingsOpen);
  const model = useTYC((s) => s.model);
  return (
    <button
      type="button"
      onClick={() => setSettingsOpen(true)}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-lg px-2 py-2 hover:bg-raised",
        collapsed && "justify-center px-0",
      )}
    >
      <div className="grid size-8 shrink-0 place-items-center rounded-full bg-raised text-[11px] font-semibold">
        TY
      </div>
      {!collapsed && (
        <div className="min-w-0 flex-1 text-left">
          <div className="truncate text-sm font-medium">TYC Member</div>
          <div className="truncate text-xs text-mist">{findModel(model).name}</div>
        </div>
      )}
    </button>
  );
}
