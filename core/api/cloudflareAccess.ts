import type { Env } from "../../worker/types";

export interface AccessSyncConfigStatus {
  configured: boolean;
  mode: "group" | "policy" | null;
}

export interface AccessSyncResult {
  configured: boolean;
  synced: boolean;
  action: "added" | "removed" | "unchanged" | "reconciled" | "skipped" | "failed";
  message: string;
}

type AccessRule = { email?: { email?: string }; [key: string]: unknown };

interface CfApiEnvelope<T> {
  success?: boolean;
  result?: T;
  errors?: { code?: number; message?: string }[];
}

interface CfAccessTargetObject {
  name?: string;
  decision?: string;
  precedence?: number;
  session_duration?: string;
  include?: AccessRule[];
  exclude?: AccessRule[];
  require?: AccessRule[];
}

interface ResolvedConfig {
  mode: "group" | "policy";
  token: string;
  url: string;
}

function resolveConfig(env: Pick<Env, "CF_ACCESS_API_TOKEN" | "CF_ACCOUNT_ID" | "CF_ACCESS_GROUP_ID" | "CF_ACCESS_APP_ID" | "CF_ACCESS_POLICY_ID">): ResolvedConfig | null {
  const token = env.CF_ACCESS_API_TOKEN?.trim();
  const accountId = env.CF_ACCOUNT_ID?.trim();
  if (!token || !accountId) return null;
  const groupId = env.CF_ACCESS_GROUP_ID?.trim();
  if (groupId) {
    return {
      mode: "group",
      token,
      url: `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/access/groups/${encodeURIComponent(groupId)}`,
    };
  }
  const appId = env.CF_ACCESS_APP_ID?.trim();
  const policyId = env.CF_ACCESS_POLICY_ID?.trim();
  if (appId && policyId) {
    return {
      mode: "policy",
      token,
      url: `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/access/apps/${encodeURIComponent(appId)}/policies/${encodeURIComponent(policyId)}`,
    };
  }
  return null;
}

export function getAccessSyncStatus(env: Pick<Env, "CF_ACCESS_API_TOKEN" | "CF_ACCOUNT_ID" | "CF_ACCESS_GROUP_ID" | "CF_ACCESS_APP_ID" | "CF_ACCESS_POLICY_ID">): AccessSyncConfigStatus {
  const cfg = resolveConfig(env);
  return { configured: cfg !== null, mode: cfg?.mode ?? null };
}

function emailOfRule(rule: AccessRule): string | null {
  const raw = rule?.email?.email;
  return typeof raw === "string" ? raw.trim().toLowerCase() : null;
}

function cfErrorText(status: number, body: CfApiEnvelope<unknown> | null): string {
  const first = body?.errors?.[0]?.message;
  return first ? `Cloudflare Access API (${status}): ${first}` : `Cloudflare Access API returned HTTP ${status}.`;
}

async function fetchTarget(cfg: ResolvedConfig, fetchImpl: typeof fetch): Promise<CfAccessTargetObject> {
  const res = await fetchImpl(cfg.url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      Accept: "application/json",
    },
  });
  const json = (await res.json().catch(() => null)) as CfApiEnvelope<CfAccessTargetObject> | null;
  if (!res.ok || !json?.success || !json.result) {
    throw new Error(cfErrorText(res.status, json));
  }
  return json.result;
}

async function putTarget(cfg: ResolvedConfig, current: CfAccessTargetObject, nextInclude: AccessRule[], fetchImpl: typeof fetch): Promise<void> {
  const payload: Record<string, unknown> = {
    name: current.name ?? "Claudia Securities Allowlist",
    include: nextInclude,
    exclude: Array.isArray(current.exclude) ? current.exclude : [],
    require: Array.isArray(current.require) ? current.require : [],
  };
  if (cfg.mode === "policy") {
    payload["decision"] = current.decision ?? "allow";
    if (typeof current.precedence === "number") payload["precedence"] = current.precedence;
    if (typeof current.session_duration === "string") payload["session_duration"] = current.session_duration;
  }

  const res = await fetchImpl(cfg.url, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json().catch(() => null)) as CfApiEnvelope<unknown> | null;
  if (!res.ok || !json?.success) {
    throw new Error(cfErrorText(res.status, json));
  }
}

