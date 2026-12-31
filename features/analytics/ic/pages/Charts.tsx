import { fmtPct } from "../../risk/useRiskData";
import type { Bar } from "../report";

export function Chart({
  title,
  bars,
  format = (v: number) => fmtPct(v, 1),
}: {
  title: string;
  bars: Bar[];
  format?: (value: number) => string;
}) {
  const max = Math.max(0.01, ...bars.map((row) => Math.abs(row.value)));
  return (
    <section className="ic-chart">
      <h3 className="ic-chart__title">{title}</h3>
      {bars.map(({ name, value }, index) => (
        <div className="ic-bar" key={index}>
          <span title={name}>{name}</span>
          <div>
            <i className={value < 0 ? "short" : ""} style={{ width: `${(Math.abs(value) * 100) / max}%` }} />
          </div>
          <b>{format(value)}</b>
        </div>
      ))}
    </section>
  );
}
