import type { LocalRoute } from "./types";

interface Compiled {
  route: LocalRoute;
  segments: string[];
}

const table: Compiled[] = [];

const split = (path: string): string[] => path.split("/").filter((s) => s !== "");

/**
 * Add routes. Matched in registration order. A pattern that is already registered keeps its place and
 * takes the new handler, so starting the local layer twice does not duplicate anything.
 */
export function registerLocalRoutes(routes: readonly LocalRoute[]): void {
  for (const route of routes) {
    const compiled = { route, segments: split(route.pattern) };
    const at = table.findIndex((c) => c.route.pattern === route.pattern);
    if (at >= 0) table[at] = compiled;
    else table.push(compiled);
  }
}

/** Test hook. */
export function clearLocalRoutes(): void {
  table.length = 0;
}

function decode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** The first route whose pattern matches `path` (no query), with its ":name" params URI-decoded. */
export function matchLocalRoute(path: string): { route: LocalRoute; params: Record<string, string> } | null {
  const parts = split(path);
  for (const { route, segments } of table) {
    if (segments.length !== parts.length) continue;
    const params: Record<string, string> = {};
    let ok = true;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i] as string;
      const part = parts[i] as string;
      if (seg.startsWith(":")) params[seg.slice(1)] = decode(part);
      else if (seg !== part) {
        ok = false;
        break;
      }
    }
    if (ok) return { route, params };
  }
  return null;
}
