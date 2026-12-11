import { buildRegistry } from "./registry";
import { fixture, hedge, opts } from "./fixtures";

const build = (...m: Parameters<typeof fixture>[0][]) =>
  buildRegistry(m.map((o) => ({ manifest: fixture(o) })));
const page = () => Promise.resolve({ default: () => null });

describe("buildRegistry", () => {
  it("resolves commands and aliases case-insensitively and lists all", () => {
    const { registry, errors } = buildRegistry([{ manifest: hedge }, { manifest: opts }]);
    expect(errors).toEqual([]);
    expect(registry.resolve("hedge")).toBe(hedge);
    expect(registry.resolve("HDG")).toBe(hedge);
    expect(registry.resolve("NOPE")).toBeUndefined();
    expect(registry.list()).toEqual([hedge, opts]);
  });
  it("works with zero manifests", () => {
    const { registry, errors } = buildRegistry([]);
    expect(errors).toEqual([]);
    expect(registry.list()).toEqual([]);
  });
  it("reports duplicate commands and aliases", () => {
    const r = build({ command: "AAA" }, { command: "AAA" }, { command: "BBB", aliases: ["AAA"] });
    expect(r.errors).toHaveLength(2);
    expect(r.errors[0]).toMatch(/"AAA" is already used by AAA/);
  });
  it("reports reserved words", () => {
    expect(build({ command: "HELP" }).errors.join()).toMatch(/reserved/);
    expect(build({ command: "KEYS" }).errors.join()).toMatch(/reserved/);
    expect(build({ command: "ABC", aliases: ["GO"] }).errors.join()).toMatch(/"GO".*reserved/);
  });
  it.each(["A", "ABCDEFG", "abc", "AB1", "AB-C", ""])("rejects bad command %j", (command) => {
    expect(build({ command }).errors.join()).toMatch(/2 to 6 upper-case/);
  });
  it("rejects bad aliases", () => {
    expect(build({ aliases: ["x"] }).errors.join()).toMatch(/alias "x"/);
  });
  it("requires a default sub-page", () => {
    expect(build({ subpages: { PUTS: { title: "p", page } } }).errors.join()).toMatch(/default sub-page/);
  });
  it("requires upper-case single-word sub-page keys", () => {
    const e = build({
      subpages: { "": { title: "m", page }, puts: { title: "p", page }, "TWO WORDS": { title: "p", page }, OK: { title: "p", page } },
    }).errors;
    expect(e).toHaveLength(2);
  });
  it("checks group against the folder in the path", () => {
    const ok = buildRegistry([{ path: "/features/analytics/test/manifest.ts", manifest: fixture() }]);
    expect(ok.errors).toEqual([]);
    const rel = buildRegistry([{ path: "../../features/analytics/test/manifest.ts", manifest: fixture() }]);
    expect(rel.errors).toEqual([]);
    const bad = buildRegistry([{ path: "/features/reference/test/manifest.ts", manifest: fixture() }]);
    expect(bad.errors.join()).toMatch(/group "analytics" does not match folder group "reference"/);
    const odd = buildRegistry([{ path: "/elsewhere/manifest.ts", manifest: fixture() }]);
    expect(odd.errors.join()).toMatch(/path must look like/);
  });
  it("skips the group check when the path is unknown", () => {
    expect(build({ group: "reference" }).errors).toEqual([]);
  });
  it("does not resolve prototype keys", () => {
    expect(buildRegistry([]).registry.resolve("constructor")).toBeUndefined();
  });
});
