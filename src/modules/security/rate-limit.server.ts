import { redactSecrets } from "./redact.ts";

interface BucketEntry {
  timestamps: number[];
}

const buckets = new Map<string, BucketEntry>();

export interface RateLimitPolicy {
  keyPrefix: string;
  limit: number;
  windowMs: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export function clientKeyFromRequest(request: Request, userId?: string): string {
  if (userId) return `user:${userId}`;
  const fwd = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const realIp = request.headers.get("x-real-ip")?.trim();
  return `ip:${redactSecrets(fwd || realIp || "loopback").slice(0, 64)}`;
}

export function checkRateLimit(identifier: string, policy: RateLimitPolicy, now = Date.now()): RateLimitDecision {
  const key = `${policy.keyPrefix}:${identifier}`;
  const cutoff = now - policy.windowMs;
  const existing = buckets.get(key)?.timestamps ?? [];
  const active = existing.filter((t) => t > cutoff);

  if (active.length >= policy.limit) {
    const oldest = active[0] ?? now;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + policy.windowMs - now) / 1000));
    buckets.set(key, { timestamps: active });
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds,
    };
  }

  active.push(now);
  buckets.set(key, { timestamps: active });

  // Opportunistic sweep when map grows large
  if (buckets.size > 2000) {
    for (const [k, entry] of buckets.entries()) {
      const fresh = entry.timestamps.filter((t) => t > cutoff);
      if (fresh.length === 0) buckets.delete(k);
      else entry.timestamps = fresh;
    }
  }

  return {
    allowed: true,
    remaining: Math.max(0, policy.limit - active.length),
    retryAfterSeconds: 0,
  };
}

export function rateLimitResponse(decision: RateLimitDecision, message = "Too many requests. Please slow down."): Response {
  return Response.json(
    { ok: false, error: message, retryAfterSeconds: decision.retryAfterSeconds },
    {
      status: 429,
      headers: {
        "Retry-After": String(decision.retryAfterSeconds),
      },
    },
  );
}

export function resetRateLimitBuckets() {
  buckets.clear();
}
