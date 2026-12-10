import type { ReactNode } from "react";
import "./ui.css";

/** One line saying why it is empty and what to type next. */
export function EmptyState({ children }: { children: ReactNode }) {
  return <div className="ui-state muted">{children}</div>;
}
