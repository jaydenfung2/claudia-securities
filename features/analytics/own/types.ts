export interface InstHolder {
  ownerName: string;
  date: string | null;
  sharesHeld: number | null;
  sharesChange: number | null;
  sharesChangePct: number | null;
  marketValue: number | null;
  pctOfShares: number | null;
  cik: string | null;
  url: string | null;
}

export interface ShortInterestRow {
  settlementDate: string;
  interest: number | null;
  avgDailyShareVolume: number | null;
  daysToCover: number | null;
}

export interface CapAllocYear {
  label: string;
  fiscalYear: number;
  end: string;
  revenue: number | null;
  operatingIncome: number | null;
  netIncome: number | null;
  ocf: number | null;
  capex: number | null;
  fcf: number | null;
  rd: number | null;
  buybacks: number | null;
  dividends: number | null;
  sbcIssuanceProxy: number | null;
  equity: number | null;
  longTermDebt: number | null;
  cash: number | null;
  dilutedShares: number | null;
  sharesChangePct: number | null;
  netPayout: number | null;
  netPayoutRatio: number | null;
  fcfReinvestmentPct: number | null;
  investedCapital: number | null;
}

export interface CapAllocSummary {
  years: CapAllocYear[];
  totalOcf: number | null;
  totalCapex: number | null;
  totalFcf: number | null;
  totalRd: number | null;
  totalBuybacks: number | null;
  totalDividends: number | null;
  totalSbcIssuanceProxy: number | null;
  netPayoutRatio: number | null;
  fcfReinvestmentPct: number | null;
  avgShareChangePct: number | null;
  incrementalRoic3Y: number | null;
  incrementalRoic5Y: number | null;
  hasEstimatedLines: boolean;
}

export interface ActivistFilingTag {
  form: string;
  filed: string;
  description: string;
  url: string;
  accession: string;
}

export interface OwnWatch {
  watchId: string;
  holderName: string;
  cik: string | null;
  note: string | null;
  createdBy: string;
  createdAt: string;
  version: number;
}
