import { defineFeature, type FeatureManifest } from "@shared/feature/defineFeature";
import { buildRegistry, type Registry } from "./registry";

const page = () => Promise.resolve({ default: () => null });

export function fixture(over: Partial<FeatureManifest> = {}): FeatureManifest {
  return defineFeature({
    command: "TEST",
    aliases: [],
    title: "Test",
    description: "Test feature.",
    group: "analytics",
    owner: "owner",
    ticker: "optional",
    subpages: { "": { title: "Main", page } },
    options: {},
    examples: [],
    reads: [],
    writes: [],
    minRole: "view",
    ...over,
  });
}

export const hedge = fixture({
  command: "HEDGE",
  aliases: ["HDG"],
  ticker: "optional",
  subpages: { "": { title: "Hedge", page }, PUTS: { title: "Puts", page } },
  options: { tenor: "string" },
});
export const opts = fixture({
  command: "OPTS",
  ticker: "required",
  subpages: { "": { title: "Options", page }, CHAIN: { title: "Chain", page } },
  options: { exp: "string" },
});
export const risk = fixture({
  command: "RISK",
  ticker: "none",
  group: "operations",
  subpages: { "": { title: "Risk", page }, FACTORS: { title: "Factors", page } },
});

export const SECURITIES = ["LLY", "MSFT", "BRK.B"];
export const lookupTicker = (w: string): Promise<string | null> =>
  Promise.resolve(SECURITIES.find((s) => s === w.toUpperCase()) ?? null);

export function fixtureRegistry(): Registry {
  const { registry, errors } = buildRegistry([hedge, opts, risk].map((manifest) => ({ manifest })));
  if (errors.length) throw new Error(errors.join("\n"));
  return registry;
}
