import { useMemo, useState } from "react";
import {
  api,
  errorText,
  loadPortfolio,
  priceKeyOf,
  useApi,
  type Listing,
  type Position,
  type QuotesResponse,
} from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatDay } from "@shared/format";
import { fetchCboeQuote } from "@shared/market";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  FormMessage,
  LoadingRows,
  NumberField,
  Select,
  TextField,
  useSetActiveTicker,
  useSetSubpage,
  useWindowStatus,
  type Column,
  type SelectOption,
} from "@shared/ui";
import { evaluateAllRules } from "../alertEngine";
import type { AlertEvent, AlertKind, AlertRule, EvalSnapshot } from "../types";

const KIND_OPTIONS: SelectOption[] = [
  { value: "price_above", label: "Price above" },
  { value: "price_below", label: "Price below" },
  { value: "pct_move_abs", label: "Daily % move (abs)" },
  { value: "high_52w", label: "Near / new 52W high (%)" },
  { value: "low_52w", label: "Near / new 52W low (%)" },
  { value: "weight_above", label: "Portfolio weight above (%)" },
  { value: "drawdown_below", label: "Drawdown below (%)" },
  { value: "new_filing", label: "New filing count" },
];

const KIND_LABEL: Record<AlertKind, string> = {
  price_above: "Price above",
  price_below: "Price below",
  pct_move_abs: "Daily % move",
  high_52w: "52W high",
  low_52w: "52W low",
  weight_above: "Weight above",
  drawdown_below: "Drawdown below",
  new_filing: "New filing",
};

function thresholdHint(kind: AlertKind): string {
  switch (kind) {
    case "high_52w":
    case "low_52w":
      return "Percent within level (0 = at or beyond 52W extreme).";
    case "pct_move_abs":
      return "Absolute daily percent move from previous close.";
    case "drawdown_below":
      return "Percent drawdown threshold (e.g. -10 for 10% below peak).";
    case "weight_above":
      return "Position weight percent of portfolio value.";
    case "new_filing":
      return "Minimum new filing count (default 1).";
    default:
      return "Price level in security currency.";
  }
}

