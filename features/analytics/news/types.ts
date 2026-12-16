export const PIN_SENTIMENTS = ["bull", "bear", "catalyst", "risk", "info"] as const;
export type PinSentiment = (typeof PIN_SENTIMENTS)[number];

export interface NewsPin {
  pinId: string;
  ticker: string | null;
  title: string;
  url: string | null;
  source: string;
  publishedAt: string | null;
  sentiment: PinSentiment;
  note: string | null;
  createdBy: string;
  createdAt: string;
  version: number;
}
