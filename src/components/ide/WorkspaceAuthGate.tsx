import { FirebaseAuthCard } from "@/components/auth/FirebaseAuthCard";
import { ThryvexaLogo } from "@/components/Logo";

export function WorkspaceAuthGate({ onAuthenticated }: { onAuthenticated?: () => void }) {
  return (
    <main className="grid min-h-dvh place-items-center bg-void px-4 py-10 text-ink">
      <div className="tvx-dialog-enter w-full max-w-md space-y-5 rounded-xl border border-line bg-panel p-6 shadow-2xl">
        <div className="flex flex-col items-center text-center">
          <ThryvexaLogo variant="full" />
          <p className="mt-3 text-xs text-mist">
            Sign in with Firebase Auth or a local workstation account to unlock your project files, 15 autonomous agents, and terminal runner.
          </p>
        </div>

        <FirebaseAuthCard
          onAuthenticated={() => {
            if (onAuthenticated) {
              onAuthenticated();
            } else {
              window.location.reload();
            }
          }}
        />
      </div>
    </main>
  );
}
