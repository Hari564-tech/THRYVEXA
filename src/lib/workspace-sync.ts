import { create } from "zustand";
import { useTYC } from "./store";
import type { ClientSnapshot } from "./workspace-schema";

type SyncState = {
  state: "idle" | "live" | "saving" | "offline";
  revision: number;
};

export const useSync = create<SyncState>(() => ({ state: "idle", revision: 0 }));

let generation = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let applying = false;
let lastSent = "";
let edits = 0;

function snapshot(): ClientSnapshot {
  const chat = useTYC.getState();
  return {
    conversations: chat.conversations,
    sites: chat.sites,
    knowledge: [],
    projects: [],
  };
}

function apply(value: ClientSnapshot) {
  applying = true;
  try {
    const chat = useTYC.getState();
    if (chat.isThinking) return;
    const activeId = value.conversations.some((item) => item.id === chat.activeId) ? chat.activeId : null;
    useTYC.setState({
      conversations: value.conversations.map((convo) => ({
        ...convo,
        messages: convo.messages.map((message) =>
          message.streaming ? { ...message, streaming: false } : message,
        ),
      })),
      sites: value.sites,
      activeId,
      isThinking: false,
    });
  } finally {
    applying = false;
  }
}

let serverSyncEnabled = true;

async function push(gen: number) {
  if (gen !== generation || applying || !serverSyncEnabled) return;
  const body = snapshot();
  const raw = JSON.stringify(body);
  if (raw === lastSent) return;
  useSync.setState({ state: "saving" });
  try {
    const res = await fetch("/api/workspace", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: raw,
    });
    if (gen !== generation) return;
    if (res.status === 401) {
      serverSyncEnabled = false;
      useSync.setState({ state: "offline" });
      return;
    }
    if (!res.ok) throw new Error("save failed");
    const data = (await res.json()) as { revision?: number };
    lastSent = raw;
    useSync.setState({ state: "live", revision: Number(data.revision) || 0 });
  } catch {
    if (gen === generation) useSync.setState({ state: "offline" });
  }
}

function schedule(gen: number) {
  if (gen !== generation || applying) return;
  edits += 1;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    void push(gen);
  }, 900);
}

export function startWorkspaceSync() {
  const gen = ++generation;
  if (timer) clearTimeout(timer);
  const unsub = useTYC.subscribe(() => schedule(gen));
  void (async () => {
    const baseline = edits;
    try {
      const res = await fetch("/api/workspace");
      if (!res.ok) throw new Error("read failed");
      const data = (await res.json()) as {
        authenticated?: boolean;
        snapshot?: (ClientSnapshot & { revision?: number }) | null;
      };
      if (gen !== generation) return;
      if (data.authenticated === false) {
        serverSyncEnabled = false;
        useSync.setState({ state: "offline", revision: 0 });
        return;
      }
      serverSyncEnabled = true;
      if (edits !== baseline || useTYC.getState().isThinking) {
        await push(gen);
        return;
      }
      if (data.snapshot) {
        apply(data.snapshot);
        lastSent = JSON.stringify(snapshot());
        useSync.setState({ state: "live", revision: Number(data.snapshot.revision) || 0 });
        return;
      }
      useSync.setState({ state: "live", revision: 0 });
      await push(gen);
    } catch {
      if (gen === generation) useSync.setState({ state: "offline" });
    }
  })();
  return () => {
    if (generation === gen) generation += 1;
    if (timer) clearTimeout(timer);
    unsub();
  };
}