function toFinite(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined || raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

export default function Active({ ticker, options }: FeaturePageProps) {
  const filterSymbol = (options["symbol"] ?? ticker ?? "").trim().toUpperCase();
  const query = filterSymbol ? `?symbol=${encodeURIComponent(filterSymbol)}` : "";
  const res = useApi<{ rules: AlertRule[] }>(`/api/alert/rules${query}`);
  const setSubpage = useSetSubpage();
  const setActiveTicker = useSetActiveTicker();

  const [symbol, setSymbol] = useState(filterSymbol);
  const [kind, setKind] = useState<AlertKind>("price_above");
  const [threshold, setThreshold] = useState("");
  const [cooldownMins, setCooldownMins] = useState("60");
  const [note, setNote] = useState("");
  const [busyEval, setBusyEval] = useState(false);
  const [msg, setMsg] = useState<{ kind: "info" | "success" | "error"; text: string } | null>(null);

  const rules = res.data?.rules ?? [];
  const activeCount = useMemo(() => rules.filter((r) => r.active).length, [rules]);

  useWindowStatus({
    source: filterSymbol ? `Alert rules (${filterSymbol})` : "Alert rules (D1)",
    rows: rules.length,
    updatedAt: null,
    stale: false,
  });

  const createRule = async () => {
    setMsg(null);
    const parsedThreshold = Number(threshold.trim());
    if (threshold.trim() === "" || !Number.isFinite(parsedThreshold)) {
      setMsg({ kind: "error", text: "Enter a numeric threshold." });
      return;
    }
    const parsedCooldown = cooldownMins.trim() === "" ? 60 : Number(cooldownMins.trim());
    if (!Number.isInteger(parsedCooldown) || parsedCooldown < 0) {
      setMsg({ kind: "error", text: "Cooldown must be a whole number of minutes (0 or more)." });
      return;
    }
    try {
      await api.post("/api/alert/rules", {
        symbol: symbol.trim() ? symbol.trim().toUpperCase() : null,
        kind,
        threshold: parsedThreshold,
        cooldownMins: parsedCooldown,
        note: note.trim() || null,
      });
      setThreshold("");
      setNote("");
      setMsg({ kind: "success", text: "Alert rule created." });
      res.reload();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const toggleRule = async (r: AlertRule) => {
    setMsg(null);
    try {
      await api.patch(`/api/alert/rules/${encodeURIComponent(r.ruleId)}`, {
        version: r.version,
        active: !r.active,
      });
      setMsg({ kind: "success", text: `Rule ${r.active ? "paused" : "activated"}.` });
      res.reload();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const deleteRule = async (r: AlertRule) => {
    setMsg(null);
    try {
      await api.delete(`/api/alert/rules/${encodeURIComponent(r.ruleId)}`);
      setMsg({ kind: "success", text: "Alert rule deleted." });
      res.reload();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const evaluateNow = async () => {
    setMsg(null);
    const activeRules = rules.filter((r) => r.active);
    if (activeRules.length === 0) {
      setMsg({ kind: "info", text: "No active rules to evaluate." });
      return;
    }
    setBusyEval(true);
    try {
      const symbols = [
        ...new Set(
          activeRules
            .map((r) => r.symbol?.toUpperCase() ?? null)
            .filter((s): s is string => s !== null),
        ),
      ];

      const keyBySymbol = new Map<string, string>();
      await Promise.all(
        symbols.map(async (sym) => {
          try {
            const listings = await api.get<Listing[]>(`/api/listings/resolve/${encodeURIComponent(sym)}`);
            const first = listings[0];
            if (first) keyBySymbol.set(sym, priceKeyOf(first));
          } catch {
            // Skip unresolved listings cleanly.
          }
        }),
      );

      const ids = [...new Set(keyBySymbol.values())];
      const quotesRes =
        ids.length > 0
          ? await api.get<QuotesResponse>(
              `/api/market/quotes?ids=${encodeURIComponent(ids.join(","))}&base=GBP`,
            )
          : null;

      const snapsBySymbol: Record<string, EvalSnapshot> = {};
      for (const sym of symbols) {
        const key = keyBySymbol.get(sym);
        const q = key && quotesRes ? quotesRes.quotes[key] : undefined;
        if (!q) continue;
        snapsBySymbol[sym] = {
          symbol: sym,
          price: toFinite(q.price),
          previousClose: toFinite(q.previousClose),
          week52High: toFinite(q.detail?.week52High),
          week52Low: toFinite(q.detail?.week52Low),
        };
      }

      const missingSymbols = symbols.filter((sym) => !snapsBySymbol[sym]);
      if (missingSymbols.length > 0) {
        await Promise.all(
          missingSymbols.map(async (sym) => {
            const cq = await fetchCboeQuote(sym).catch(() => null);
            if (!cq || !(cq.price > 0)) return;
            snapsBySymbol[sym] = {
              symbol: sym,
              price: cq.price,
              previousClose: cq.prevClose ?? null,
              week52High: cq.week52High ?? null,
              week52Low: cq.week52Low ?? null,
            };
          }),
        );
      }

      if (activeRules.some((r) => r.kind === "weight_above")) {
        try {
          const portfolio = await loadPortfolio();
          const positions = await api.get<Position[]>(
            `/api/portfolio/${encodeURIComponent(portfolio.portfolioId)}/positions`,
          );
          const open = positions.filter((p) => (toFinite(p.quantity) ?? 0) !== 0);
          const values = open.map((p) => {
            const qty = toFinite(p.quantity) ?? 0;
            const sym = p.symbol.toUpperCase();
            const px = snapsBySymbol[sym]?.price ?? toFinite(p.avgCost) ?? 0;
            return { sym, value: Math.abs(qty * px) };
          });
          const total = values.reduce((acc, v) => acc + v.value, 0);
          if (total > 0) {
            for (const v of values) {
              const prev = snapsBySymbol[v.sym] ?? { symbol: v.sym };
              snapsBySymbol[v.sym] = { ...prev, weightPct: (v.value / total) * 100 };
            }
          }
        } catch {
          // Positions unavailable; price-based rules still evaluate.
        }
      }

      const eventsRes = await api.get<{ events: AlertEvent[] }>("/api/alert/events");
      const lastByRuleId: Record<string, string> = {};
      for (const ev of eventsRes.events) {
        if (!ev.ruleId) continue;
        const prev = lastByRuleId[ev.ruleId];
        if (!prev || Date.parse(ev.triggeredAt) > Date.parse(prev)) {
          lastByRuleId[ev.ruleId] = ev.triggeredAt;
        }
      }

      const nowIso = new Date().toISOString();
      const triggered = evaluateAllRules(activeRules, snapsBySymbol, lastByRuleId, nowIso);
      await Promise.all(
        triggered.map((t) =>
          api.post("/api/alert/events", {
            ruleId: t.ruleId,
            symbol: t.symbol,
            message: t.message,
            triggeredValue: t.value,
            triggeredAt: nowIso,
          }),
        ),
      );

      setMsg({
        kind: triggered.length > 0 ? "success" : "info",
        text: `Evaluated ${activeRules.length} active rule(s) against ${Object.keys(snapsBySymbol).length} snapshot(s). Triggered ${triggered.length} alert(s).`,
      });
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    } finally {
      setBusyEval(false);
    }
  };

  const cols: Column<AlertRule>[] = [
    {
      key: "symbol",
      header: "Symbol",
      sortValue: (r) => r.symbol ?? "PORTFOLIO",
      render: (r) =>
        r.symbol ? (
          <button type="button" className="rs-link" onClick={() => setActiveTicker(r.symbol ?? "")}>
            <strong>{r.symbol}</strong>
          </button>
        ) : (
          <span className="rs-muted">Portfolio</span>
        ),
    },
    {
      key: "kind",
      header: "Condition",
      sortValue: (r) => KIND_LABEL[r.kind],
      render: (r) => KIND_LABEL[r.kind],
    },
    {
      key: "threshold",
      header: "Threshold",
      numeric: true,
      sortValue: (r) => r.threshold,
      render: (r) => r.threshold.toFixed(2),
    },
    {
      key: "cooldown",
      header: "Cooldown (m)",
      numeric: true,
      sortValue: (r) => r.cooldownMins,
      render: (r) => String(r.cooldownMins),
    },
    {
      key: "status",
      header: "Status",
      sortValue: (r) => (r.active ? "Active" : "Paused"),
      render: (r) => (
        <span className={r.active ? "rs-tag rs-tag--up" : "rs-tag"}>
          {r.active ? "Active" : "Paused"}
        </span>
      ),
    },
    {
      key: "note",
      header: "Note",
      sortValue: (r) => r.note ?? "",
      render: (r) => r.note ?? <span className="rs-muted">—</span>,
    },
    {
      key: "created",
      header: "Created",
      sortValue: (r) => r.createdAt,
      csvValue: (r) => `${r.createdBy} ${formatDay(r.createdAt.slice(0, 10))}`,
      render: (r) => `${r.createdBy} · ${formatDay(r.createdAt.slice(0, 10))}`,
    },
    {
      key: "actions",
      header: "",
      render: (r) => (
        <div className="rs-actions">
          <Button onClick={() => void toggleRule(r)}>{r.active ? "Pause" : "Activate"}</Button>
          <Button onClick={() => void deleteRule(r)}>Delete</Button>
        </div>
      ),
    },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Alert Rules</h2>
          <div className="rs-head__sub">
            {activeCount} active of {rules.length} rule(s){filterSymbol ? ` for ${filterSymbol}` : ""}
          </div>
        </div>
        <div className="rs-actions">
          <Button primary disabled={busyEval} onClick={() => void evaluateNow()}>
            {busyEval ? "Evaluating..." : "Evaluate now"}
          </Button>
          <Button onClick={() => setSubpage("LOG")}>Event Log</Button>
        </div>
      </div>

      <div className="rs-card">
        <h3 className="rs-card__title">New alert rule</h3>
        <div className="ui-form">
          <TextField
            label="Symbol"
            value={symbol}
            onChange={(v) => setSymbol(v.toUpperCase())}
            placeholder="e.g. NVDA (blank = portfolio)"
            maxLength={20}
          />
          <Select
            label="Condition"
            value={kind}
            onChange={(v) => setKind(v as AlertKind)}
            options={KIND_OPTIONS}
          />
          <NumberField
            label="Threshold"
            value={threshold}
            onChange={setThreshold}
            allowNegative
            placeholder="e.g. 150.00"
            hint={thresholdHint(kind)}
          />
          <NumberField
            label="Cooldown (mins)"
            value={cooldownMins}
            onChange={setCooldownMins}
            placeholder="60"
            hint="Suppresses duplicate triggers inside this window."
          />
          <TextField
            label="Note"
            value={note}
            onChange={setNote}
            placeholder="Optional trigger rationale"
            maxLength={500}
          />
          <div className="rs-actions">
            <Button primary onClick={() => void createRule()}>
              Create rule
            </Button>
          </div>
          {msg && <FormMessage kind={msg.kind}>{msg.text}</FormMessage>}
        </div>
      </div>

      {res.loading && !res.data ? (
        <LoadingRows rows={5} />
      ) : res.error && !res.data ? (
        <ErrorState message="Could not load alert rules." details={res.error.message} onRetry={res.reload} />
      ) : rules.length === 0 ? (
        <EmptyState>No alert rules configured yet. Create a rule above to start monitoring.</EmptyState>
      ) : (
        <DataTable
          label="Alert rules"
          columns={cols}
          rows={rules}
          rowKey={(r) => r.ruleId}
          exportCsv="alert-rules"
        />
      )}
    </div>
  );
}
