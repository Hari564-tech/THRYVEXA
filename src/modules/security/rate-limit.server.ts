import { redactSecrets } from "./redact.ts";

interface BucketEntry {
  timestamps: number[];
}

export interface RateLimitSqlClient {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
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
  source?: "database" | "memory";
}

export function clientIpFromRequest(request: Request): string {
  const fwd = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const realIp = request.headers.get("x-real-ip")?.trim();
  return redactSecrets(fwd || realIp || "loopback").slice(0, 64);
}

export function clientKeyFromRequest(request: Request, userId?: string): string {
  if (userId) return `user:${userId}`;
  return `ip:${clientIpFromRequest(request)}`;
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
      source: "memory",
    };
  }

  active.push(now);
  buckets.set(key, { timestamps: active });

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
    source: "memory",
  };
}

/**
 * Atomic PostgreSQL / PGLite backed rate limiter that shares counters across
 * horizontal server instances and survives restarts. Falls back cleanly to
 * local memory only if the database table/connection is unavailable.
 */
export async function checkDistributedRateLimit(
  identifier: string,
  policy: RateLimitPolicy,
  sqlOverride?: RateLimitSqlClient,
): Promise<RateLimitDecision> {
  const bucketKey = `${policy.keyPrefix}:${identifier}`.slice(0, 180);
  const windowMs = Math.max(1000, Math.floor(policy.windowMs));

  try {
    const sql: RateLimitSqlClient =
      sqlOverride ?? (await import("@/lib/db").then((m) => m.getSql()));
    const nextResetIso = new Date(Date.now() + windowMs).toISOString();

    const rows = await sql.query<{ hit_count: number; remaining_sec: number }>(
      `insert into ide_rate_limits (bucket_key, hit_count, window_ms, reset_at, updated_at)
       values ($1, 1, $2::int, $3::timestamptz, now())
       on conflict (bucket_key) do update set
         hit_count = case
           when ide_rate_limits.reset_at <= now() then 1
           else ide_rate_limits.hit_count + 1
         end,
         window_ms = $2::int,
         reset_at = case
           when ide_rate_limits.reset_at <= now() then $3::timestamptz
           else ide_rate_limits.reset_at
         end,
         updated_at = now()
       returning hit_count, greatest(1, ceil(extract(epoch from (reset_at - now()))))::int as remaining_sec`,
      [bucketKey, windowMs, nextResetIso],
    );

    const row = rows[0];
    if (!row) {
      return checkRateLimit(identifier, policy);
    }

    const hits = Number(row.hit_count) || 1;
    const allowed = hits <= policy.limit;
    return {
      allowed,
      remaining: Math.max(0, policy.limit - hits),
      retryAfterSeconds: allowed ? 0 : Math.max(1, Number(row.remaining_sec) || Math.ceil(windowMs / 1000)),
      source: "database",
    };
  } catch {
    return checkRateLimit(identifier, policy);
  }
}

/**
 * Enforces both per-user (when authenticated) and per-IP rate limits in DB.
 */
export async function enforceUserAndIpRateLimit(
  request: Request,
  userId: string | undefined,
  policy: RateLimitPolicy,
  sqlOverride?: RateLimitSqlClient,
): Promise<RateLimitDecision> {
  const ip = clientIpFromRequest(request);
  const ipDecision = await checkDistributedRateLimit(
    `ip:${ip}`,
    {
      keyPrefix: policy.keyPrefix,
      limit: userId ? Math.max(policy.limit * 2, policy.limit + 10) : policy.limit,
      windowMs: policy.windowMs,
    },
    sqlOverride,
  );
  if (!ipDecision.allowed) return ipDecision;

  if (userId) {
    return checkDistributedRateLimit(`user:${userId}`, policy, sqlOverride);
  }
  return ipDecision;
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
