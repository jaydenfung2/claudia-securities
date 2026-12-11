import {
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { searchSecurities, type SecurityHit } from "@shell/commandBar/tickerLookup";
import { api, errorText, type DirectoryHit, type PromoteBody, type PromotedSecurity } from "@shared/api";
import { todayUk } from "@shared/format";
import "./ui.css";
import "./forms.css";

/** Label on the left, control on the right, optional hint under the control. */
export function FormRow({
  label,
  htmlFor,
  hint,
  children,
}: {
  label: string;
  htmlFor?: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="ui-form-row">
      <label className="ui-form-row__label" htmlFor={htmlFor}>
        {label}
      </label>
      <div>{children}</div>
      {hint ? <div className="ui-form-row__hint">{hint}</div> : null}
    </div>
  );
}

interface FieldBase {
  label: string;
  hint?: ReactNode;
  disabled?: boolean;
  autoFocus?: boolean;
  /** Extra accessible id, mostly for tests. */
  id?: string;
}

export function TextField({
  label,
  hint,
  value,
  onChange,
  placeholder,
  maxLength,
  disabled,
  autoFocus,
  id,
}: FieldBase & { value: string; onChange: (v: string) => void; placeholder?: string; maxLength?: number }) {
  const auto = useId();
  const fid = id ?? auto;
  return (
    <FormRow label={label} htmlFor={fid} hint={hint}>
      <input
        id={fid}
        className="ui-input"
        type="text"
        value={value}
        maxLength={maxLength}
        placeholder={placeholder}
        disabled={disabled}
        autoFocus={autoFocus}
        autoComplete="off"
        onChange={(e) => onChange(e.target.value)}
      />
    </FormRow>
  );
}

/** Keeps digits and at most one dot (and a leading minus when allowed). The value stays a decimal string. */
export function sanitiseDecimal(raw: string, allowNegative = false): string {
  let out = "";
  let dot = false;
  for (const [i, ch] of Array.from(raw.trim()).entries()) {
    if (ch >= "0" && ch <= "9") out += ch;
    else if (ch === "." && !dot) {
      dot = true;
      out += ch;
    } else if (ch === "-" && allowNegative && i === 0) out += ch;
  }
  return out;
}

export function NumberField({
  label,
  hint,
  value,
  onChange,
  allowNegative,
  placeholder,
  disabled,
  autoFocus,
  id,
}: FieldBase & {
  /** Decimal string such as "412.35". Never converted to a float. */
  value: string;
  onChange: (v: string) => void;
  allowNegative?: boolean;
  placeholder?: string;
}) {
  const auto = useId();
  const fid = id ?? auto;
  return (
    <FormRow label={label} htmlFor={fid} hint={hint}>
      <input
        id={fid}
        className="ui-input ui-input--num"
        type="text"
        inputMode="decimal"
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        autoFocus={autoFocus}
        autoComplete="off"
        onChange={(e) => onChange(sanitiseDecimal(e.target.value, allowNegative))}
      />
    </FormRow>
  );
}

export interface SelectOption {
  value: string;
  label: string;
}

export function Select({
  label,
  hint,
  value,
  onChange,
  options,
  disabled,
  autoFocus,
  id,
}: FieldBase & { value: string; onChange: (v: string) => void; options: SelectOption[] }) {
  const auto = useId();
  const fid = id ?? auto;
  return (
    <FormRow label={label} htmlFor={fid} hint={hint}>
      <select
        id={fid}
        className="ui-input"
        value={value}
        disabled={disabled}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </FormRow>
  );
}

/** A calendar date as YYYY-MM-DD. Unless `optional`, clearing it falls back to today's UK date. */
export function DateField({
  label,
  hint,
  value,
  onChange,
  optional,
  max,
  disabled,
  id,
}: FieldBase & { value: string; onChange: (v: string) => void; optional?: boolean; max?: string }) {
  const auto = useId();
  const fid = id ?? auto;
  return (
    <FormRow label={label} htmlFor={fid} hint={hint}>
      <input
        id={fid}
        className="ui-input"
        type="date"
        value={value}
        max={max}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        onBlur={() => {
          if (!optional && value === "") onChange(todayUk());
        }}
      />
    </FormRow>
  );
}

export function Button({
  primary,
  type = "button",
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { primary?: boolean }) {
  const cls = ["ui-button", primary ? "ui-button--primary" : "", className ?? ""].filter(Boolean).join(" ");
  return <button type={type} className={cls} {...rest} />;
}

/** One line under a form. Errors are announced. */
export function FormMessage({
  kind = "info",
  children,
}: {
  kind?: "info" | "success" | "error";
  children?: ReactNode;
}) {
  return (
    <p className={`ui-message ui-message--${kind}`} role={kind === "error" ? "alert" : "status"}>
      {children}
    </p>
  );
}

/** One row in the picker: a securities row, or a directory ticker not yet in the book. */
type PickerRow = { kind: "security"; hit: SecurityHit } | { kind: "directory"; hit: DirectoryHit };

const rowKey = (r: PickerRow): string => (r.kind === "security" ? `s:${r.hit.securityId}` : `d:${r.hit.directoryId}`);

export const pickerLabel = (s: SecurityHit): string => `${s.symbol} ${s.exchange} ${s.name}`;

/**
 * Search-as-you-type security field. Debounced calls to /api/securities/search. Up and Down move
 * through results, Enter picks the highlighted one (and does not submit the form), Esc closes.
 * With nothing open, Enter goes on to submit the form.
 *
 * Searches /api/securities/search and /api/directory/search in parallel. Securities come first,
 * then directory tickers that are not in the book yet (tagged "new"). Picking one of those
 * promotes it to a securities row first. One search failing still shows the other's results.
 */
export function SecurityPicker({
  label = "Security",
  hint,
  value,
  onChange,
  debounceMs = 250,
  autoFocus,
  disabled,
  id,
}: Omit<FieldBase, "label"> & { label?: string; value: SecurityHit | null; onChange: (s: SecurityHit | null) => void; debounceMs?: number }) {
  const auto = useId();
  const fid = id ?? auto;
  const [text, setText] = useState(value ? pickerLabel(value) : "");
  const [hits, setHits] = useState<PickerRow[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [pickError, setPickError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [failed, setFailed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const seq = useRef(0);
  const lastValueId = useRef(value?.securityId ?? null);

  // A value set from outside (preset ticker, amend prefill) shows in the box.
  useEffect(() => {
    const incoming = value?.securityId ?? null;
    if (incoming !== lastValueId.current) {
      lastValueId.current = incoming;
      setText(value ? pickerLabel(value) : "");
      setOpen(false);
    }
  }, [value]);

  useEffect(() => () => clearTimeout(timer.current), []);

  const choose = (hit: SecurityHit) => {
    lastValueId.current = hit.securityId;
    setText(pickerLabel(hit));
    setOpen(false);
    onChange(hit);
  };

  const pick = (row: PickerRow) => {
    if (busy) return;
    if (row.kind === "security") {
      choose(row.hit);
      return;
    }
    const d = row.hit;
    const mine = ++seq.current;
    setOpen(false);
    setPickError(null);
    setBusy(d.symbol);
    const body: PromoteBody = { symbol: d.symbol, exchange: d.exchange, name: d.name, assetClass: d.assetClass, currency: d.currency };
    api.post<PromotedSecurity>("/api/securities/promote", body).then(
      (p) => {
        if (mine !== seq.current) return;
        setBusy(null);
        choose({
          securityId: p.securityId,
          symbol: p.symbol,
          exchange: p.exchange,
          name: p.name,
          assetClass: p.assetClass,
          currency: p.currency,
        });
      },
      (e: unknown) => {
        if (mine !== seq.current) return;
        setBusy(null);
        setPickError(errorText(e));
      },
    );
  };

  const type = (raw: string) => {
    setText(raw);
    setPickError(null);
    if (value) {
      lastValueId.current = null;
      onChange(null);
    }
    clearTimeout(timer.current);
    const q = raw.trim();
    if (q === "") {
      setHits([]);
      setOpen(false);
      return;
    }
    const mine = ++seq.current;
    timer.current = setTimeout(() => {
      Promise.allSettled([
        searchSecurities(q, 8),
        api.get<DirectoryHit[]>(`/api/directory/search?q=${encodeURIComponent(q)}&limit=8`),
      ]).then(([sec, dir]) => {
        if (mine !== seq.current) return;
        const rows: PickerRow[] = [];
        if (sec.status === "fulfilled") rows.push(...sec.value.map((hit): PickerRow => ({ kind: "security", hit })));
        if (dir.status === "fulfilled") {
          rows.push(...dir.value.filter((d) => d.securityId === null).map((hit): PickerRow => ({ kind: "directory", hit })));
        }
        setFailed(sec.status === "rejected" && dir.status === "rejected");
        setHits(rows);
        setActive(0);
        setOpen(true);
      });
    }, debounceMs);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!open) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, hits.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter") {
      const hit = hits[active];
      if (hit) {
        e.preventDefault();
        pick(hit);
      }
    } else if (e.key === "Escape") {
      e.stopPropagation();
      setOpen(false);
    }
  };

  const listId = `${fid}-list`;
  return (
    <FormRow label={label} htmlFor={fid} hint={hint}>
      <div className="ui-picker">
        <input
          id={fid}
          className="ui-input"
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          value={text}
          autoFocus={autoFocus}
          disabled={disabled}
          autoComplete="off"
          placeholder="Symbol or name"
          onChange={(e) => type(e.target.value)}
          onKeyDown={onKeyDown}
          onBlur={() => setOpen(false)}
        />
        {open && (
          <ul id={listId} className="ui-picker__list" role="listbox">
            {hits.length === 0 ? (
              <li className="ui-picker__item" role="option" aria-selected="false">
                <span className="ui-picker__sub">{failed ? "Search failed. Keep typing to retry." : "No match."}</span>
              </li>
            ) : (
              hits.map((r, i) => (
                <li
                  key={rowKey(r)}
                  className="ui-picker__item"
                  role="option"
                  aria-selected={i === active}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    pick(r);
                  }}
                >
                  <strong>{r.hit.symbol}</strong>
                  <span>{r.hit.exchange}</span>
                  <span className="ui-picker__sub">{r.hit.name}</span>
                  {r.kind === "directory" ? <span className="ui-picker__tag">new</span> : null}
                </li>
              ))
            )}
          </ul>
        )}
        {busy ? <FormMessage>Adding {busy} to the book...</FormMessage> : null}
        {pickError ? <FormMessage kind="error">{pickError}</FormMessage> : null}
      </div>
    </FormRow>
  );
}
