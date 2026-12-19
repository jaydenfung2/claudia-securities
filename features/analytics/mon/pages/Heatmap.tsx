import { useMemo, useState } from "react";
import { useApi } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import {
  Button,
  EmptyState,
  LoadingRows,
  useSetActiveTicker,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
} from "@shared/ui";
import { fmtPct, fmtPrice, fmtRelVol, layoutTreemap, PRESET_LISTS } from "../monMath";
import type { MonList, MonRow, TreemapItem, TreemapRect } from "../types";
import { resolveActiveList, useMonData } from "../useMonData";
import "../mon.css";

const VIEW_W = 920;
const VIEW_H = 440;

function tileClass(changePct: number | null): string {
  if (changePct === null || !Number.isFinite(changePct) || Math.abs(changePct) < 0.05) {
    return "mon-tile mon-tile--flat";
  }
  if (changePct >= 2) return "mon-tile mon-tile--up-strong";
  if (changePct > 0) return "mon-tile mon-tile--up";
  if (changePct <= -2) return "mon-tile mon-tile--down-strong";
  return "mon-tile mon-tile--down";
}

export default function Heatmap({ ticker, options }: FeaturePageProps) {
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const setActiveTicker = useSetActiveTicker();

  const listsRes = useApi<{ lists: MonList[] }>("/api/mon/lists");
  const savedLists = listsRes.data?.lists ?? [];
  const active = useMemo(
    () => resolveActiveList(savedLists, options["list"], ticker),
    [savedLists, options, ticker],
  );

  const sizeMode: "mv" | "eq" = options["size"]?.toLowerCase() === "eq" ? "eq" : "mv";
  const { rows, loading, updatedAt } = useMonData(active.symbols);
  const [hovered, setHovered] = useState<string | null>(null);

  useWindowStatus({
    source: `Heatmap ${active.name} (${sizeMode === "eq" ? "equal weight" : "market value"})`,
    rows: rows.length,
    updatedAt,
    stale: rows.some((r) => r.stale),
  });

  const rowBySymbol = useMemo(() => {
    const map = new Map<string, MonRow>();
    for (const r of rows) map.set(r.symbol, r);
    return map;
  }, [rows]);

  const rects: TreemapRect[] = useMemo(() => {
    const items: TreemapItem[] = rows.map((r) => {
      const weight =
        sizeMode === "eq"
          ? 1
          : r.marketValue !== null && r.marketValue > 0
            ? r.marketValue
            : r.price !== null && r.price > 0
              ? r.price
              : 1;
      return {
        symbol: r.symbol,
        name: r.name,
        value: weight,
        changePct: r.change1dPct,
        price: r.price,
      };
    });
    return layoutTreemap(items, VIEW_W, VIEW_H);
  }, [rows, sizeMode]);

  const activeRow = hovered ? rowBySymbol.get(hovered) ?? null : null;

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">Heatmap — {active.name}</h2>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Lists</Button>
          <Button onClick={() => setSubpage("MOVER")}>Movers</Button>
        </div>
      </div>

      <div className="rs-controls">
        <div className="rs-group" role="group" aria-label="Sizing mode">
          <span className="rs-group__label">Size</span>
          <Button className={sizeMode === "mv" ? "rs-on" : ""} onClick={() => setOptions({ size: "mv" })}>
            Market Value
          </Button>
          <Button className={sizeMode === "eq" ? "rs-on" : ""} onClick={() => setOptions({ size: "eq" })}>
            Equal Weight
          </Button>
        </div>
        <div className="rs-group" role="group" aria-label="Watchlists">
          <span className="rs-group__label">List</span>
          {Object.keys(PRESET_LISTS).map((name) => (
            <Button
              key={name}
              className={!active.saved && active.name === name ? "rs-on" : ""}
              onClick={() => setOptions({ list: name })}
            >
              {name}
            </Button>
          ))}
          {savedLists.map((l) => (
            <Button
              key={l.listId}
              className={active.saved?.listId === l.listId ? "rs-on" : ""}
              onClick={() => setOptions({ list: l.name })}
            >
              {l.name}
            </Button>
          ))}
        </div>
        <div className="mon-legend" aria-label="Colour legend">
          <span className="mon-legend__swatch mon-legend__swatch--down" />
          <span>Down</span>
          <span className="mon-legend__swatch mon-legend__swatch--flat" />
          <span>Flat</span>
          <span className="mon-legend__swatch mon-legend__swatch--up" />
          <span>Up</span>
        </div>
      </div>

      <div className="rs-strip">
        {activeRow ? (
          <>
            <div className="rs-cell">
              <span className="rs-cell__label">Selected</span>
              <span className="rs-cell__value">{activeRow.symbol}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Last</span>
              <span className="rs-cell__value">{fmtPrice(activeRow.price)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">1D</span>
              <span className={`rs-cell__value ${(activeRow.change1dPct ?? 0) > 0 ? "rs-up" : (activeRow.change1dPct ?? 0) < 0 ? "rs-down" : ""}`}>
                {fmtPct(activeRow.change1dPct)}
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">5D</span>
              <span className="rs-cell__value">{fmtPct(activeRow.change5dPct)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Rel Vol</span>
              <span className="rs-cell__value">{fmtRelVol(activeRow.relVolume)}</span>
            </div>
          </>
        ) : (
          <div className="rs-cell">
            <span className="rs-cell__label">Tip</span>
            <span className="rs-note">Hover a tile for quote details or click to set the active ticker.</span>
          </div>
        )}
      </div>

      {loading && rows.length === 0 ? (
        <LoadingRows rows={6} />
      ) : rects.length === 0 ? (
        <EmptyState>No tickers available to plot.</EmptyState>
      ) : (
        <div className="mon-heat-wrap">
          <svg
            className="mon-heat-svg"
            viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
            role="img"
            aria-label={`Treemap heatmap for ${active.name}`}
          >
            {rects.map((r) => {
              const showLabel = r.width >= 48 && r.height >= 28;
              const showSub = r.width >= 58 && r.height >= 44;
              const cx = r.x + r.width / 2;
              const cy = r.y + r.height / 2;
              return (
                <g
                  key={r.symbol}
                  className={tileClass(r.changePct)}
                  role="button"
                  tabIndex={0}
                  aria-label={`${r.symbol} ${fmtPct(r.changePct)}`}
                  onMouseEnter={() => setHovered(r.symbol)}
                  onFocus={() => setHovered(r.symbol)}
                  onClick={() => setActiveTicker(r.symbol)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setActiveTicker(r.symbol);
                    }
                  }}
                >
                  <rect x={r.x} y={r.y} width={r.width} height={r.height} />
                  {showLabel && (
                    <text
                      className="mon-tile__text"
                      x={cx}
                      y={showSub ? cy - 4 : cy + 4}
                      textAnchor="middle"
                    >
                      {r.symbol}
                    </text>
                  )}
                  {showSub && (
                    <text className="mon-tile__sub" x={cx} y={cy + 13} textAnchor="middle">
                      {fmtPct(r.changePct)}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        </div>
      )}
    </div>
  );
}