/** Adds or removes a single email from the configured Cloudflare Access group or policy, preserving all other rules. */
export async function updateAccessEmail(
  env: Env,
  email: string,
  allow: boolean,
  fetchImpl: typeof fetch = fetch,
): Promise<AccessSyncResult> {
  const cfg = resolveConfig(env);
  if (!cfg) {
    return { configured: false, synced: false, action: "skipped", message: "Cloudflare Access API sync is not configured." };
  }
  const normalized = email.trim().toLowerCase();
  try {
    const current = await fetchTarget(cfg, fetchImpl);
    const rules = Array.isArray(current.include) ? [...current.include] : [];
    const exists = rules.some((r) => emailOfRule(r) === normalized);

    if (allow && exists) {
      return { configured: true, synced: true, action: "unchanged", message: `${normalized} is already in Cloudflare Access.` };
    }
    if (!allow && !exists) {
      return { configured: true, synced: true, action: "unchanged", message: `${normalized} was not in Cloudflare Access.` };
    }

    const nextRules = allow
      ? [...rules, { email: { email: normalized } }]
      : rules.filter((r) => emailOfRule(r) !== normalized);

    await putTarget(cfg, current, nextRules, fetchImpl);
    return {
      configured: true,
      synced: true,
      action: allow ? "added" : "removed",
      message: allow
        ? `Added ${normalized} to Cloudflare Access.`
        : `Removed ${normalized} from Cloudflare Access.`,
    };
  } catch (e) {
    return {
      configured: true,
      synced: false,
      action: "failed",
      message: e instanceof Error ? e.message : "Could not reach Cloudflare Access API.",
    };
  }
}

/** Reconciles all active and inactive D1 users against the configured Cloudflare Access group or policy. */
export async function syncAllUsersToAccess(
  env: Env,
  activeEmails: readonly string[],
  inactiveEmails: readonly string[],
  fetchImpl: typeof fetch = fetch,
): Promise<AccessSyncResult> {
  const cfg = resolveConfig(env);
  if (!cfg) {
    return { configured: false, synced: false, action: "skipped", message: "Cloudflare Access API sync is not configured." };
  }
  try {
    const current = await fetchTarget(cfg, fetchImpl);
    const rules = Array.isArray(current.include) ? [...current.include] : [];
    const inactiveSet = new Set(inactiveEmails.map((e) => e.trim().toLowerCase()));
    const activeSet = new Set(activeEmails.map((e) => e.trim().toLowerCase()));

    let removed = 0;
    const kept: AccessRule[] = [];
    const presentEmails = new Set<string>();
    for (const r of rules) {
      const em = emailOfRule(r);
      if (em && inactiveSet.has(em) && !activeSet.has(em)) {
        removed++;
        continue;
      }
      if (em) presentEmails.add(em);
      kept.push(r);
    }

    let added = 0;
    for (const em of activeSet) {
      if (!presentEmails.has(em)) {
        kept.push({ email: { email: em } });
        added++;
      }
    }

    if (added === 0 && removed === 0) {
      return {
        configured: true,
        synced: true,
        action: "unchanged",
        message: `Cloudflare Access already up to date (${activeSet.size} active user(s)).`,
      };
    }

    await putTarget(cfg, current, kept, fetchImpl);
    return {
      configured: true,
      synced: true,
      action: "reconciled",
      message: `Synced Cloudflare Access: +${added} added, -${removed} removed.`,
    };
  } catch (e) {
    return {
      configured: true,
      synced: false,
      action: "failed",
      message: e instanceof Error ? e.message : "Could not reach Cloudflare Access API.",
    };
  }
}
