import { describe, expect, it } from "vitest";
import { applyDaexEnvAliases, withDaexEnvAliases } from "./envAliases";

type Env = Record<string, string | undefined>;

/** What a DAEX parent hands a child, then what the child's shell did to it. */
const mirrored = (base: Env, edit: (env: Env) => void): Env => {
  const env = withDaexEnvAliases({ ...base });
  edit(env);
  return env;
};

// The contract between a DAEX parent and the DAEX process it (or an agent
// shell it started) launches: which ADE_HOME the child ends up reading.
describe("DAEX_* / ADE_* env aliases across a process boundary", () => {
  it.each<[string, Env, string | undefined, "daex" | "ade" | null]>([
    ["DAEX_X alone is read as ADE_X", { DAEX_HOME: "/d" }, "/d", null],
    ["the same value under both names", { DAEX_HOME: "/d", ADE_HOME: "/d" }, "/d", null],
    ["typed both, different: DAEX_X wins", { DAEX_HOME: "/d", ADE_HOME: "/a" }, "/d", "daex"],
    [
      "ADE_X changed after DAEX copied it (`ADE_HOME=/dev daex` in an agent shell): ADE_X wins",
      mirrored({ ADE_HOME: "/real" }, (env) => { env.ADE_HOME = "/dev"; }),
      "/dev",
      "ade",
    ],
    [
      "DAEX_X changed after the copy: DAEX_X wins",
      mirrored({ ADE_HOME: "/real" }, (env) => { env.DAEX_HOME = "/dev"; }),
      "/dev",
      "daex",
    ],
    [
      "ADE_X removed after the copy stays removed",
      mirrored({ ADE_HOME: "/real" }, (env) => { delete env.ADE_HOME; }),
      undefined,
      null,
    ],
  ])("%s", (_name, env, adeHome, kept) => {
    const conflicts = applyDaexEnvAliases(env);
    expect(env.ADE_HOME).toBe(adeHome);
    expect(conflicts.map((conflict) => conflict.kept)).toEqual(kept ? [kept] : []);
    expect(Object.keys(env).filter((key) => key.startsWith("DAEX_"))).toEqual([]);
  });

  it("a child env carries every ADE_X also as DAEX_X, and a stale copy is replaced", () => {
    const parent = withDaexEnvAliases<Env>({ ADE_HOME: "/real", ADE_LANE_ID: "lane-1", PATH: "/bin" });
    const child = withDaexEnvAliases<Env>({ ...parent, ADE_HOME: "/dev" });
    expect(child).toMatchObject({ ADE_HOME: "/dev", DAEX_HOME: "/dev", DAEX_LANE_ID: "lane-1", PATH: "/bin" });
    expect(child.DAEX_PATH).toBeUndefined();
  });
});
