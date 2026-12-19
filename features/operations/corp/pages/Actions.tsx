import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { api, errorText, useApi, usePortfolio, type Position } from "@shared/api";
import { noPermissionText, useHasRole } from "@shared/auth";
import { formatDay, formatMoney, formatQty, todayUk } from "@shared/format";
import {
  Button,
  DataTable,
  DateField,
  EmptyState,
  ErrorState,
  FormMessage,
  LoadingRows,
  NumberField,
  SecurityPicker,
  Select,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import type { SecurityHit } from "@shell/commandBar/tickerLookup";
import {
  ISO_DATE_RE,
  POSITIVE_DECIMAL_RE,
  previewSplitImpact,
  type CorporateActionDto,
  type CorporateActionType,
} from "../corpMath";

const ACTION_TYPES: { value: CorporateActionType; label: string }[] = [
  { value: "dividend", label: "dividend" },
  { value: "split", label: "split" },
  { value: "ticker_change", label: "ticker_change" },
];

const FILTER_TYPES = [
  { value: "", label: "all" },
  ...ACTION_TYPES,
];

function isActionType(v: string | undefined): v is CorporateActionType {
  return v === "split" || v === "dividend" || v === "ticker_change";
}

function tagClass(type: CorporateActionType): string {
  if (type === "dividend") return "rs-tag rs-tag--up";
  if (type === "split") return "rs-tag rs-tag--accent";
  return "rs-tag";
}

function formatRatioOrAmount(a: CorporateActionDto): string {
  if (a.type === "dividend") return formatMoney(a.ratioOrAmount, a.currency);
  if (a.type === "split") return `${formatQty(a.ratioOrAmount)}x`;
  return a.ratioOrAmount;
}

export default function Actions({ ticker, options }: FeaturePageProps) {
  const canTrade = useHasRole("trade");
  const isAdmin = useHasRole("admin");
  const { portfolio } = usePortfolio();

  const { data: resolved } = useApi<(SecurityHit & { active?: boolean })[]>(
    ticker ? `/api/securities/resolve/${encodeURIComponent(ticker)}` : null,
  );
  const preset = useMemo(() => resolved?.find((s) => s.active !== false) ?? null, [resolved]);

  const initialType = isActionType(options["type"]) ? options["type"] : "";
  const [filterType, setFilterType] = useState<string>(initialType);
  const [filterSecurity, setFilterSecurity] = useState<SecurityHit | null | undefined>(undefined);

  const [security, setSecurity] = useState<SecurityHit | null>(null);
  const [type, setType] = useState<CorporateActionType>("dividend");
  const [effectiveDate, setEffectiveDate] = useState(todayUk());
  const [ratioOrAmount, setRatioOrAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error" | "info"; text: string } | null>(null);
  const touchedFormSecurity = useRef(false);

  useEffect(() => {
    if (preset && !touchedFormSecurity.current) setSecurity(preset);
  }, [preset]);

  const activeFilterSecurity = filterSecurity === undefined ? preset : filterSecurity;
  const waitingForTicker = ticker !== null && filterSecurity === undefined && preset === null && resolved === null;
  const actionsPath = waitingForTicker
    ? null
    : activeFilterSecurity
      ? `/api/corp/actions?securityId=${encodeURIComponent(activeFilterSecurity.securityId)}`
      : "/api/corp/actions";

  const { data: actionsResp, updatedAt, error, reload } = useApi<{ actions: CorporateActionDto[] }>(actionsPath);
  const { data: positions } = useApi<Position[]>(
    portfolio ? `/api/portfolio/${encodeURIComponent(portfolio.portfolioId)}/positions?all=1` : null,
  );

  const allActions = useMemo(() => actionsResp?.actions ?? [], [actionsResp]);
  const filtered = useMemo(
    () => (filterType ? allActions.filter((a) => a.type === filterType) : allActions),
    [allActions, filterType],
  );

  useWindowStatus({ source: "corp", rows: actionsResp ? filtered.length : null, updatedAt });

  const heldPosition = useMemo(
    () => (security ? positions?.find((p) => p.securityId === security.securityId) ?? null : null),
    [positions, security],
  );

  const previewText = useMemo(() => {
    if (!security || !heldPosition || !POSITIVE_DECIMAL_RE.test(ratioOrAmount.trim())) return null;
    const qty = Number(heldPosition.quantity);
    const avgCost = Number(heldPosition.avgCost);
    const val = Number(ratioOrAmount.trim());
    if (!Number.isFinite(qty) || qty === 0 || !Number.isFinite(val)) return null;
    if (type === "split") {
      const p = previewSplitImpact(qty, avgCost, val);
      return `Preview on ${formatQty(qty)} ${security.symbol}: ${formatQty(p.newQuantity)} shares at avg cost ${formatMoney(p.newAvgCost, security.currency)} (notional delta ${formatMoney(p.notionalDelta, security.currency)}).`;
    }
    if (type === "dividend" && qty > 0) {
      return `Preview on ${formatQty(qty)} ${security.symbol}: ${formatMoney(qty * val, security.currency)} gross payout.`;
    }
    return null;
  }, [security, heldPosition, ratioOrAmount, type]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const fail = (text: string) => setMessage({ kind: "error", text });
    if (!security) return fail("Choose a security.");
    const trimmedDate = effectiveDate.trim();
    if (!ISO_DATE_RE.test(trimmedDate)) return fail("Use YYYY-MM-DD date format.");
    const trimmedVal = ratioOrAmount.trim();
    if (!POSITIVE_DECIMAL_RE.test(trimmedVal)) return fail("Enter a positive decimal ratio or amount.");

    setBusy(true);
    setMessage(null);
    try {
      const res = await api.post<{ action: CorporateActionDto }>("/api/corp/actions", {
        securityId: security.securityId,
        type,
        effectiveDate: trimmedDate,
        ratioOrAmount: trimmedVal,
      });
      setMessage({
        kind: "success",
        text: `Recorded ${res.action.type} for ${res.action.symbol} (${formatRatioOrAmount(res.action)}) effective ${formatDay(res.action.effectiveDate)}.`,
      });
      setRatioOrAmount("");
      reload();
    } catch (err) {
      setMessage({ kind: "error", text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = async (a: CorporateActionDto) => {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      await api.delete<void>(`/api/corp/actions/${encodeURIComponent(a.actionId)}`);
      setDeletingId(null);
      setMessage({ kind: "success", text: `Deleted ${a.type} for ${a.symbol} on ${formatDay(a.effectiveDate)}.` });
      reload();
    } catch (err) {
      setMessage({ kind: "error", text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  const counts = useMemo(() => {
    let splits = 0;
    let dividends = 0;
    let tickerChanges = 0;
    for (const a of allActions) {
      if (a.type === "split") splits++;
      else if (a.type === "dividend") dividends++;
      else tickerChanges++;
    }
    return { total: allActions.length, splits, dividends, tickerChanges };
  }, [allActions]);

  const columns: Column<CorporateActionDto>[] = [
    {
      key: "effectiveDate",
      header: "Effective",
      render: (a) => formatDay(a.effectiveDate),
      sortValue: (a) => a.effectiveDate,
      csvValue: (a) => a.effectiveDate,
    },
    {
      key: "symbol",
      header: "Symbol",
      render: (a) => (
        <span>
          <strong>{a.symbol}</strong> <span className="rs-muted">{a.exchange}</span>
        </span>
      ),
      sortValue: (a) => a.symbol,
      csvValue: (a) => `${a.symbol} ${a.exchange}`,
    },
    {
      key: "name",
      header: "Security",
      render: (a) => a.name,
      sortValue: (a) => a.name,
      csvValue: (a) => a.name,
    },
    {
      key: "type",
      header: "Type",
      render: (a) => <span className={tagClass(a.type)}>{a.type}</span>,
      sortValue: (a) => a.type,
      csvValue: (a) => a.type,
    },
    {
      key: "ratioOrAmount",
      header: "Ratio / Amount",
      numeric: true,
      render: (a) => formatRatioOrAmount(a),
      sortValue: (a) => Number(a.ratioOrAmount),
      csvValue: (a) => a.ratioOrAmount,
    },
    {
      key: "currency",
      header: "Ccy",
      render: (a) => a.currency,
      sortValue: (a) => a.currency,
      csvValue: (a) => a.currency,
    },
    {
      key: "createdBy",
      header: "By",
      render: (a) => a.createdBy,
      sortValue: (a) => a.createdBy,
      csvValue: (a) => a.createdBy,
    },
  ];

  if (isAdmin) {
    columns.push({
      key: "actions",
      header: "Manage",
      render: (a) =>
        deletingId === a.actionId ? (
          <span className="rs-actions">
            <Button disabled={busy} onClick={() => void confirmDelete(a)}>
              Yes, delete
            </Button>
            <Button onClick={() => setDeletingId(null)}>No</Button>
          </span>
        ) : (
          <Button disabled={busy} onClick={() => setDeletingId(a.actionId)}>
            Delete
          </Button>
        ),
    });
  }

  return (
    <div className="page">
      <div className="rs-strip">
        <div className="rs-cell">
          <span className="rs-cell__label">Actions</span>
          <span className="rs-cell__value">{counts.total}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Dividends</span>
          <span className="rs-cell__value">{counts.dividends}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Splits</span>
          <span className="rs-cell__value">{counts.splits}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Ticker changes</span>
          <span className="rs-cell__value">{counts.tickerChanges}</span>
        </div>
      </div>

      {canTrade ? (
        <form className="ui-form" onSubmit={(e) => void submit(e)} aria-label="New corporate action">
          <SecurityPicker
            value={security}
            onChange={(s) => {
              touchedFormSecurity.current = true;
              setSecurity(s);
            }}
          />
          <Select label="Type" value={type} onChange={(v) => setType(v as CorporateActionType)} options={ACTION_TYPES} />
          <DateField label="Effective date" value={effectiveDate} onChange={setEffectiveDate} />
          <NumberField
            label={type === "split" ? "Split ratio" : type === "dividend" ? "Per share" : "Ratio / value"}
            value={ratioOrAmount}
            onChange={setRatioOrAmount}
            placeholder={type === "split" ? "e.g. 2" : "e.g. 0.25"}
            hint={previewText ?? undefined}
          />
          <div className="ui-form-actions">
            <Button type="submit" primary disabled={busy}>
              Record action
            </Button>
          </div>
          <FormMessage kind={message?.kind ?? "info"}>{message?.text ?? ""}</FormMessage>
        </form>
      ) : (
        <p className="rs-note">{noPermissionText("trade")}</p>
      )}

      <h2 className="page__subheading">Corporate actions</h2>
      <div className="ui-form">
        <SecurityPicker
          label="Filter ticker"
          value={activeFilterSecurity ?? null}
          onChange={setFilterSecurity}
          hint="Clear to show every security."
        />
        <Select label="Filter type" value={filterType} onChange={setFilterType} options={FILTER_TYPES} />
      </div>

      {error && !actionsResp ? (
        <ErrorState message="Could not load corporate actions." details={error.message} onRetry={reload} />
      ) : !actionsResp ? (
        <LoadingRows rows={4} />
      ) : filtered.length === 0 ? (
        <EmptyState>No corporate actions match the current filter.</EmptyState>
      ) : (
        <DataTable
          label="Corporate actions"
          columns={columns}
          rows={filtered}
          rowKey={(a) => a.actionId}
          initialSort={{ key: "effectiveDate", dir: "desc" }}
          exportCsv="corp-actions"
        />
      )}
    </div>
  );
}
