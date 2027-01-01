// Test helpers only: an in-memory D1 fake backed by node:sqlite, running the real migration.
import { DatabaseSync } from "node:sqlite";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { generateKeyPair, exportJWK, createLocalJWKSet, SignJWT, type JWTVerifyGetKey } from "jose";
import { clearUserCache } from "./auth/middleware";
import type { Env } from "./types";

type Bind = string | number | null;

class FakeStatement {
  constructor(
    readonly db: DatabaseSync,
    readonly sql: string,
    readonly params: Bind[] = [],
  ) {}
  bind(...params: Bind[]) {
    return new FakeStatement(this.db, this.sql, params);
  }
  run() {
    // Real D1 batch returns rows for SELECTs, so the stand-in does too.
    if (/^\s*(select|with)\b/i.test(this.sql)) {
      const results = this.db.prepare(this.sql).all(...this.params);
      return { success: true, results, meta: { changes: 0, last_row_id: 0 } };
    }
    const r = this.db.prepare(this.sql).run(...this.params);
    return {
      success: true,
      results: [],
      meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) },
    };
  }
  async first<T>(): Promise<T | null> {
    return (this.db.prepare(this.sql).get(...this.params) as T | undefined) ?? null;
  }
  async all<T>() {
    const results = this.db.prepare(this.sql).all(...this.params) as T[];
    return { success: true, results, meta: { changes: 0 } };
  }
}

let cachedMigrationsSql: string | null = null;

function loadMigrationsSql(): string {
  if (cachedMigrationsSql !== null) return cachedMigrationsSql;
  const parts: string[] = [];
  // The real core migrations, then feature migrations in deterministic order (matching gather-migrations.mjs).
  const coreDir = resolve(import.meta.dirname, "../core/migrations");
  for (const file of readdirSync(coreDir).filter((f) => f.endsWith(".sql")).sort()) {
    parts.push(readFileSync(resolve(coreDir, file), "utf8"));
  }
  const featuresDir = resolve(import.meta.dirname, "../features");
  if (existsSync(featuresDir)) {
    for (const group of readdirSync(featuresDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()) {
      const groupDir = resolve(featuresDir, group);
      for (const feat of readdirSync(groupDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()) {
        const mdir = resolve(groupDir, feat, "migrations");
        if (!existsSync(mdir)) continue;
        for (const file of readdirSync(mdir).filter((f) => f.endsWith(".sql")).sort()) {
          parts.push(readFileSync(resolve(mdir, file), "utf8"));
        }
      }
    }
  }
  cachedMigrationsSql = parts.join("\n;\n");
  return cachedMigrationsSql;
}

export function createFakeD1(): { d1: D1Database; raw: DatabaseSync } {
  // A new database means a new world: forget users cached from an earlier test database.
  clearUserCache();
  const raw = new DatabaseSync(":memory:");
  raw.exec(loadMigrationsSql());
  const d1 = {
    prepare: (sql: string) => new FakeStatement(raw, sql),
    async batch(stmts: FakeStatement[]) {
      raw.exec("BEGIN");
      try {
        const out = stmts.map((s) => s.run());
        raw.exec("COMMIT");
        return out;
      } catch (e) {
        raw.exec("ROLLBACK");
        throw e;
      }
    },
  } as unknown as D1Database;
  return { d1, raw };
}

export const TEAM = "pmtest.cloudflareaccess.com";
export const AUD = "test-aud-tag";

export async function createKeys() {
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "ES256", use: "sig" };
  const jwks: JWTVerifyGetKey = createLocalJWKSet({ keys: [jwk] });
  const sign = (
    claims: { email?: string; aud?: string; iss?: string; exp?: string | number } = {},
    key = privateKey,
  ) =>
    new SignJWT({ email: claims.email ?? "jaydenfung1@gmail.com" })
      .setProtectedHeader({ alg: "ES256", kid: "k1" })
      .setIssuer(claims.iss ?? `https://${TEAM}`)
      .setAudience(claims.aud ?? AUD)
      .setIssuedAt()
      .setExpirationTime(claims.exp ?? "5m")
      .sign(key);
  return { jwks, sign };
}

export function makeEnv(db: D1Database, extra: Partial<Env> = {}): Env {
  // Tests that need R2 pass their own DESKTOP_FILES.
  return { DB: db, DESKTOP_FILES: {} as R2Bucket, ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, ...extra };
}

export function seedUsers(raw: DatabaseSync) {
  raw.exec(`
    INSERT INTO users (user_id, email, username, initials, role, active) VALUES
      ('u_admin', 'Jaydenfung1@Gmail.com', 'jayden', 'JF', 'admin', 1),
      ('u_pm', 'pm@example.com', 'pmuser', 'PM', 'pm', 1),
      ('u_research', 'research@example.com', 'researcher', 'RS', 'research', 1),
      ('u_view', 'view@example.com', 'viewer', 'VW', 'view', 1),
      ('u_off', 'off@example.com', 'gone', 'OF', 'trade', 0);
  `);
}
