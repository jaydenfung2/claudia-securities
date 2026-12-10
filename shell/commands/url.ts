import type { MenuResult, OpenResult } from "./parse";
import type { Registry } from "./registry";

/**
 * /<command>[/<TICKER>][/<subpage>][?opt=value]. Command and sub-page are
 * lower-case, the ticker is the upper-case display symbol.
 */
export function toUrl(r: OpenResult): string {
  const segs = [r.command.toLowerCase()];
  if (r.ticker) segs.push(r.ticker);
  if (r.subpage) segs.push(r.subpage.toLowerCase());
  const path = "/" + segs.map(encodeURIComponent).join("/");
  const q = new URLSearchParams(Object.entries(r.options)).toString();
  return q ? `${path}?${q}` : path;
}

function decode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/**
 * Inverse of toUrl, with no ticker lookup (URLs carry canonical symbols).
 * Returns null when the path names no registered command.
 *
 * For a ticker-taking command the first segment after the command is the
 * ticker, except that a lone segment equal to a sub-page key is read as that
 * sub-page with no ticker (toUrl emits that shape when no ticker is active).
 * An unknown sub-page gives a menu result. Undeclared options are dropped
 * with a notice, as on the command line.
 */
export function fromUrl(
  pathname: string,
  search: string,
  registry: Registry,
): OpenResult | MenuResult | null {
  const segs = pathname.split("/").filter(Boolean).map(decode);
  const cmd = segs[0];
  if (cmd === undefined) return null;
  const manifest = registry.resolve(cmd);
  if (!manifest) return null;

  const notices: string[] = [];
  const options: Record<string, string> = {};
  for (const [k, v] of new URLSearchParams(search)) {
    const key = k.toLowerCase();
    if (Object.hasOwn(manifest.options, key)) options[key] = v;
    else notices.push(`Unknown option ${key} ignored`);
  }

  let ticker: string | null = null;
  let subSeg: string | undefined;
  const a = segs[1]?.toUpperCase();
  const b = segs[2];
  if (manifest.ticker === "none") {
    subSeg = segs[1];
  } else if (a !== undefined && b === undefined && Object.hasOwn(manifest.subpages, a)) {
    subSeg = a;
  } else {
    ticker = a ?? null;
    subSeg = b;
  }

  const command = manifest.command;
  if (subSeg === undefined) return { kind: "open", command, ticker, subpage: "", options, notices };
  const subpage = subSeg.toUpperCase();
  if (subpage === "" || !Object.hasOwn(manifest.subpages, subpage)) return { kind: "menu", command, ticker, notices };
  return { kind: "open", command, ticker, subpage, options, notices };
}
