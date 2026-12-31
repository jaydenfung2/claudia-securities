import { useMemo, useState } from "react";
import { api, errorText, useConnectivityStore } from "@shared/api";
import { useHasRole } from "@shared/auth";
import {
  Button,
  DataTable,
  ErrorState,
  FormMessage,
  LoadingRows,
  NumberField,
  Select,
  TextField,
  useOpenCommand,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import { computeLiquidity, computePortfolioRisk, evaluateLimits } from "@features/analytics/risk/riskMath";
import {
  ACTUAL_LIMIT_METRICS,
  limitScopeOf,
  partitionRiskLimits,
  RISK_LIMIT_METRICS,
  RISK_LIMIT_PRESETS,
  TESTING_LIMIT_METRICS,
  type LimitBreach,
  type LimitMetrics,
  type RiskLimit,
  type RiskLimitMetric,
  type RiskLimitPreset,
  type RiskLimitScope,
  type RiskLimitSeverity,
} from "@features/analytics/risk/types";
import { useRiskData } from "@features/analytics/risk/useRiskData";

export type LimitsViewScope = "all" | "actual" | "hist";

const ACTUAL_METRIC_OPTIONS = ACTUAL_LIMIT_METRICS.map((metric) => ({
  value: metric,
  label: `[${RISK_LIMIT_METRICS[metric].category === "Actual Performance" ? "Perf" : "Structure"}] ${RISK_LIMIT_METRICS[metric].label}`,
}));

const TESTING_METRIC_OPTIONS = TESTING_LIMIT_METRICS.map((metric) => ({
  value: metric,
  label: RISK_LIMIT_METRICS[metric].label,
}));

const SEVERITY_OPTIONS: { value: RiskLimitSeverity; label: string }[] = [
  { value: "warn", label: "Warn" },
  { value: "breach", label: "Breach" },
];

const ACTUAL_PRESETS = RISK_LIMIT_PRESETS.filter((p) => limitScopeOf(p.metric) === "actual");
const TESTING_PRESETS = RISK_LIMIT_PRESETS.filter((p) => limitScopeOf(p.metric) === "testing");

interface ScopedLimitCardProps {
  scope: RiskLimitScope;
  title: string;
  subtitle: string;
  limits: RiskLimit[];
  limitMetrics: LimitMetrics;
  breachById: Map<string, LimitBreach>;
  metricOptions: { value: RiskLimitMetric; label: string }[];
  presets: readonly RiskLimitPreset[];
  defaultMetric: RiskLimitMetric;
  canEdit: boolean;
  online: boolean;
  onChanged: () => void;
}

function ScopedLimitCard({
  scope,
  title,
  subtitle,
  limits,
  limitMetrics,
  breachById,
  metricOptions,
  presets,
  defaultMetric,
  canEdit,
  online,
  onChanged,
}: ScopedLimitCardProps) {
  const isHist = scope === "testing";
  const [name, setName] = useState("");
  const [metric, setMetric] = useState<RiskLimitMetric>(defaultMetric);
  const [threshold, setThreshold] = useState(String(RISK_LIMIT_METRICS[defaultMetric].defaultThreshold));
  const [severity, setSeverity] = useState<RiskLimitSeverity>(isHist ? "warn" : "breach");
  const [note, setNote] = useState("");
  const [editing, setEditing] = useState<{
    limit: RiskLimit;
    name: string;
    threshold: string;
    severity: RiskLimitSeverity;
    note: string;
  } | null>(null);
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const createLimit = async () => {
    setMsg(null);
    const meta = RISK_LIMIT_METRICS[metric];
    const parsedThreshold = Number(threshold);
    if (!name.trim()) {
      setMsg({ kind: "error", text: "Enter a limit name." });
      return;
    }
    if (
      !Number.isFinite(parsedThreshold) ||
      (!meta.allowNegative && parsedThreshold < 0) ||
      (!meta.allowNegative && !meta.allowZero && parsedThreshold <= 0)
    ) {
      setMsg({ kind: "error", text: `Enter a valid threshold for ${meta.label}.` });
      return;
    }
    try {
      await api.post("/api/risk/limits", {
        name: name.trim(),
        metric,
        threshold: parsedThreshold,
        severity,
        active: true,
        note: note.trim() || null,
      });
      setName("");
      setNote("");
      setMsg({ kind: "success", text: isHist ? "Saved historical testing limit." : "Saved actual portfolio limit." });
      onChanged();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const applyPreset = async (preset: RiskLimitPreset) => {
    setMsg(null);
    try {
      await api.post("/api/risk/limits", {
        name: preset.name,
        metric: preset.metric,
        threshold: preset.threshold,
        severity: preset.severity,
        active: true,
        note: preset.note,
      });
      setMsg({ kind: "success", text: `Added preset limit: ${preset.name}.` });
      onChanged();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const saveEdit = async () => {
    if (!editing) return;
    setMsg(null);
    const meta = RISK_LIMIT_METRICS[editing.limit.metric];
    const parsedThreshold = Number(editing.threshold);
    if (!editing.name.trim()) {
      setMsg({ kind: "error", text: "Enter a limit name." });
      return;
    }
    if (
      !Number.isFinite(parsedThreshold) ||
      (!meta.allowNegative && parsedThreshold < 0) ||
      (!meta.allowNegative && !meta.allowZero && parsedThreshold <= 0)
    ) {
      setMsg({ kind: "error", text: `Enter a valid threshold for ${meta.label}.` });
      return;
    }
    try {
      await api.patch(`/api/risk/limits/${encodeURIComponent(editing.limit.limitId)}`, {
        version: editing.limit.version,
        name: editing.name.trim(),
        threshold: parsedThreshold,
        severity: editing.severity,
        note: editing.note.trim() || null,
      });
      setEditing(null);
      setMsg({ kind: "success", text: "Updated limit." });
      onChanged();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const toggleLimit = async (l: RiskLimit) => {
    setMsg(null);
    try {
      await api.patch(`/api/risk/limits/${encodeURIComponent(l.limitId)}`, {
        version: l.version,
        active: !l.active,
      });
      onChanged();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const deleteLimit = async (l: RiskLimit) => {
    setMsg(null);
    try {
      await api.delete(`/api/risk/limits/${encodeURIComponent(l.limitId)}`);
      if (editing?.limit.limitId === l.limitId) setEditing(null);
      onChanged();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const columns: Column<RiskLimit>[] = [
    { key: "name", header: "Limit", render: (l) => <strong>{l.name}</strong>, sortValue: (l) => l.name },
    {
      key: "cat",
      header: "Type",
      render: (l) => (
        <span className="rs-tag">
          {RISK_LIMIT_METRICS[l.metric].category === "Actual Performance"
            ? "Perf"
            : RISK_LIMIT_METRICS[l.metric].category === "Portfolio Structure"
              ? "Structure"
              : "Hist"}
        </span>
      ),
      sortValue: (l) => RISK_LIMIT_METRICS[l.metric].category,
    },
    {
      key: "metric",
      header: "Metric",
      render: (l) => RISK_LIMIT_METRICS[l.metric].label,
      sortValue: (l) => l.metric,
    },
    {
      key: "rule",
      header: "Rule",
      numeric: true,
      render: (l) => {
        const m = RISK_LIMIT_METRICS[l.metric];
        return `${m.direction === "min" ? ">=" : "<="} ${l.threshold.toFixed(2)}${m.unit}`;
      },
      sortValue: (l) => l.threshold,
    },
    {
      key: "current",
      header: "Current",
      numeric: true,
      render: (l) => {
        const val = limitMetrics[l.metric];
        const m = RISK_LIMIT_METRICS[l.metric];
        if (val === null || val === undefined) return <span className="rs-muted">—</span>;
        return `${val.toFixed(2)}${m.unit}`;
      },
      sortValue: (l) => limitMetrics[l.metric] ?? null,
    },
    {
      key: "status",
      header: "Status",
      render: (l) => {
        if (!l.active) return <span className="rs-tag">Paused</span>;
        const val = limitMetrics[l.metric];
        if (val === null || val === undefined) return <span className="rs-tag">N/A</span>;
        const b = breachById.get(l.limitId);
        if (!b) return <span className="rs-tag rs-tag--up">OK</span>;
        return (
          <span className={b.severity === "breach" ? "rs-tag rs-tag--down" : "rs-tag rs-tag--accent"}>
            {b.severity === "breach" ? "BREACH" : "WARN"}
          </span>
        );
      },
      sortValue: (l) => (!l.active ? "paused" : breachById.has(l.limitId) ? "breach" : "ok"),
    },
    {
      key: "note",
      header: "Note",
      render: (l) => (l.note ? <span className="rs-muted">{l.note}</span> : <span className="rs-muted">—</span>),
      sortValue: (l) => l.note ?? "",
    },
    ...(canEdit
      ? [
          {
            key: "actions",
            header: "Actions",
            render: (l: RiskLimit) => (
              <div className="rs-actions">
                <Button
                  disabled={!online}
                  onClick={() =>
                    setEditing({
                      limit: l,
                      name: l.name,
                      threshold: String(l.threshold),
                      severity: l.severity,
                      note: l.note ?? "",
                    })
                  }
                >
                  Edit
                </Button>
                <Button disabled={!online} onClick={() => void toggleLimit(l)}>
                  {l.active ? "Pause" : "Enable"}
                </Button>
                <Button disabled={!online} onClick={() => void deleteLimit(l)}>
                  Delete
                </Button>
              </div>
            ),
          },
        ]
      : []),
  ];

  return (
    <div className="rs-card">
      <h3 className="rs-card__title">
        {title} ({limits.length})
      </h3>
      <p className="rs-note">{subtitle}</p>
      {limits.length > 0 ? (
        <DataTable
          label={title}
          columns={columns}
          rows={limits}
          rowKey={(l) => l.limitId}
          exportCsv={isHist ? "limits-historical" : "limits-actual"}
        />
      ) : (
        <p className="rs-note">No limits configured in this section yet.</p>
      )}

      {canEdit && editing && (
        <div className="rs-controls">
          <span className="rs-group__label">Editing</span>
          <TextField
            label="Edit name"
            value={editing.name}
            onChange={(v) => setEditing({ ...editing, name: v })}
            maxLength={100}
          />
          <NumberField
            label="Edit threshold"
            value={editing.threshold}
            onChange={(v) => setEditing({ ...editing, threshold: v })}
            allowNegative
          />
          <Select
            label="Edit severity"
            value={editing.severity}
            onChange={(v) => setEditing({ ...editing, severity: v as RiskLimitSeverity })}
            options={SEVERITY_OPTIONS}
          />
          <TextField
            label="Edit note"
            value={editing.note}
            onChange={(v) => setEditing({ ...editing, note: v })}
            maxLength={500}
          />
          <Button primary disabled={!online} onClick={() => void saveEdit()}>
            Save Changes
          </Button>
          <Button onClick={() => setEditing(null)}>Cancel</Button>
        </div>
      )}

      {canEdit && (
        <>
          <div className="rs-actions">
            <span className="rs-group__label">{isHist ? "Historical Presets" : "Actual Presets"}</span>
            {presets.map((p) => (
              <Button key={p.name} disabled={!online} onClick={() => void applyPreset(p)}>
                + {p.name}
              </Button>
            ))}
          </div>
          <div className="rs-controls">
            <TextField
              label={isHist ? "Historical limit name" : "Actual limit name"}
              value={name}
              onChange={setName}
              placeholder={isHist ? "e.g. 1D VaR Test <= 3%" : "e.g. Actual DD <= 10%"}
              maxLength={100}
            />
            <Select
              label={isHist ? "Historical metric" : "Actual metric"}
              value={metric}
              onChange={(v) => {
                const m = v as RiskLimitMetric;
                setMetric(m);
                setThreshold(String(RISK_LIMIT_METRICS[m].defaultThreshold));
              }}
              options={metricOptions}
            />
            <NumberField
              label="Threshold"
              value={threshold}
              onChange={setThreshold}
              placeholder={String(RISK_LIMIT_METRICS[defaultMetric].defaultThreshold)}
              allowNegative
            />
            <Select
              label="Severity"
              value={severity}
              onChange={(v) => setSeverity(v as RiskLimitSeverity)}
              options={SEVERITY_OPTIONS}
            />
            <TextField
              label="Policy note"
              value={note}
              onChange={setNote}
              placeholder="Optional policy note"
              maxLength={500}
            />
            <Button primary={!isHist} disabled={!online} onClick={() => void createLimit()}>
              {isHist ? "Add Historical Limit" : "Add Actual Limit"}
            </Button>
          </div>
        </>
      )}

      {msg && <FormMessage kind={msg.kind}>{msg.text}</FormMessage>}
    </div>
  );
}

export default function LimitsWorkspace({ scope }: { scope: LimitsViewScope }) {
  const setSubpage = useSetSubpage();
  const openCommand = useOpenCommand();
  const canEdit = useHasRole("research");
  const online = useConnectivityStore((s) => s.online);
  const data = useRiskData(252);

  const summary = useMemo(
    () => computePortfolioRisk(data.positions, data.returnSeries, 95, data.navGbp),
    [data.positions, data.returnSeries, data.navGbp],
  );

  const liqRows = useMemo(
    () => computeLiquidity(data.positions, data.adv20BySymbol, data.navGbp),
    [data.positions, data.adv20BySymbol, data.navGbp],
  );

  const maxDaysToLiq = useMemo(() => {
    const vals = liqRows
      .map((r) => r.daysAt10PctAdv)
      .filter((v): v is number => v !== null && Number.isFinite(v));
    return vals.length > 0 ? Math.max(...vals) : null;
  }, [liqRows]);

  const limitMetrics: LimitMetrics = useMemo(
    () => ({
      max_weight_pct: data.positions.length > 0 ? summary.maxWeightPct : null,
      var_95_pct: summary.observations >= 2 ? summary.historical1d95.varPct : null,
      max_drawdown_pct: summary.observations >= 2 ? summary.maxDrawdownPct : null,
      gross_exposure_pct: data.positions.length > 0 ? summary.grossExposurePct : null,
      days_to_liquidate: maxDaysToLiq,
      actual_drawdown_pct: data.actualRisk.currentDrawdownPct,
      actual_max_drawdown_pct: data.actualRisk.maxDrawdownPct,
      actual_vol_pct: data.actualRisk.annualVolPct,
      min_sharpe: data.actualRisk.sharpe,
      min_alpha_pct: data.actualRisk.alphaAnnPct,
      net_exposure_abs_pct: data.positions.length > 0 ? data.structure.netExposureAbsPct : null,
      short_exposure_pct: data.positions.length > 0 ? data.structure.shortExposurePct : null,
      top5_concentration_pct: data.positions.length > 0 ? data.structure.top5ConcentrationPct : null,
      min_cash_pct: data.positions.length > 0 ? data.structure.cashPct : null,
      market_beta_abs: data.factorSnapshot ? Math.abs(data.factorSnapshot.marketBeta) : null,
    }),
    [data.positions.length, data.actualRisk, data.structure, data.factorSnapshot, summary, maxDaysToLiq],
  );

  const breaches = useMemo(
    () => evaluateLimits(data.limits, limitMetrics),
    [data.limits, limitMetrics],
  );
  const breachById = useMemo(() => new Map(breaches.map((b) => [b.limitId, b])), [breaches]);

  const { actual: actualLimits, testing: histLimits } = useMemo(
    () => partitionRiskLimits(data.limits),
    [data.limits],
  );

  const activeCount = data.limits.filter((l) => l.active).length;
  const pausedCount = data.limits.length - activeCount;
  const actualAlerts = breaches.filter((b) => limitScopeOf(b.metric) === "actual").length;
  const histAlerts = breaches.filter((b) => limitScopeOf(b.metric) === "testing").length;

  useWindowStatus({
    source: `LIMITS (${scope.toUpperCase()})`,
    rows: scope === "actual" ? actualLimits.length : scope === "hist" ? histLimits.length : data.limits.length,
    updatedAt: null,
    stale: Boolean(data.error),
  });

  if (data.loading && data.limits.length === 0) return <LoadingRows rows={6} />;
  if (data.error) return <ErrorState message="Could not load portfolio data for limits." details={data.error} onRetry={data.reloadPositions} />;

  const title =
    scope === "actual"
      ? "Actual Portfolio Limits"
      : scope === "hist"
        ? "Historical & Model Testing Limits"
        : "Risk & Mandate Limits";

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">{title}</h2>
          <div className="rs-head__sub">
            {activeCount} active rules · Actual NAV history ({data.actualRisk.observations}d vs {data.benchmarkSymbol}) · Historical lookback ({summary.observations}d)
          </div>
        </div>
        <div className="rs-actions">
          <Button className={scope === "all" ? "rs-on" : undefined} onClick={() => setSubpage("")}>
            All Limits
          </Button>
          <Button className={scope === "actual" ? "rs-on" : undefined} onClick={() => setSubpage("ACTUAL")}>
            Actual
          </Button>
          <Button className={scope === "hist" ? "rs-on" : undefined} onClick={() => setSubpage("HIST")}>
            Hist
          </Button>
          <Button onClick={() => openCommand("RISK", { mode: "tab" })}>RISK</Button>
          <Button onClick={() => openCommand("IC", { subpage: "LIMIT", mode: "tab" })}>IC</Button>
          <Button onClick={data.reloadLimits}>Refresh</Button>
        </div>
      </div>

      <div className="rs-strip">
        <div className="rs-cell">
          <span className="rs-cell__label">Active Limits</span>
          <span className="rs-cell__value">{activeCount}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Actual Rules</span>
          <span className="rs-cell__value">{actualLimits.filter((l) => l.active).length}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Actual Alerts</span>
          <span className={`rs-cell__value${actualAlerts > 0 ? " rs-down" : " rs-up"}`}>{actualAlerts}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Historical Rules</span>
          <span className="rs-cell__value">{histLimits.filter((l) => l.active).length}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Historical Alerts</span>
          <span className={`rs-cell__value${histAlerts > 0 ? " rs-accent" : " rs-up"}`}>{histAlerts}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Paused Rules</span>
          <span className="rs-cell__value">{pausedCount}</span>
        </div>
      </div>

      {!canEdit && (
        <p className="rs-note">Research role or above is required to add, edit, or delete limits.</p>
      )}
      {canEdit && !online && (
        <p className="rs-note">Offline mode is read-only. Reconnect to edit limits.</p>
      )}

      {(scope === "all" || scope === "actual") && (
        <ScopedLimitCard
          scope="actual"
          title="Actual Portfolio Limits"
          subtitle="Live mandate rules measured on realised NAV performance, exposures, concentration, cash buffer, and market beta."
          limits={actualLimits}
          limitMetrics={limitMetrics}
          breachById={breachById}
          metricOptions={ACTUAL_METRIC_OPTIONS}
          presets={ACTUAL_PRESETS}
          defaultMetric="actual_drawdown_pct"
          canEdit={canEdit}
          online={online}
          onChanged={data.reloadLimits}
        />
      )}

      {(scope === "all" || scope === "hist") && (
        <ScopedLimitCard
          scope="testing"
          title="Historical & Model Testing Limits"
          subtitle="Backward-looking historical simulation tests (1D VaR 95%, backcast max drawdown) and ADV liquidation checks."
          limits={histLimits}
          limitMetrics={limitMetrics}
          breachById={breachById}
          metricOptions={TESTING_METRIC_OPTIONS}
          presets={TESTING_PRESETS}
          defaultMetric="var_95_pct"
          canEdit={canEdit}
          online={online}
          onChanged={data.reloadLimits}
        />
      )}
    </div>
  );
}
