export const MACRO_REGIMES = ["risk_on", "risk_off", "inflation", "recession", "rates", "fx"] as const;
export type MacroRegime = (typeof MACRO_REGIMES)[number];

export interface MacroNote {
  noteId: string;
  regime: MacroRegime;
  title: string;
  body: string;
  createdBy: string;
  createdAt: string;
  version: number;
}
