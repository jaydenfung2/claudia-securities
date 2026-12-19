export const CALENDAR_CATEGORIES = [
  "macro",
  "earnings",
  "dividend",
  "corp_action",
  "catalyst",
  "custom",
] as const;

export type CalendarCategory = (typeof CALENDAR_CATEGORIES)[number];

export const CALENDAR_SCOPES = ["portfolio", "watchlist", "market"] as const;

export type CalendarScope = (typeof CALENDAR_SCOPES)[number];

export const CALENDAR_IMPACTS = ["high", "medium", "low"] as const;

export type CalendarImpact = (typeof CALENDAR_IMPACTS)[number];

export type CalendarSource =
  | "macro_schedule"
  | "nasdaq_earnings"
  | "corp_action"
  | "thesis_catalyst"
  | "polymarket"
  | "custom";

export interface CalendarItem {
  id: string;
  title: string;
  eventDate: string; // YYYY-MM-DD
  timeUk: string | null;
  category: CalendarCategory;
  scope: CalendarScope;
  impact: CalendarImpact;
  symbol: string | null;
  source: CalendarSource;
  note: string | null;
  url?: string | null;
  customEventId?: string;
}

export interface CustomCalEvent {
  eventId: string;
  title: string;
  eventDate: string; // YYYY-MM-DD
  timeUk: string | null;
  category: CalendarCategory;
  impact: CalendarImpact;
  symbol: string | null;
  note: string | null;
  createdBy: string;
  createdAt: string;
  version: number;
}
