import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { todayUk } from "@shared/format";
import { mockFetch } from "@shared/testing/mockFetch";
import type { SecurityHit } from "@shell/commandBar/tickerLookup";
import { Button, DateField, FormMessage, NumberField, sanitiseDecimal, SecurityPicker, Select, TextField } from "./forms";
import { Amount, amountText } from "./Amount";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("NumberField", () => {
  it("keeps a decimal string exactly as typed", async () => {
    function Host() {
      const [v, setV] = useState("");
      return <NumberField label="Price" value={v} onChange={setV} />;
    }
    render(<Host />);
    const input = screen.getByLabelText("Price") as HTMLInputElement;
    await userEvent.type(input, "412.350a,1.5-");
    expect(input.value).toBe("412.35015");
  });

  it("sanitises", () => {
    expect(sanitiseDecimal("1.2.3")).toBe("1.23");
    expect(sanitiseDecimal("-5")).toBe("5");
    expect(sanitiseDecimal("-5", true)).toBe("-5");
    expect(sanitiseDecimal("0.10")).toBe("0.10");
  });
});

describe("other controls", () => {
  it("TextField and Select report changes", async () => {
    const onText = vi.fn();
    const onSel = vi.fn();
    render(
      <>
        <TextField label="Name" value="" onChange={onText} />
        <Select label="Side" value="buy" onChange={onSel} options={[{ value: "buy", label: "buy" }, { value: "sell", label: "sell" }]} />
      </>,
    );
    await userEvent.type(screen.getByLabelText("Name"), "a");
    expect(onText).toHaveBeenCalledWith("a");
    await userEvent.selectOptions(screen.getByLabelText("Side"), "sell");
    expect(onSel).toHaveBeenCalledWith("sell");
  });

  it("DateField falls back to today's UK date when cleared (unless optional)", () => {
    const onChange = vi.fn();
    render(<DateField label="Trade date" value="" onChange={onChange} />);
    const input = screen.getByLabelText("Trade date");
    fireEvent.blur(input);
    expect(onChange).toHaveBeenCalledWith(todayUk());
    cleanup();
    const onOptional = vi.fn();
    render(<DateField label="Settle" value="" onChange={onOptional} optional />);
    fireEvent.blur(screen.getByLabelText("Settle"));
    expect(onOptional).not.toHaveBeenCalled();
  });

  it("FormMessage announces errors, Button renders primary", () => {
    render(
      <>
        <FormMessage kind="error">Bad</FormMessage>
        <Button primary>Go</Button>
      </>,
    );
    expect(screen.getByRole("alert").textContent).toBe("Bad");
    expect(screen.getByRole("button", { name: "Go" }).className).toContain("ui-button--primary");
  });

  it("Enter in a field submits the form", async () => {
    const onSubmit = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <TextField label="Name" value="x" onChange={() => undefined} />
        <Button type="submit">Save</Button>
      </form>,
    );
    await userEvent.type(screen.getByLabelText("Name"), "{Enter}");
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});

describe("Amount", () => {
  it("uses the U+2212 minus and down colour, signs and tabular formats", () => {
    expect(amountText("-3400", "money")).toBe("−3,400.00");
    expect(amountText("12000", "qty")).toBe("12,000");
    expect(amountText("412.3", "price")).toBe("412.30");
    expect(amountText("0.123456", "price")).toBe("0.123456");
    expect(amountText("5", "money", { signed: true })).toBe("+5.00");
    const { container } = render(<Amount kind="money" value="-1.5" colour />);
    expect(container.querySelector(".down")?.textContent).toBe("−1.50");
    cleanup();
    const up = render(<Amount kind="money" value="2" signed colour />);
    expect(up.container.querySelector(".up")?.textContent).toBe("+2.00");
  });
});

describe("SecurityPicker", () => {
  const msft: SecurityHit = { securityId: "s1", symbol: "MSFT", exchange: "XNAS", name: "Microsoft", assetClass: "equity", currency: "USD" };
  const msfo: SecurityHit = { securityId: "s2", symbol: "MSFO", exchange: "XNAS", name: "Other", assetClass: "equity", currency: "USD" };

  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));

  it("searches after a debounce, then Enter picks the highlighted result without submitting", async () => {
    const { calls } = mockFetch([["GET /api/securities/search", [msft, msfo]]]);
    const onChange = vi.fn();
    const onSubmit = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <SecurityPicker value={null} onChange={onChange} />
      </form>,
    );
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "M" } });
    fireEvent.change(input, { target: { value: "MS" } });
    expect(calls).toHaveLength(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(260);
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.path).toBe("/api/securities/search?q=MS&limit=8");
    expect(screen.getAllByRole("option")).toHaveLength(2);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith(msfo);
    expect(onSubmit).not.toHaveBeenCalled();
    expect((input as HTMLInputElement).value).toContain("MSFO");
  });

  it("clears the chosen security when the text is edited, and shows a preset value", () => {
    const onChange = vi.fn();
    render(<SecurityPicker value={msft} onChange={onChange} />);
    const input = screen.getByRole("combobox") as HTMLInputElement;
    expect(input.value).toBe("MSFT XNAS Microsoft");
    fireEvent.change(input, { target: { value: "MSF" } });
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it("says when nothing matches", async () => {
    mockFetch([["GET /api/securities/search", []]]);
    render(<SecurityPicker value={null} onChange={() => undefined} debounceMs={0} />);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "ZZZ" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(screen.getByText("No match.")).toBeTruthy();
  });
});
