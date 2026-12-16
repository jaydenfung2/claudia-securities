export interface CompGroup {
  groupId: string;
  name: string;
  anchorTicker: string | null;
  symbols: string[];
  note: string | null;
  createdBy: string;
  createdAt: string;
  version: number;
}
