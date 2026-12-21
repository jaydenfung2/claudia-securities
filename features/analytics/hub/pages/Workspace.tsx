import { useState, type ReactNode } from "react";
import { useApi } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatDate, formatDay } from "@shared/format";
import { openExternalUrl } from "@shared/platform";
import { Button, EmptyState, ErrorState, LoadingRows, useOpenCommand, useWindowStatus } from "@shared/ui";
import type { ThesisMemo, ThesisCatalyst } from "../../thesis/types";
import type { MeetingItem } from "../../meet/types";
import { isDriveLink, type LibraryLink } from "../../lib/types";
import "./workspace.css";

function Panel({ title, source, children }: {
  title: string;
  source: { loading: boolean; error: Error | null; reload: () => void };
  children: ReactNode;
}) {
  return <section>
    <h3>{title}</h3>
    {source.error ? <ErrorState message={source.error.message} onRetry={source.reload} /> :
      source.loading ? <LoadingRows rows={2} /> : children}
  </section>;
}

export default function Workspace({ ticker }: FeaturePageProps) {
  return ticker ? <Company key={ticker} symbol={ticker.toUpperCase()} /> : <EmptyState>Choose a company with HUB NVDA.</EmptyState>;
}

function Company({ symbol }: { symbol: string }) {
  const open = useOpenCommand();
  const [failed, setFailed] = useState(false);
  const query = "?symbol=" + encodeURIComponent(symbol);
  const thesis = useApi<{ memos: ThesisMemo[] }>("/api/thesis/memos" + query);
  const events = useApi<{ catalysts: ThesisCatalyst[] }>("/api/thesis/catalysts" + query + "&status=upcoming");
  const library = useApi<{ links: LibraryLink[] }>("/api/lib");
  const agenda = useApi<{ items: MeetingItem[] }>("/api/meet");
  const sources = [thesis, events, library, agenda];
  const memo = thesis.data?.memos[0];
  const links = library.data?.links.filter(l => l.symbol === symbol) ?? [];
  const meetings = agenda.data?.items.filter(m => m.symbol === symbol) ?? [];
  const catalysts = events.data?.catalysts ?? [];
  useWindowStatus({ source: "Company research", stale: sources.some(s => !!s.error) });

  return <div className="page">
    <div className="rs-head">
      <h2 className="rs-head__title">{symbol} / Company workspace</h2>
      <Button onClick={() => sources.forEach(s => s.reload())}>Refresh</Button>
    </div>
    <div className="rs-controls">
      {["SEC", "THESIS", "VALS", "DIFF", "LIB", "MEET", "NOTES"].map(cmd =>
        <Button key={cmd} onClick={() => open(cmd, { ticker: symbol, mode: "tab" })}>{cmd}</Button>)}
    </div>
    <div className="company-hub">
      <Panel title="Latest thesis" source={thesis}>
        {memo ? <>
          <div className="rs-strip">
            <strong>{memo.stance.toUpperCase()}</strong>
            <span>Conviction {memo.conviction}/5</span>
            <span>Target {memo.targetPrice == null ? "unset" : [memo.targetPrice, memo.snapshot?.currency].join(" ")}</span>
            <span>{formatDate(memo.createdAt)} / {memo.createdBy}</span>
          </div>
          {memo.variantPerception && <p>{memo.variantPerception}</p>}
          {memo.baseCase && <p><b>Base case </b>{memo.baseCase}</p>}
          {memo.keyRisks && <p><b>Risks </b>{memo.keyRisks}</p>}
        </> : <EmptyState>No thesis saved for {symbol}.</EmptyState>}
      </Panel>
      <Panel title="OneDrive research" source={library}>
        {failed && <ErrorState message="Could not open the link. Check it in LIB." />}
        {links.length ? links.map(l => <div className="company-row" key={l.id}>
          <span className="rs-tag">{l.kind}</span>
          <button className="rs-link" onClick={async () => {
            setFailed(false);
            if (!isDriveLink(l.url)) return setFailed(true);
            try { await openExternalUrl(l.url); } catch { setFailed(true); }
          }}>{l.title}</button>
          <span className="rs-muted">{l.createdBy} / {formatDate(l.createdAt)}</span>
        </div>) : <EmptyState>Add a OneDrive link in LIB {symbol}.</EmptyState>}
      </Panel>
      <Panel title="Upcoming catalysts" source={events}>
        {catalysts.length ? catalysts.map(c => <div key={c.catalystId} className="company-row">
          <span>{formatDay(c.expectedDate)}</span><span className="rs-tag">{c.impact}</span>{c.title}
        </div>) : <EmptyState>No upcoming catalysts.</EmptyState>}
        <Button onClick={() => open("THESIS", { ticker: symbol, subpage: "CAT", mode: "tab" })}>All catalysts</Button>
      </Panel>
      <Panel title="PM discussions" source={agenda}>
        {meetings.length ? meetings.map(m => <div key={m.id}>
          <div className="company-row">
            <button className="rs-link" onClick={() => open("MEET", { ticker: symbol, options: { date: m.date }, mode: "tab" })}>{formatDay(m.date)}</button>
            <span className="rs-tag">{m.icResult ? "IC " + m.icResult : m.status}</span>{m.title}
          </div>
          {m.icResult && <p>IC / {m.icBy} / {m.icNote}</p>}
          {m.decision && <p>{m.decidedBy} / {m.decision}</p>}
        </div>) : <EmptyState>No agenda items for {symbol}.</EmptyState>}
      </Panel>
    </div>
  </div>;
}
