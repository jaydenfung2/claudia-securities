import { describe, expect, it } from "vitest";
import { getLocalData } from "./registry";
import { startLocalData } from "./index";
import { dbPutMany } from "./db";
import { syncNow } from "./sync";
import { useFreshLocalEnv } from "./setup";
import { json, ME, sec, syncResponse } from "./testUtils";

const env = useFreshLocalEnv();

describe("LocalData implementation", () => {
  async function ready() {
    env.platform().onServer = () =>
      json(
        syncResponse({
          securities: [sec("s1", "MSFT", "Microsoft Fund Name"), sec("s2", "OLD", "Old", { active: false })],
          pricesDaily: [
            { securityId: "s1", date: "2026-12-03", close: "103" },
            { securityId: "s1", date: "2026-12-01", close: "101" },
            { securityId: "s2", date: "2026-12-02", close: "9" },
          ],
        }),
      );
    await startLocalData(ME);
    await syncNow();
    await dbPutMany("directory", [
      { directoryId: "XNAS:MSFT", symbol: "MSFT", exchange: "XNAS", name: "Microsoft Dir Name", assetClass: "equity", currency: "USD", active: true, cik: "0000789019" },
      { directoryId: "XNAS:NVDA", symbol: "NVDA", exchange: "XNAS", name: "NVIDIA", assetClass: "equity", currency: "USD", active: true, cik: "0001045810" },
    ]);
  }

  it("is not available before startLocalData", () => {
    expect(() => getLocalData()).toThrow();
  });

  it("resolveListing: securities win over the directory, accepting MIC:SYMBOL or a securityId", async () => {
    await ready();
    const d = getLocalData();
    expect(await d.resolveListing("XNAS:MSFT")).toEqual({ listingId: "XNAS:MSFT", symbol: "MSFT", exchange: "XNAS", name: "Microsoft Fund Name", assetClass: "equity", currency: "USD", securityId: "s1", active: true, cik: "0000789019" });
    expect((await d.resolveListing("s1"))?.listingId).toBe("XNAS:MSFT");
    expect(await d.resolveListing("xnas:nvda")).toMatchObject({ securityId: null, name: "NVIDIA", cik: "0001045810", active: true });
    expect(await d.resolveListing("NASDAQ:NVDA")).toMatchObject({ listingId: "XNAS:NVDA" });
    expect(await d.resolveListing("XNAS:NOPE")).toBeNull();
    expect(await d.resolveListing("nope")).toBeNull();
    expect(await d.resolveListing("XNAS:")).toBeNull();
    expect((await d.resolveListing("XNAS:OLD"))?.active).toBe(false);
  });

  it("manualCloses are oldest first and only for that security", async () => {
    await ready();
    expect(await getLocalData().manualCloses("s1")).toEqual([
      { date: "2026-12-01", close: "101" },
      { date: "2026-12-03", close: "103" },
    ]);
    expect(await getLocalData().manualCloses("none")).toEqual([]);
  });

  it("blobs store, read and delete text", async () => {
    await ready();
    const { blobs } = getLocalData();
    expect(await blobs.get("a")).toBeNull();
    await blobs.put("a", "hello");
    await blobs.put("a", "again");
    expect(await blobs.get("a")).toBe("again");
    await blobs.delete("a");
    expect(await blobs.get("a")).toBeNull();
  });
});
