import { loadRegistry } from "./registry";

describe("real feature manifests", () => {
  const { registry, errors } = loadRegistry();

  it("have no registry errors", () => {
    expect(errors).toEqual([]);
  });

  it("have sub-pages whose page imports resolve to a default export", async () => {
    for (const m of registry.list()) {
      for (const [key, sub] of Object.entries(m.subpages)) {
        const mod = await sub.page();
        expect(mod.default, `${m.command} sub-page "${key}" has no default export`).toBeDefined();
      }
    }
  });
});
