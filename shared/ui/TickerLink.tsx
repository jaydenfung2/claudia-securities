import type { MouseEvent, ReactNode } from "react";
import { useOpenCommand, useSetActiveTicker } from "./windowActions";

export interface TickerLinkProps {
  symbol: string;
  children?: ReactNode;
  className?: string;
  title?: string;
}

/**
 * Clickable ticker chip/link:
 * - Click sets the active ticker of the window's link group.
 * - Shift+Click opens `SEC <symbol> DES` in a split window.
 */
export function TickerLink({ symbol, children, className, title }: TickerLinkProps) {
  const setActiveTicker = useSetActiveTicker();
  const openCommand = useOpenCommand();

  const onClick = (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (e.shiftKey) {
      openCommand("SEC", { ticker: symbol, subpage: "DES", mode: "split" });
      return;
    }
    setActiveTicker(symbol);
  };

  return (
    <button
      type="button"
      className={className}
      title={title ?? `Click to set active ticker ${symbol} · Shift+Click to open SEC ${symbol} DES`}
      onClick={onClick}
      style={{
        font: "inherit",
        fontWeight: "bold",
        color: "var(--color-accent)",
        background: "none",
        border: 0,
        padding: 0,
        cursor: "pointer",
        textAlign: "left",
      }}
    >
      {children ?? symbol}
    </button>
  );
}
