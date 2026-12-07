export interface DevFallbackPolicyInput {
  authConfigured: boolean;
  databaseConfigured: boolean;
  nodeEnv?: string;
  nexusDesktop?: string;
}

/**
 * Determine whether requests without configured authentication may fall back to
 * the sandbox `DEV_USER`. Production builds, desktop builds (`NEXUS_DESKTOP=1`),
 * and any environment with `DATABASE_URL` configured MUST fail closed.
 */
export function shouldAllowDevFallbackUser(input: DevFallbackPolicyInput): boolean {
  if (input.authConfigured) return false;
  if (input.databaseConfigured) return false;
  if (input.nodeEnv === "production") return false;
  if (input.nexusDesktop === "1") return false;
  return true;
}
