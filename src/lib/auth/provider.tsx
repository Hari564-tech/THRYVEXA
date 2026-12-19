import { useEffect, type ReactNode } from "react";
import { initFirebaseClientSession } from "./firebase-browser";

/**
 * App-wide client provider mounted once near the root (`src/routes/__root.tsx`).
 * Initializes Firebase Auth session sync cleanly on mount alongside Better Auth.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  useEffect(() => {
    void initFirebaseClientSession();
  }, []);
  return <>{children}</>;
}
