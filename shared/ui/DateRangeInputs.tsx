import { Button } from "./forms";

export interface DateRangeInputsProps {
  from: string;
  to: string;
  active?: boolean;
  max?: string;
  label?: string;
  ariaLabelPrefix?: string;
  onChange: (from: string, to: string) => void;
  onClear?: () => void;
}

/** Compact inline start/end calendar date pickers for window/range controls. */
export function DateRangeInputs({
  from,
  to,
  active = false,
  max,
  label = "Dates",
  ariaLabelPrefix = "Date range",
  onChange,
  onClear,
}: DateRangeInputsProps) {
  const inputCls = `rs-date-input${active ? " rs-date-input--on" : ""}`;
  return (
    <div className="rs-dates" role="group" aria-label={ariaLabelPrefix}>
      <span className="rs-group__label">{label}</span>
      <input
        type="date"
        className={inputCls}
        aria-label={`${ariaLabelPrefix} start date`}
        value={from}
        max={max}
        onChange={(e) => onChange(e.target.value, to)}
      />
      <span className="rs-muted" aria-hidden="true">–</span>
      <input
        type="date"
        className={inputCls}
        aria-label={`${ariaLabelPrefix} end date`}
        value={to}
        max={max}
        onChange={(e) => onChange(from, e.target.value)}
      />
      {active && onClear && (
        <Button onClick={onClear} title="Clear custom dates">
          Clear
        </Button>
      )}
    </div>
  );
}
