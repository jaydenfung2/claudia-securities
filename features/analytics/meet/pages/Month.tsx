import { buildMonthMatrix } from "../../cal/calEngine";
import { formatDay, todayUk } from "@shared/format";
import { Button } from "@shared/ui";
import type { MeetingItem } from "../types";

export function Month({ date, items, select, disabled }: {
  date: string; items: MeetingItem[]; select: (date: string) => void; disabled: boolean;
}) {
  const current = new Date(date + "T12:00:00Z");
  const year = current.getUTCFullYear();
  const month = current.getUTCMonth();
  const shift = (step: number) => select(new Date(Date.UTC(year, month + step, 1)).toISOString().slice(0, 10));
  const today = todayUk();
  const days = new Map<string, MeetingItem[]>();
  for (const item of items) {
    const list = days.get(item.date) ?? [];
    list.push(item);
    days.set(item.date, list);
  }
  return <section className="meet-month" aria-label="Meeting calendar">
    <div className="meet-row">
      <Button aria-label="Previous month" disabled={disabled} onClick={() => shift(-1)}>&lt;</Button>
      <strong>{current.toLocaleString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" })}</strong>
      <Button aria-label="Next month" disabled={disabled} onClick={() => shift(1)}>&gt;</Button>
      <Button disabled={disabled} onClick={() => select(today)}>Today</Button>
    </div>
    <div className="meet-grid">
      {["Mo","Tu","We","Th","Fr","Sa","Su"].map(day => <span key={day}>{day}</span>)}
      {buildMonthMatrix(year, month).flat().map(({ date: day, inMonth }) => {
        const list = days.get(day) ?? [];
        const pending = list.filter(i => i.status === "suggested" || i.status === "deferred" ||
          (i.status === "escalated" && !i.icResult)).length;
        return <button type="button" key={day} disabled={disabled} aria-pressed={date === day}
          aria-current={day === today ? "date" : undefined}
          aria-label={formatDay(day) + ", " + list.length + " items, " + pending + " open"}
          className={inMonth ? "" : "muted"} onClick={() => select(day)}
          title={list.map(i => i.title + " / " + (i.icResult ?? i.status)).join("\n")}>
          {Number(day.slice(-2))}
          {list.length > 0 && <b className={pending ? "open" : ""}>{list.length}</b>}
        </button>;
      })}
    </div>
    <div className="meet-meta">Counts show topics. Filled counts include open items.</div>
  </section>;
}
