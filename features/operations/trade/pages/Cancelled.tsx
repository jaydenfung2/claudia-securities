import { useState } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { useApi, usePortfolio, type Trade } from "@shared/api";
import {
  Button,
  DateField,
  EmptyState,
  ErrorState,
  LoadingRows,
  SecurityPicker,
  useOpenCommand,
  useWindowStatus,
} from "@shared/ui";
import type { SecurityHit } from "@shell/commandBar/tickerLookup";
import { TradeGrid } from "../TradeGrid";
import { usePresetSecurity } from "../usePresetSecurity";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export default function Cancelled({ ticker, options }: FeaturePageProps) {
  const openCommand = useOpenCommand();
  const { portfolio, error: pError, retry } = usePortfolio();
  const preset = usePresetSecurity(ticker);
  const asked = options["date"];
  const [date, setDate] = useState(asked && DAY_RE.test(asked) ? asked : "");
  const [picked, setPicked] = useState<SecurityHit | null | undefined>(undefined);

  const security = picked === undefined ? preset : picked;
  const query = new URLSearchParams({ status: "cancelled", limit: "200" });
  if (date) query.set("date", date);
  if (security) query.set("securityId", security.securityId);
  const base = portfolio ? `/api/portfolio/${encodeURIComponent(portfolio.portfolioId)}/trades` : null;
  const waiting = ticker !== null && picked === undefined && preset === null;
  const { data, updatedAt, error, reload } = useApi<Trade[]>(base && !waiting ? `${base}?${query.toString()}` : null);
  const cancelledTrades = (data ?? []).filter((t) => t.status === "cancelled");

  useWindowStatus({ source: "cancelled", rows: data ? cancelledTrades.length : null, updatedAt });

  if (pError) return <ErrorState message="Could not load the portfolio." details={pError.message} onRetry={retry} />;
  if (!portfolio) return <LoadingRows />;

  return (
    <div className="page">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
        <p className="muted" style={{ fontSize: 12, margin: 0 }}>
          Cancelled trades are hidden from the active blotter and standard exports. Full records remain in D1 and AUDIT.
        </p>
        <div style={{ display: "flex", gap: 4 }}>
          <Button onClick={() => openCommand("TRADE", { subpage: "BLOTTER", mode: "tab" })}>Active blotter</Button>
          <Button onClick={() => openCommand("AUDIT", { options: { table: "trades" }, mode: "tab" })}>Audit trail</Button>
        </div>
      </div>
      <div className="ui-form">
        <DateField label="Date" value={date} onChange={setDate} optional hint="Blank shows every date." />
        <SecurityPicker
          label="Ticker"
          value={security ?? null}
          onChange={setPicked}
          hint="Clear the box to show every security."
        />
      </div>
      {error && !data ? (
        <ErrorState message="Could not load cancelled trades." details={error.message} onRetry={reload} />
      ) : !data ? (
        <LoadingRows />
      ) : cancelledTrades.length === 0 ? (
        <EmptyState>No cancelled trades match the current filters.</EmptyState>
      ) : (
        <TradeGrid
          label="Cancelled trades"
          trades={cancelledTrades}
          includeCancelled
          exportCsv="cancelled-trades"
        />
      )}
    </div>
  );
}
