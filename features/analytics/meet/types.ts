export const outcomes = ["approved", "deferred", "declined", "escalated", "cancelled"] as const;
export type MeetingOutcome = typeof outcomes[number];

export interface MeetingItem {
  id: string;
  date: string;
  symbol: string | null;
  title: string;
  note: string;
  status: "suggested" | MeetingOutcome;
  createdBy: string;
  decision: string;
  decidedBy: string | null;
  version: number;
  own?: boolean;
  icResult?: "resolved" | "cancelled" | null;
  icNote?: string | null;
  icBy?: string | null;
  icAt?: string | null;
}
