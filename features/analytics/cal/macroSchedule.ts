import type { CalendarImpact } from "./types";

export interface MacroScheduleEvent {
  id: string;
  date: string; // YYYY-MM-DD
  timeUk: string;
  title: string;
  impact: CalendarImpact;
  note: string;
}

const ev = (
  key: string,
  date: string,
  timeUk: string,
  title: string,
  impact: CalendarImpact,
  note: string,
): MacroScheduleEvent => ({
  id: `macro:${key}:${date}`,
  date,
  timeUk,
  title,
  impact,
  note,
});

/**
 * Curated global macro schedule covering 2025-2027.
 * UK release times reflect standard London time (GMT/BST conventions).
 * Note: 2027 FOMC/Treasury auction dates reflect published tentative calendars.
 */
export const MACRO_SCHEDULE: readonly MacroScheduleEvent[] = [
  // ---- 2025 Key Central Bank & US Releases ----
  ev("fomc", "2025-01-29", "19:00 UK", "FOMC Rate Decision", "high", "Federal Reserve policy statement and Chair press conference."),
  ev("ecb", "2025-01-30", "13:15 UK", "ECB Rate Decision", "high", "ECB Governing Council monetary policy decision."),
  ev("boe", "2025-02-06", "12:00 UK", "BoE MPC Decision (MPR)", "high", "Bank of England rate decision, minutes, and Monetary Policy Report."),
  ev("fomc", "2025-03-19", "18:00 UK", "FOMC Rate Decision (SEP)", "high", "Includes updated Summary of Economic Projections (dot plot)."),
  ev("boe", "2025-03-20", "12:00 UK", "BoE MPC Decision", "high", "Bank of England rate decision and minutes."),
  ev("ecb", "2025-03-06", "13:15 UK", "ECB Rate Decision", "high", "ECB Governing Council monetary policy decision."),
  ev("ecb", "2025-04-17", "13:15 UK", "ECB Rate Decision", "high", "ECB Governing Council monetary policy decision."),
  ev("fomc", "2025-05-07", "19:00 UK", "FOMC Rate Decision", "high", "Federal Reserve policy statement and press conference."),
  ev("boe", "2025-05-08", "12:00 UK", "BoE MPC Decision (MPR)", "high", "Includes quarterly Monetary Policy Report."),
  ev("ecb", "2025-06-05", "13:15 UK", "ECB Rate Decision", "high", "ECB Governing Council monetary policy decision."),
  ev("fomc", "2025-06-18", "19:00 UK", "FOMC Rate Decision (SEP)", "high", "Includes updated Summary of Economic Projections."),
  ev("boe", "2025-06-19", "12:00 UK", "BoE MPC Decision", "high", "Bank of England rate decision and minutes."),
  ev("ecb", "2025-07-24", "13:15 UK", "ECB Rate Decision", "high", "ECB Governing Council monetary policy decision."),
  ev("fomc", "2025-07-30", "19:00 UK", "FOMC Rate Decision", "high", "Federal Reserve policy statement and press conference."),
  ev("boe", "2025-08-07", "12:00 UK", "BoE MPC Decision (MPR)", "high", "Includes quarterly Monetary Policy Report."),
  ev("ecb", "2025-09-11", "13:15 UK", "ECB Rate Decision", "high", "ECB Governing Council monetary policy decision."),
  ev("fomc", "2025-09-17", "19:00 UK", "FOMC Rate Decision (SEP)", "high", "Includes updated Summary of Economic Projections."),
  ev("boe", "2025-09-18", "12:00 UK", "BoE MPC Decision", "high", "Bank of England rate decision and minutes."),
  ev("fomc", "2025-10-29", "18:00 UK", "FOMC Rate Decision", "high", "Federal Reserve policy statement and press conference."),
  ev("ecb", "2025-10-30", "13:15 UK", "ECB Rate Decision", "high", "ECB Governing Council monetary policy decision."),
  ev("boe", "2025-11-06", "12:00 UK", "BoE MPC Decision (MPR)", "high", "Includes quarterly Monetary Policy Report."),
  ev("nfp", "2025-12-05", "13:30 UK", "US Non-Farm Payrolls (Nov)", "high", "BLS Employment Situation report."),
  ev("cpi", "2025-12-10", "13:30 UK", "US CPI Inflation (Nov)", "high", "BLS headline and core CPI release."),
  ev("fomc", "2025-12-10", "19:00 UK", "FOMC Rate Decision (SEP)", "high", "Includes updated Summary of Economic Projections."),
  ev("ecb", "2025-12-18", "13:15 UK", "ECB Rate Decision", "high", "ECB Governing Council monetary policy decision."),
  ev("boe", "2025-12-18", "12:00 UK", "BoE MPC Decision", "high", "Bank of England rate decision and minutes."),

  // ---- 2026 Central Bank Decisions ----
  ev("fomc", "2026-01-28", "19:00 UK", "FOMC Rate Decision", "high", "Federal Reserve policy statement and press conference."),
  ev("boe", "2026-02-05", "12:00 UK", "BoE MPC Decision (MPR)", "high", "Bank of England rate decision and Monetary Policy Report."),
  ev("ecb", "2026-02-05", "13:15 UK", "ECB Rate Decision", "high", "ECB Governing Council monetary policy decision."),
  ev("fomc", "2026-03-18", "18:00 UK", "FOMC Rate Decision (SEP)", "high", "Includes updated Summary of Economic Projections."),
  ev("boe", "2026-03-19", "12:00 UK", "BoE MPC Decision", "high", "Bank of England rate decision and minutes."),
  ev("ecb", "2026-03-19", "13:15 UK", "ECB Rate Decision", "high", "ECB Governing Council monetary policy decision."),
  ev("fomc", "2026-04-29", "19:00 UK", "FOMC Rate Decision", "high", "Federal Reserve policy statement and press conference."),
  ev("boe", "2026-04-30", "12:00 UK", "BoE MPC Decision (MPR)", "high", "Bank of England rate decision and Monetary Policy Report."),
  ev("ecb", "2026-04-30", "13:15 UK", "ECB Rate Decision", "high", "ECB Governing Council monetary policy decision."),
  ev("ecb", "2026-06-11", "13:15 UK", "ECB Rate Decision", "high", "ECB Governing Council monetary policy decision."),
  ev("fomc", "2026-06-17", "19:00 UK", "FOMC Rate Decision (SEP)", "high", "Includes updated Summary of Economic Projections."),
  ev("boe", "2026-06-18", "12:00 UK", "BoE MPC Decision", "high", "Bank of England rate decision and minutes."),
  ev("ecb", "2026-07-23", "13:15 UK", "ECB Rate Decision", "high", "ECB Governing Council monetary policy decision."),
  ev("fomc", "2026-07-29", "19:00 UK", "FOMC Rate Decision", "high", "Federal Reserve policy statement and press conference."),
  ev("boe", "2026-07-30", "12:00 UK", "BoE MPC Decision (MPR)", "high", "Bank of England rate decision and Monetary Policy Report."),
  ev("ecb", "2026-09-10", "13:15 UK", "ECB Rate Decision", "high", "ECB Governing Council monetary policy decision."),
  ev("fomc", "2026-09-16", "19:00 UK", "FOMC Rate Decision (SEP)", "high", "Includes updated Summary of Economic Projections."),
  ev("boe", "2026-09-17", "12:00 UK", "BoE MPC Decision", "high", "Bank of England rate decision and minutes."),
  ev("fomc", "2026-10-28", "18:00 UK", "FOMC Rate Decision", "high", "Federal Reserve policy statement and press conference."),
  ev("ecb", "2026-10-29", "13:15 UK", "ECB Rate Decision", "high", "ECB Governing Council monetary policy decision."),
  ev("boe", "2026-11-05", "12:00 UK", "BoE MPC Decision (MPR)", "high", "Bank of England rate decision and Monetary Policy Report."),
  ev("fomc", "2026-12-09", "19:00 UK", "FOMC Rate Decision (SEP)", "high", "Final 2026 FOMC decision with Summary of Economic Projections."),
  ev("boe", "2026-12-17", "12:00 UK", "BoE MPC Decision", "high", "Bank of England rate decision and meeting minutes."),
  ev("ecb", "2026-12-17", "13:15 UK", "ECB Rate Decision", "high", "ECB Governing Council monetary policy decision and press conference."),

  // ---- 2026 Late-Year US Macro & Auctions ----
  ev("nfp", "2026-11-06", "13:30 UK", "US Non-Farm Payrolls (Oct)", "high", "BLS Employment Situation report."),
  ev("cpi", "2026-11-12", "13:30 UK", "US CPI Inflation (Oct)", "high", "BLS headline and core CPI release."),
  ev("pce", "2026-11-25", "13:30 UK", "US PCE Inflation (Oct)", "high", "BEA Personal Income and Outlays (core PCE price index)."),
  ev("nfp", "2026-12-04", "13:30 UK", "US Non-Farm Payrolls (Nov)", "high", "BLS Employment Situation report."),
  ev("ust10", "2026-12-08", "18:00 UK", "US 10Y Treasury Auction", "medium", "10-year note auction; bidding closes 13:00 ET."),
  ev("cpi", "2026-12-10", "13:30 UK", "US CPI Inflation (Nov)", "high", "BLS headline and core CPI release."),
  ev("ust30", "2026-12-10", "18:00 UK", "US 30Y Treasury Auction", "medium", "30-year bond reopening auction; bidding closes 13:00 ET."),
  ev("pce", "2026-12-23", "13:30 UK", "US PCE Inflation (Nov)", "high", "BEA Personal Income and Outlays shifted ahead of Christmas Eve."),
  ev("gdp", "2026-12-23", "13:30 UK", "US Q3 GDP (Third Estimate)", "medium", "BEA final revision to Q3 2026 real GDP."),

  // ---- 2027 FOMC Meetings (Revised Tentative Schedule) ----
  ev("fomc", "2027-01-27", "19:00 UK", "FOMC Rate Decision", "high", "Federal Reserve policy statement and press conference."),
  ev("fomc", "2027-03-17", "18:00 UK", "FOMC Rate Decision (SEP)", "high", "Includes updated Summary of Economic Projections (dot plot)."),
  ev("fomc", "2027-04-28", "19:00 UK", "FOMC Rate Decision", "high", "Federal Reserve policy statement and press conference."),
  ev("fomc", "2027-06-09", "19:00 UK", "FOMC Rate Decision (SEP)", "high", "Includes updated Summary of Economic Projections."),
  ev("fomc", "2027-07-28", "19:00 UK", "FOMC Rate Decision", "high", "Federal Reserve policy statement and press conference."),
  ev("fomc", "2027-09-15", "19:00 UK", "FOMC Rate Decision (SEP)", "high", "Includes updated Summary of Economic Projections."),
  ev("fomc-strat", "2027-10-27", "18:00 UK", "FOMC Strategy Meeting", "medium", "Monetary Policy Strategy Meeting (no scheduled rate decision)."),
  ev("fomc", "2027-11-17", "19:00 UK", "FOMC Rate Decision (SEP)", "high", "Final scheduled 2027 FOMC rate decision with SEP."),

  // ---- 2027 BoE MPC Decisions ----
  ev("boe", "2027-02-04", "12:00 UK", "BoE MPC Decision (MPR)", "high", "Bank of England rate decision and Monetary Policy Report."),
  ev("boe", "2027-03-18", "12:00 UK", "BoE MPC Decision", "high", "Bank of England rate decision and minutes."),
  ev("boe", "2027-04-29", "12:00 UK", "BoE MPC Decision (MPR)", "high", "Bank of England rate decision and Monetary Policy Report."),
  ev("boe", "2027-06-17", "12:00 UK", "BoE MPC Decision", "high", "Bank of England rate decision and minutes."),
  ev("boe", "2027-07-29", "12:00 UK", "BoE MPC Decision (MPR)", "high", "Bank of England rate decision and Monetary Policy Report."),
  ev("boe", "2027-09-16", "12:00 UK", "BoE MPC Decision", "high", "Bank of England rate decision and minutes."),
  ev("boe", "2027-11-04", "12:00 UK", "BoE MPC Decision (MPR)", "high", "Bank of England rate decision and Monetary Policy Report."),
  ev("boe", "2027-12-16", "12:00 UK", "BoE MPC Decision", "high", "Bank of England rate decision and minutes."),

  // ---- 2027 ECB Rate Decisions ----
  ev("ecb", "2027-02-04", "13:15 UK", "ECB Rate Decision", "high", "ECB Governing Council monetary policy decision."),
  ev("ecb", "2027-03-18", "13:15 UK", "ECB Rate Decision", "high", "ECB Governing Council monetary policy decision."),
  ev("ecb", "2027-04-29", "13:15 UK", "ECB Rate Decision", "high", "ECB Governing Council monetary policy decision."),
  ev("ecb", "2027-06-10", "13:15 UK", "ECB Rate Decision", "high", "ECB Governing Council monetary policy decision."),
  ev("ecb", "2027-07-22", "13:15 UK", "ECB Rate Decision", "high", "ECB Governing Council monetary policy decision."),
  ev("ecb", "2027-09-09", "13:15 UK", "ECB Rate Decision", "high", "ECB Governing Council monetary policy decision."),
  ev("ecb", "2027-10-28", "13:15 UK", "ECB Rate Decision", "high", "ECB Governing Council monetary policy decision."),
  ev("ecb", "2027-12-16", "13:15 UK", "ECB Rate Decision", "high", "ECB Governing Council monetary policy decision."),

  // ---- 2027 US Non-Farm Payrolls (BLS) ----
  ev("nfp", "2027-01-08", "13:30 UK", "US Non-Farm Payrolls (Dec)", "high", "BLS Employment Situation report."),
  ev("nfp", "2027-02-05", "13:30 UK", "US Non-Farm Payrolls (Jan)", "high", "BLS Employment Situation report."),
  ev("nfp", "2027-03-05", "13:30 UK", "US Non-Farm Payrolls (Feb)", "high", "BLS Employment Situation report."),
  ev("nfp", "2027-04-02", "13:30 UK", "US Non-Farm Payrolls (Mar)", "high", "BLS Employment Situation report."),
  ev("nfp", "2027-05-07", "13:30 UK", "US Non-Farm Payrolls (Apr)", "high", "BLS Employment Situation report."),
  ev("nfp", "2027-06-04", "13:30 UK", "US Non-Farm Payrolls (May)", "high", "BLS Employment Situation report."),
  ev("nfp", "2027-07-02", "13:30 UK", "US Non-Farm Payrolls (Jun)", "high", "BLS Employment Situation report."),
  ev("nfp", "2027-08-06", "13:30 UK", "US Non-Farm Payrolls (Jul)", "high", "BLS Employment Situation report."),
  ev("nfp", "2027-09-03", "13:30 UK", "US Non-Farm Payrolls (Aug)", "high", "BLS Employment Situation report."),
  ev("nfp", "2027-10-08", "13:30 UK", "US Non-Farm Payrolls (Sep)", "high", "BLS Employment Situation report."),
  ev("nfp", "2027-11-05", "13:30 UK", "US Non-Farm Payrolls (Oct)", "high", "BLS Employment Situation report."),
  ev("nfp", "2027-12-03", "13:30 UK", "US Non-Farm Payrolls (Nov)", "high", "BLS Employment Situation report."),

  // ---- 2027 US CPI Inflation (BLS) ----
  ev("cpi", "2027-01-13", "13:30 UK", "US CPI Inflation (Dec)", "high", "BLS headline and core CPI release."),
  ev("cpi", "2027-02-11", "13:30 UK", "US CPI Inflation (Jan)", "high", "BLS headline and core CPI release."),
  ev("cpi", "2027-03-10", "12:30 UK", "US CPI Inflation (Feb)", "high", "BLS CPI release during US/UK DST gap."),
  ev("cpi", "2027-04-13", "13:30 UK", "US CPI Inflation (Mar)", "high", "BLS headline and core CPI release."),
  ev("cpi", "2027-05-12", "13:30 UK", "US CPI Inflation (Apr)", "high", "BLS headline and core CPI release."),
  ev("cpi", "2027-06-10", "13:30 UK", "US CPI Inflation (May)", "high", "BLS headline and core CPI release."),
  ev("cpi", "2027-07-14", "13:30 UK", "US CPI Inflation (Jun)", "high", "BLS headline and core CPI release."),
  ev("cpi", "2027-08-11", "13:30 UK", "US CPI Inflation (Jul)", "high", "BLS headline and core CPI release."),
  ev("cpi", "2027-09-14", "13:30 UK", "US CPI Inflation (Aug)", "high", "BLS headline and core CPI release."),
  ev("cpi", "2027-10-14", "13:30 UK", "US CPI Inflation (Sep)", "high", "BLS headline and core CPI release."),
  ev("cpi", "2027-11-10", "13:30 UK", "US CPI Inflation (Oct)", "high", "BLS headline and core CPI release."),
  ev("cpi", "2027-12-10", "13:30 UK", "US CPI Inflation (Nov)", "high", "BLS headline and core CPI release."),

  // ---- 2027 US PCE Inflation & GDP (BEA) ----
  ev("pce", "2027-01-28", "13:30 UK", "US PCE Inflation (Dec)", "high", "BEA Personal Income and Outlays (core PCE)."),
  ev("gdp", "2027-01-28", "13:30 UK", "US Q4 GDP (Advance)", "high", "BEA advance estimate for Q4 2026 real GDP."),
  ev("pce", "2027-02-25", "13:30 UK", "US PCE Inflation (Jan)", "high", "BEA Personal Income and Outlays (core PCE)."),
  ev("gdp", "2027-02-25", "13:30 UK", "US Q4 GDP (Second)", "medium", "BEA second estimate for Q4 2026 real GDP."),
  ev("pce", "2027-03-31", "13:30 UK", "US PCE Inflation (Feb)", "high", "BEA Personal Income and Outlays (core PCE)."),
  ev("gdp", "2027-03-31", "13:30 UK", "US Q4 GDP (Third)", "medium", "BEA third estimate for Q4 2026 real GDP."),
  ev("pce", "2027-04-29", "13:30 UK", "US PCE Inflation (Mar)", "high", "BEA Personal Income and Outlays (core PCE)."),
  ev("gdp", "2027-04-29", "13:30 UK", "US Q1 GDP (Advance)", "high", "BEA advance estimate for Q1 2027 real GDP."),
  ev("pce", "2027-05-27", "13:30 UK", "US PCE Inflation (Apr)", "high", "BEA Personal Income and Outlays (core PCE)."),
  ev("gdp", "2027-05-27", "13:30 UK", "US Q1 GDP (Second)", "medium", "BEA second estimate for Q1 2027 real GDP."),
  ev("pce", "2027-06-25", "13:30 UK", "US PCE Inflation (May)", "high", "BEA Personal Income and Outlays (core PCE)."),
  ev("gdp", "2027-06-25", "13:30 UK", "US Q1 GDP (Third)", "medium", "BEA third estimate for Q1 2027 real GDP."),
  ev("pce", "2027-07-29", "13:30 UK", "US PCE Inflation (Jun)", "high", "BEA Personal Income and Outlays (core PCE)."),
  ev("gdp", "2027-07-29", "13:30 UK", "US Q2 GDP (Advance)", "high", "BEA advance estimate for Q2 2027 real GDP."),
  ev("pce", "2027-08-25", "13:30 UK", "US PCE Inflation (Jul)", "high", "BEA Personal Income and Outlays (core PCE)."),
  ev("gdp", "2027-08-25", "13:30 UK", "US Q2 GDP (Second)", "medium", "BEA second estimate for Q2 2027 real GDP."),
  ev("pce", "2027-09-30", "13:30 UK", "US PCE Inflation (Aug)", "high", "BEA Personal Income and Outlays (core PCE)."),
  ev("gdp", "2027-09-30", "13:30 UK", "US Q2 GDP (Third)", "medium", "BEA third estimate for Q2 2027 real GDP."),
  ev("pce", "2027-10-28", "12:30 UK", "US PCE Inflation (Sep)", "high", "BEA PCE release during US/UK DST gap."),
  ev("gdp", "2027-10-28", "12:30 UK", "US Q3 GDP (Advance)", "high", "BEA advance estimate for Q3 2027 real GDP."),
  ev("pce", "2027-11-24", "13:30 UK", "US PCE Inflation (Oct)", "high", "BEA Personal Income and Outlays (core PCE)."),
  ev("gdp", "2027-11-24", "13:30 UK", "US Q3 GDP (Second)", "medium", "BEA second estimate for Q3 2027 real GDP."),
  ev("pce", "2027-12-22", "13:30 UK", "US PCE Inflation (Nov)", "high", "BEA Personal Income and Outlays (core PCE)."),
  ev("gdp", "2027-12-22", "13:30 UK", "US Q3 GDP (Third)", "medium", "BEA third estimate for Q3 2027 real GDP."),

  // ---- 2027 US 10Y & 30Y Treasury Auctions (Tentative 2nd-Week Cycle) ----
  ev("ust10", "2027-01-12", "18:00 UK", "US 10Y Treasury Auction", "medium", "Tentative 10-year note auction; closes 13:00 ET."),
  ev("ust30", "2027-01-13", "18:00 UK", "US 30Y Treasury Auction", "medium", "Tentative 30-year bond auction; closes 13:00 ET."),
  ev("ust10", "2027-02-10", "18:00 UK", "US 10Y Treasury Auction", "medium", "Quarterly refunding 10Y note auction (tentative)."),
  ev("ust30", "2027-02-11", "18:00 UK", "US 30Y Treasury Auction", "medium", "Quarterly refunding 30Y bond auction (tentative)."),
  ev("ust10", "2027-03-10", "17:00 UK", "US 10Y Treasury Auction", "medium", "10-year note reopening auction (tentative)."),
  ev("ust30", "2027-03-11", "17:00 UK", "US 30Y Treasury Auction", "medium", "30-year bond reopening auction (tentative)."),
  ev("ust10", "2027-04-13", "18:00 UK", "US 10Y Treasury Auction", "medium", "10-year note reopening auction (tentative)."),
  ev("ust30", "2027-04-14", "18:00 UK", "US 30Y Treasury Auction", "medium", "30-year bond reopening auction (tentative)."),
  ev("ust10", "2027-05-12", "18:00 UK", "US 10Y Treasury Auction", "medium", "Quarterly refunding 10Y note auction (tentative)."),
  ev("ust30", "2027-05-13", "18:00 UK", "US 30Y Treasury Auction", "medium", "Quarterly refunding 30Y bond auction (tentative)."),
  ev("ust10", "2027-06-09", "18:00 UK", "US 10Y Treasury Auction", "medium", "10-year note reopening auction (tentative)."),
  ev("ust30", "2027-06-10", "18:00 UK", "US 30Y Treasury Auction", "medium", "30-year bond reopening auction (tentative)."),
  ev("ust10", "2027-07-13", "18:00 UK", "US 10Y Treasury Auction", "medium", "10-year note reopening auction (tentative)."),
  ev("ust30", "2027-07-14", "18:00 UK", "US 30Y Treasury Auction", "medium", "30-year bond reopening auction (tentative)."),
  ev("ust10", "2027-08-11", "18:00 UK", "US 10Y Treasury Auction", "medium", "Quarterly refunding 10Y note auction (tentative)."),
  ev("ust30", "2027-08-12", "18:00 UK", "US 30Y Treasury Auction", "medium", "Quarterly refunding 30Y bond auction (tentative)."),
  ev("ust10", "2027-09-08", "18:00 UK", "US 10Y Treasury Auction", "medium", "10-year note reopening auction (tentative)."),
  ev("ust30", "2027-09-09", "18:00 UK", "US 30Y Treasury Auction", "medium", "30-year bond reopening auction (tentative)."),
  ev("ust10", "2027-10-13", "18:00 UK", "US 10Y Treasury Auction", "medium", "10-year note reopening auction (tentative)."),
  ev("ust30", "2027-10-14", "18:00 UK", "US 30Y Treasury Auction", "medium", "30-year bond reopening auction (tentative)."),
  ev("ust10", "2027-11-10", "18:00 UK", "US 10Y Treasury Auction", "medium", "Quarterly refunding 10Y note auction (tentative)."),
  ev("ust30", "2027-11-12", "18:00 UK", "US 30Y Treasury Auction", "medium", "Quarterly refunding 30Y bond auction (tentative)."),
  ev("ust10", "2027-12-08", "18:00 UK", "US 10Y Treasury Auction", "medium", "10-year note reopening auction (tentative)."),
  ev("ust30", "2027-12-09", "18:00 UK", "US 30Y Treasury Auction", "medium", "30-year bond reopening auction (tentative)."),
];
