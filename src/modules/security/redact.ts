const SECRET_PATTERNS: Array<{ pattern: RegExp; replacement: string }> = [
  // Encrypted vault envelopes (v1 / v2 AES-256-GCM payloads)
  { pattern: /\bv1:[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, replacement: "[REDACTED_VAULT_V1]" },
  { pattern: /\bv2:[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, replacement: "[REDACTED_VAULT_V2]" },
  // OpenRouter, OpenAI, Anthropic, Groq, xAI, Fireworks, Together, Perplexity, GitHub, Google, Slack, Meta/WhatsApp, AWS keys
  { pattern: /\bsk-or-v1-[A-Za-z0-9]{16,}\b/g, replacement: "[REDACTED_OPENROUTER_KEY]" },
  { pattern: /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g, replacement: "[REDACTED_ANTHROPIC_KEY]" },
  { pattern: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}\b/g, replacement: "[REDACTED_API_KEY]" },
  { pattern: /\bgsk_[A-Za-z0-9_-]{20,}\b/g, replacement: "[REDACTED_GROQ_KEY]" },
  { pattern: /\bxai-[A-Za-z0-9_-]{16,}\b/g, replacement: "[REDACTED_XAI_KEY]" },
  { pattern: /\bfw_[A-Za-z0-9_-]{16,}\b/g, replacement: "[REDACTED_FIREWORKS_KEY]" },
  { pattern: /\btgp_v1_[A-Za-z0-9_-]{16,}\b/g, replacement: "[REDACTED_TOGETHER_KEY]" },
  { pattern: /\bpplx-[A-Za-z0-9_-]{16,}\b/g, replacement: "[REDACTED_PERPLEXITY_KEY]" },
  { pattern: /\bAIza[0-9A-Za-z_-]{20,}\b/g, replacement: "[REDACTED_GOOGLE_KEY]" },
  { pattern: /\bAQ\.[A-Za-z0-9_-]{20,}\b/g, replacement: "[REDACTED_GEMINI_TOKEN]" },
  { pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, replacement: "[REDACTED_GITHUB_TOKEN]" },
  { pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, replacement: "[REDACTED_GITHUB_PAT]" },
  { pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, replacement: "[REDACTED_SLACK_TOKEN]" },
  { pattern: /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]{12,}/gi, replacement: "https://hooks.slack.com/services/[REDACTED_SLACK_WEBHOOK]" },
  { pattern: /\bEAA[A-Za-z0-9]{20,}\b/g, replacement: "[REDACTED_META_TOKEN]" },
  { pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, replacement: "[REDACTED_AWS_KEY]" },
  // Bearer headers & connection strings (Postgres, SMTP, IMAP, Redis, Mongo) with embedded passwords
  { pattern: /(Authorization:\s*Bearer\s+)[^\s"'`]+/gi, replacement: "$1[REDACTED_TOKEN]" },
  { pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}\b/gi, replacement: "Bearer [REDACTED_TOKEN]" },
  { pattern: /((?:postgres(?:ql)?|smtps?|imaps?|rediss?|mongodb(?:\+srv)?):\/\/[^:\s/]+:)[^@\s]+(@)/gi, replacement: "$1[REDACTED_PASSWORD]$2" },
  // Generic JSON / env / protocol secret fields
  {
    pattern:
      /((?:api[_-]?key|secret|token|password|app[_-]?password|smtp[_-]?pass(?:word)?|imap[_-]?pass(?:word)?|access[_-]?token|refresh[_-]?token|auth[_-]?token|verify[_-]?token|webhook[_-]?secret|signing[_-]?secret|client[_-]?secret|bot[_-]?token|service[_-]?role)\s*[:=]\s*["']?)([A-Za-z0-9._~+/-]{8,})(["']?)/gi,
    replacement: "$1[REDACTED]$3",
  },
];

/**
 * Scrubs known credential and secret formats from strings before logging,
 * persisting telemetry, or returning error details to clients.
 */
export function redactSecrets(input: string): string {
  if (!input) return "";
  let out = input;
  for (const { pattern, replacement } of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

const SENSITIVE_KEY_RE =
  /^(?:.*(?:api[_-]?key|secret|token|password|app[_-]?password|smtp[_-]?pass|imap[_-]?pass|credential|private[_-]?key|authorization|encrypted[_-]?(?:secret|secrets|headers|env|value)).*)$/i;

/**
 * Recursively clones and redacts secret strings inside structured log metadata.
 */
export function redactUnknown<T>(value: T, seen = new WeakSet<object>()): T {
  if (typeof value === "string") {
    return redactSecrets(value) as T;
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  if (seen.has(value as object)) {
    return "[Circular]" as T;
  }
  seen.add(value as object);

  if (Array.isArray(value)) {
    return value.map((item) => redactUnknown(item, seen)) as T;
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_RE.test(k) && typeof v === "string" && v.length > 0) {
      out[k] = "[REDACTED]";
    } else {
      out[k] = redactUnknown(v, seen);
    }
  }
  return out as T;
}

/**
 * Produces a safe display preview for BYOK keys (never returning full prefix+body).
 */
export function maskApiKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 10) return "••••";
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}
