import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { SqlClient } from "../../../modules/projects/projects.server.ts";

export interface AcceptanceDb {
  pg: PGlite;
  sql: SqlClient;
}

export async function createAcceptancePglite(): Promise<AcceptanceDb> {
  const pg = new PGlite();
  await pg.waitReady;

  const migrationsDir = join(process.cwd(), "migrations");
  const files = readdirSync(migrationsDir)
    .filter((name) => name.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b));

  for (const file of files) {
    const sqlText = readFileSync(join(migrationsDir, file), "utf8");
    await pg.exec(sqlText);
  }

  const sql: SqlClient = {
    async query<T = Record<string, unknown>>(text: string, params: unknown[] = []) {
      const res = await pg.query<T>(text, params);
      return res.rows;
    },
  };

  return { pg, sql };
}

export function createTempWorkspace(prefix = "thryvexa-accept-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function cleanupTempWorkspace(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

export async function withEnv<T>(
  overrides: Record<string, string | undefined>,
  fn: () => Promise<T> | T,
): Promise<T> {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key]);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of previous.entries()) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

export async function loadSrcModule<T = Record<string, unknown>>(relativeFromSrc: string): Promise<T> {
  const absPath = resolve(process.cwd(), "src", relativeFromSrc);
  return (await import(pathToFileURL(absPath).href)) as T;
}

export async function loadRepoModule<T = Record<string, unknown>>(relativeFromRoot: string): Promise<T> {
  const absPath = resolve(process.cwd(), relativeFromRoot);
  return (await import(pathToFileURL(absPath).href)) as T;
}
