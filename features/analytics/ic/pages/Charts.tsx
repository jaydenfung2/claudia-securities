import { fmtPct } from "../../risk/useRiskData";
import type { Bar } from "../report";

export function Chart({ title, bars }: { title: string; bars: Bar[] }) {
  const max = Math.max(1, ...bars.map(row => Math.abs(row.value)));
  return <section className="ic-chart">
    <h3 className="rs-card__title">{title}</h3>
    {bars.map(({ name, value }, index) => <div className="ic-bar" key={index}>
      <span title={name}>{name}</span>
      <div><i className={value < 0 ? "short" : ""} style={{ width: Math.abs(value) * 100 / max + "%" }} /></div>
      <b>{fmtPct(value, 1)}</b>
    </div>)}
  </section>;
}
