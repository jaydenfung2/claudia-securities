import type { FeatureManifest } from "@shared/feature/defineFeature";
import type { Registry } from "./registry";
import { HELP_KEYS_TOPIC, isReserved } from "./reserved";

/** Open a feature page. `subpage` is "" for the default page. */
export interface OpenResult {
  kind: "open";
  command: string;
  ticker: string | null;
  subpage: string;
  options: Record<string, string>;
  notices: string[];
}
/** Show the feature's sub-page menu (unknown sub-page). */
export interface MenuResult {
  kind: "menu";
  command: string;
  ticker: string | null;
  notices: string[];
}
export type ParseResult =
  | OpenResult
  | MenuResult
  /** First word was not a command but is a ticker: make it the active ticker. */
  | { kind: "setTicker"; ticker: string }
  /** Nothing matched: open search results for this (upper-case) text. */
  | { kind: "search"; text: string }
  /** HELP (command null) or HELP <COMMAND>. */
  | { kind: "help"; command: string | null }
  /** Reserved shell command with its remaining words. */
  | { kind: "shell"; command: string; args: string[] }
  /** One-line message for the user. */
  | { kind: "error"; message: string }
  | { kind: "empty" };

export interface ParseContext {
  registry: Registry;
  activeTicker: string | null;
  /** Canonical display symbol for a word, or null when it is not a security. */
  lookupTicker: (word: string) => Promise<string | null>;
  /** Per-user aliases. Only used when the first word is not a real command. */
  personalAliases?: Record<string, string>;
}

/** Upper-case a word; for key=value, lower-case the key and keep the value's case. */
function normalise(word: string): string {
  const eq = word.indexOf("=");
  if (eq < 0) return word.toUpperCase();
  return word.slice(0, eq).toLowerCase() + word.slice(eq);
}

function splitOption(word: string): [string, string] {
  const eq = word.indexOf("=");
  return [word.slice(0, eq), word.slice(eq + 1)];
}

function describeTicker(m: FeatureManifest): string {
  return m.ticker === "none"
    ? `${m.command} takes no ticker.`
    : `${m.command} needs a ticker, e.g. ${m.command} MSFT.`;
}

/**
 * Parse one command line. Grammar: COMMAND [TICKER] [SUBPAGE] [key=value ...].
 *
 * Reconciling "next word is ticker, else sub-page" (rule 4) with "unknown
 * sub-page opens the menu" (rule 6): for a command that takes a ticker, when the
 * first word after it is neither a known ticker nor a known sub-page we cannot
 * tell what the user meant, so we return a search for that word. Once a ticker
 * has been matched (or for ticker "none" features, which have nothing else the
 * word could be) an unknown word opens the sub-page menu.
 */
export async function parseCommand(input: string, ctx: ParseContext): Promise<ParseResult> {
  const words = input.trim().split(/\s+/).filter(Boolean).map(normalise);
  const first = words[0];
  if (first === undefined) return { kind: "empty" };
  const rest = words.slice(1);

  if (isReserved(first)) {
    if (first === "HELP") {
      const topic = rest[0];
      if (topic === undefined) return { kind: "help", command: null };
      if (topic === HELP_KEYS_TOPIC) return { kind: "help", command: HELP_KEYS_TOPIC };
      const target = ctx.registry.resolve(topic);
      if (target) return { kind: "help", command: target.command };
      if (isReserved(topic)) return { kind: "help", command: topic };
      return { kind: "error", message: `Unknown command ${topic}.` };
    }
    return { kind: "shell", command: first, args: rest };
  }

  const manifest = ctx.registry.resolve(first);
  if (!manifest) {
    const target = ctx.personalAliases && lookupAlias(ctx.personalAliases, first);
    if (target) {
      // Expanded once, without personal aliases, so aliases cannot chain or loop.
      return parseCommand([target, ...rest].join(" "), { ...ctx, personalAliases: undefined });
    }
    const ticker = await ctx.lookupTicker(first);
    if (ticker) return { kind: "setTicker", ticker };
    return { kind: "search", text: words.join(" ") };
  }

  const notices: string[] = [];
  const options: Record<string, string> = {};
  const positional: string[] = [];
  for (const w of rest) {
    if (!w.includes("=")) {
      positional.push(w);
      continue;
    }
    const [key, value] = splitOption(w);
    if (key === "") notices.push(`Malformed option ${w} ignored`);
    else if (Object.hasOwn(manifest.options, key)) options[key] = value;
    else notices.push(`Unknown option ${key} ignored`);
  }

  const command = manifest.command;
  const takesTicker = manifest.ticker !== "none";
  let typedTicker: string | null = null;
  let subpage = "";
  let isMenu = false;
  let consumed = 0;

  const word = positional[0];
  if (word !== undefined) {
    if (positional.length === 1 && Object.hasOwn(manifest.subpages, word)) {
      consumed = 1;
      subpage = word;
    } else {
      if (takesTicker) typedTicker = await ctx.lookupTicker(word);
      if (typedTicker) {
        consumed = 1;
        const sub = positional[1];
        if (sub !== undefined) {
          consumed = 2;
          if (Object.hasOwn(manifest.subpages, sub)) subpage = sub;
          else isMenu = true;
        }
      } else if (Object.hasOwn(manifest.subpages, word)) {
        consumed = 1;
        subpage = word;
      } else if (!takesTicker) {
        if (await ctx.lookupTicker(word)) return { kind: "error", message: describeTicker(manifest) };
        consumed = 1;
        isMenu = true;
      } else {
        return { kind: "search", text: word };
      }
    }
  }

  for (const extra of positional.slice(consumed)) notices.push(`Extra word ${extra} ignored`);

  const ticker = takesTicker ? (typedTicker ?? ctx.activeTicker) : null;
  if (manifest.ticker === "required" && ticker === null) {
    return { kind: "error", message: describeTicker(manifest) };
  }
  if (isMenu) return { kind: "menu", command, ticker, notices };
  return { kind: "open", command, ticker, subpage, options, notices };
}

function lookupAlias(aliases: Record<string, string>, word: string): string | undefined {
  for (const [k, v] of Object.entries(aliases)) if (k.toUpperCase() === word) return v;
  return undefined;
}
