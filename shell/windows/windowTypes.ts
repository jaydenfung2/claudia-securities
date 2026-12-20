/** Core window model types shared across shell/windows, MENU, GO, and pop-outs. */

/** 0 is "no link group", 1 to 4 are the colour groups. */
export type LinkGroup = 0 | 1 | 2 | 3 | 4;

export type WindowContent =
  | { kind: "open"; command: string; subpage: string; options: Record<string, string> }
  | { kind: "menu"; command: string | null; group?: string }
  | { kind: "go" }
  | { kind: "help"; command: string | null }
  | { kind: "search"; text: string }
  | { kind: "layouts" };

export interface WindowState {
  id: string;
  content: WindowContent;
  /** Ticker the window shows. Always null when the window cannot take one. */
  ticker: string | null;
  /** True when the manifest accepts a ticker, so group changes apply to it. */
  takesTicker: boolean;
  linkGroup: LinkGroup;
}

/** Where a new window goes: split the focused window, join its tab group, or take its place. */
export type OpenMode = "split" | "tab" | "replace";
