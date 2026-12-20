import type { ComponentType } from "react";

/** Roles from doc 04, lowest to highest. */
export const ROLES = ["view", "research", "trade", "pm", "admin"] as const;
export type Role = (typeof ROLES)[number];

export type FeatureGroup = "analytics" | "operations" | "reference";
export const DISPLAY_CATEGORIES = ["Portfolio", "Research", "Analytics", "Operations"] as const;
export type DisplayCategory = (typeof DISPLAY_CATEGORIES)[number];
export type TickerRule = "none" | "optional" | "required";
export type OptionType = "string" | "number" | "boolean";

const GROUP_DISPLAY_CATEGORY: Record<FeatureGroup, DisplayCategory> = {
  operations: "Operations",
  reference: "Portfolio",
  analytics: "Analytics",
};

/** Resolve the display category used by MENU and HELP. */
export function displayCategoryOf(m: FeatureManifest): string {
  const custom = m.menuCategory?.trim();
  if (custom) return custom;
  return GROUP_DISPLAY_CATEGORY[m.group];
}

/** Props every feature page receives from the shell. */
export interface FeaturePageProps {
  /** Internal security id once resolved (step 2). Display symbol for now. */
  ticker: string | null;
  /** Upper-case sub-page key, "" for the default page. */
  subpage: string;
  /** Parsed key=value options, already filtered to the manifest's declared options. */
  options: Record<string, string>;
}

export interface SubpageDef {
  title: string;
  /** Lazy import of a page module whose default export is the page component. */
  page: () => Promise<{ default: ComponentType<FeaturePageProps> }>;
}

export interface FeatureManifest {
  /** 2 to 6 upper-case letters, unique across the terminal. */
  command: string;
  aliases: string[];
  title: string;
  /** One or two sentences, shown on the HELP page. */
  description: string;
  group: FeatureGroup;
  /** Optional display category for modular MENU grouping (falls back to group). */
  menuCategory?: string;
  /** Optional sort order inside its MENU category. */
  menuOrder?: number;
  /** Optional extra search keywords for MENU and Command Bar discovery. */
  keywords?: string[];
  /** GitHub handle of the owner. */
  owner: string;
  ticker: TickerRule;
  /** Keys are upper-case single words. "" is the default page and must exist. */
  subpages: Record<string, SubpageDef>;
  /** Option name to type. Options always have defaults on the page side. */
  options: Record<string, OptionType>;
  /** Example command lines for HELP. */
  examples: string[];
  /** Path of the feature's API module, mounted at /api/<command-lowercase>/*. Omit if none. */
  api?: string;
  /** Shared data the feature reads and writes, enforced by the API layer. */
  reads: string[];
  writes: string[];
  minRole: Role;
}

/** Identity helper so manifests get type checking. */
export function defineFeature(m: FeatureManifest): FeatureManifest {
  return m;
}
