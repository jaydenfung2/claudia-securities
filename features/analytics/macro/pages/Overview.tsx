import { useEffect, useState } from "react";
import { api, errorText, useApi } from "@shared/api";
import { formatDay } from "@shared/format";
import {
  Button,
  DataTable,
  EmptyState,
  FormMessage,
  LoadingRows,
  Select,
  TextField,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import { MACRO_REGIMES, type MacroNote, type MacroRegime } from "../types";
import {
  fetchFredIndicators,
  fetchTreasuryCurve,
  fetchUsDebt,
  type DebtSnapshot,
  type FredIndicator,
  type YieldCurveDay,
} from "../macroData";

const fmtRate = (n: number | undefined) => (n !== undefined ? `${n.toFixed(2)}%` : "n/a");

export default function Overview() {
  const setSubpage = useSetSubpage();
  const [curve, setCurve] = useState<YieldCurveDay[]>([]);
  const [debt, setDebt] = useState<DebtSnapshot | null>(null);
  const [fred, setFred] = useState<{ configured: boolean; items: FredIndicator[] }>({ configured: false, items: [] });
  const [loading, setLoading] = useState(true);

  const notesRes = useApi<{ notes: MacroNote[] }>("/api/macro/notes");
  const [regime, setRegime] = useState<MacroRegime>("rates");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void Promise.allSettled([fetchTreasuryCurve(), fetchUsDebt(), fetchFredIndicators()]).then(([c, d, f]) => {
      if (cancelled) return;
      if (c.status === "fulfilled") setCurve(c.value);
      if (d.status === "fulfilled") setDebt(d.value);
      if (f.status === "fulfilled") setFred(f.value);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const latest = curve[0];
  const r2 = latest?.rates["2Y"];
  const r10 = latest?.rates["10Y"];
  const r3m = latest?.rates["3M"];
  const r30 = latest?.rates["30Y"];
  const s2s10 = r2 !== undefined && r10 !== undefined ? Math.round((r10 - r2) * 100) : null;
  const s3m10 = r3m !== undefined && r10 !== undefined ? Math.round((r10 - r3m) * 100) : null;

  useWindowStatus({
    source: latest ? `US Treasury (${formatDay(latest.date)}) + Fiscal Data` : "US Treasury + Macro",
    rows: notesRes.data?.notes.length ?? null,
    updatedAt: latest ? `${latest.date}T00:00:00Z` : null,
    stale: false,
  });

  const saveNote = async () => {
    setMsg(null);
    if (!title.trim() || !body.trim()) {
      setMsg({ kind: "error", text: "Enter both a title and note text." });
      return;
    }
    try {
      await api.post("/api/macro/notes", { regime, title: title.trim(), body: body.trim() });
      setTitle("");
      setBody("");
      setMsg({ kind: "success", text: "Macro note posted for the team." });
      notesRes.reload();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const noteCols: Column<MacroNote>[] = [
    { key: "reg", header: "Regime", render: (n) => <span className="rs-tag rs-tag--accent">{n.regime.toUpperCase()}</span> },
    {
      key: "t",
      header: "Note",
      render: (n) => (
        <div>
          <strong>{n.title}</strong>
          <div className="rs-note">{n.body}</div>
        </div>
      ),
    },
    { key: "by", header: "Posted", render: (n) => `${n.createdBy} · ${formatDay(n.createdAt.slice(0, 10))}` },
    {
      key: "del",
      header: "",
      render: (n) => (
        <Button
          onClick={async () => {
            await api.delete(`/api/macro/notes/${encodeURIComponent(n.noteId)}`);
            notesRes.reload();
          }}
        >
          Delete
        </Button>
      ),
    },
  ];

  const notes = notesRes.data?.notes ?? [];

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">Macro &amp; Rates Dashboard</h2>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("YIELDS")}>Yield Curve</Button>
          <Button onClick={() => setSubpage("FX")}>FX Rates</Button>
        </div>
      </div>

      {loading && curve.length === 0 ? (
        <LoadingRows rows={4} />
      ) : (
        <div className="rs-strip">
          <div className="rs-cell">
            <span className="rs-cell__label">UST 2Y</span>
            <span className="rs-cell__value">{fmtRate(r2)}</span>
          </div>
          <div className="rs-cell">
            <span className="rs-cell__label">UST 10Y</span>
            <span className="rs-cell__value">{fmtRate(r10)}</span>
          </div>
          <div className="rs-cell">
            <span className="rs-cell__label">UST 30Y</span>
            <span className="rs-cell__value">{fmtRate(r30)}</span>
          </div>
          <div className="rs-cell">
            <span className="rs-cell__label">2s10s Spread</span>
            <span className={`rs-cell__value ${s2s10 !== null && s2s10 < 0 ? "rs-down" : "rs-up"}`}>
              {s2s10 !== null ? `${s2s10 >= 0 ? "+" : ""}${s2s10} bps` : "n/a"}
            </span>
          </div>
          <div className="rs-cell">
            <span className="rs-cell__label">3m10y Spread</span>
            <span className={`rs-cell__value ${s3m10 !== null && s3m10 < 0 ? "rs-down" : "rs-up"}`}>
              {s3m10 !== null ? `${s3m10 >= 0 ? "+" : ""}${s3m10} bps` : "n/a"}
            </span>
          </div>
          <div className="rs-cell">
            <span className="rs-cell__label">US Public Debt</span>
            <span className="rs-cell__value">{debt ? `$${debt.totalDebtTrillions.toFixed(2)}T` : "n/a"}</span>
          </div>
        </div>
      )}

      {fred.configured && fred.items.some((i) => i.value !== null) ? (
        <div className="rs-strip">
          {fred.items.map((item) => (
            <div key={item.id} className="rs-cell">
              <span className="rs-cell__label">{item.label}</span>
              <span className="rs-cell__value">
                {item.value !== null ? `${item.value.toFixed(2)}${item.unit}` : "n/a"}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <p className="rs-note">
          Add a free FRED API key in Settings (or <code>FRED_API_KEY</code> in <code>.dev.vars</code>) to display CPI YoY, Unemployment, Fed Funds, High Yield OAS, and 10Y Breakevens here.
        </p>
      )}

      <div className="rs-card">
        <h3 className="rs-card__title">Post shared macro regime note</h3>
        <div className="ui-form">
          <Select
            label="Regime tag"
            value={regime}
            onChange={(v) => setRegime(v as MacroRegime)}
            options={MACRO_REGIMES.map((r) => ({ value: r, label: r.replace("_", " ").toUpperCase() }))}
          />
          <TextField label="Headline" value={title} onChange={setTitle} placeholder="e.g. Steepener working as front-end prices cuts" maxLength={200} />
          <TextField label="Thesis / implication" value={body} onChange={setBody} placeholder="Impact on duration, tech multiples, USD exposure..." maxLength={2000} />
          <div className="rs-actions">
            <Button primary onClick={() => void saveNote()}>Post note</Button>
          </div>
          {msg && <FormMessage kind={msg.kind}>{msg.text}</FormMessage>}
        </div>
      </div>

      {notes.length === 0 ? (
        <EmptyState>No shared macro notes yet.</EmptyState>
      ) : (
        <DataTable label="Shared macro regime notes" columns={noteCols} rows={notes} rowKey={(n) => n.noteId} />
      )}
    </div>
  );
}
