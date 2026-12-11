import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { ApiError } from "../errors";
import type { Env } from "../types";

export const ACCESS_JWT_HEADER = "Cf-Access-Jwt-Assertion";

export interface Identity {
  email: string;
}

const remoteJwks = new Map<string, JWTVerifyGetKey>();

function teamOrigin(teamDomain: string): string {
  const host = teamDomain.replace(/^https?:\/\//, "").replace(/\/+$/, "");
  return `https://${host}`;
}

function defaultJwks(teamDomain: string): JWTVerifyGetKey {
  const origin = teamOrigin(teamDomain);
  let jwks = remoteJwks.get(origin);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${origin}/cdn-cgi/access/certs`));
    remoteJwks.set(origin, jwks);
  }
  return jwks;
}

function isLocalHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1";
}

/** wrangler.jsonc ships with REPLACE_... values until Cloudflare Access is set up. */
const isPlaceholder = (v: string) => v.includes("REPLACE");

const unauthenticated = (msg = "Sign in required.") => new ApiError("unauthenticated", msg);

/**
 * Resolves the caller's identity. Dev bypass only when AUTH_MODE === "dev"
 * AND the request host is localhost/127.0.0.1. Anything else requires a valid
 * Cloudflare Access token.
 *
 * `jwks` is an injection point for tests (no network).
 */
export async function verifyAccess(
  request: Request,
  env: Pick<Env, "ACCESS_TEAM_DOMAIN" | "ACCESS_AUD" | "AUTH_MODE" | "DEV_USER_EMAIL">,
  jwks?: JWTVerifyGetKey,
): Promise<Identity> {
  if (env.AUTH_MODE === "dev") {
    const hostname = new URL(request.url).hostname;
    if (!isLocalHost(hostname)) {
      throw unauthenticated("Dev auth mode is only allowed on localhost.");
    }
    if (!env.DEV_USER_EMAIL) throw unauthenticated("DEV_USER_EMAIL is not set.");
    return { email: env.DEV_USER_EMAIL };
  }

  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD || isPlaceholder(env.ACCESS_TEAM_DOMAIN) || isPlaceholder(env.ACCESS_AUD)) {
    throw new ApiError("unavailable", "Login is not configured yet.");
  }

  const token = request.headers.get(ACCESS_JWT_HEADER);
  if (!token) throw unauthenticated();

  try {
    const { payload } = await jwtVerify(token, jwks ?? defaultJwks(env.ACCESS_TEAM_DOMAIN), {
      issuer: teamOrigin(env.ACCESS_TEAM_DOMAIN),
      audience: env.ACCESS_AUD,
    });
    const email = payload["email"];
    if (typeof email !== "string" || email === "") throw new Error("no email claim");
    return { email };
  } catch {
    throw unauthenticated("Invalid sign-in token.");
  }
}
