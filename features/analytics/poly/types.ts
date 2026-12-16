export const POLY_ROLES = ["catalyst", "hedge", "macro", "thesis"] as const;
export const POLY_DIRECTIONS = ["yes", "no", "watch"] as const;

export type PolyLinkRole = (typeof POLY_ROLES)[number];
export type PolyLinkDirection = (typeof POLY_DIRECTIONS)[number];

export interface PolyLink {
  linkId: string;
  ticker: string | null;
  eventSlug: string;
  eventTitle: string;
  marketId: string | null;
  question: string;
  clobTokenId: string | null;
  role: PolyLinkRole;
  direction: PolyLinkDirection;
  note: string | null;
  createdBy: string;
  createdAt: string;
  version: number;
}
