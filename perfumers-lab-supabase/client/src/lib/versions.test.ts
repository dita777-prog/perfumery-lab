import { describe, it, expect, vi } from "vitest";
import {
  composeFormula, countStatuses, diffCompositions, familyOf, layoutTree, rootIdOf, totalNeat, totalWeighed, unstatedFormulaIds, withNeatGrams,
  type CompositionContext, type IngredientRow,
} from "./versions";
import { neatGramsForWeight } from "./dilution";
import { fmtGrams, fmtPercent, scaleByFactor } from "./api";

// api.ts loads the client, which needs environment variables the tests do not have.
vi.mock("./supabase", () => ({ supabase: {} }));

const ing = (formulaId: string, materialId: string | null, grams: number, extra: Partial<IngredientRow> = {}): IngredientRow =>
  ({ formulaId, materialId, gramsAsWeighed: String(grams), ...extra });

const ctx = (rows: IngredientRow[]): CompositionContext => {
  const ingredientsByFormula = new Map<string, IngredientRow[]>();
  for (const r of rows) ingredientsByFormula.set(r.formulaId, [...(ingredientsByFormula.get(r.formulaId) ?? []), r]);
  return {
    ingredientsByFormula,
    materials: [{ id: "dpg", treatAsSolvent: true }, { id: "x", pyramidRole: "top" }, { id: "y" }, { id: "z" }],
    dilutions: [{ id: "d10", dilutionPercent: "10", name: "10% in EtOH " }],
  };
};

describe("diffCompositions", () => {
  it("classifies added, removed, changed and same rows from grams, ignoring stored percent", () => {
    const c = ctx([
      ing("a", "x", 50, { percentInFormula: "99" }), ing("a", "y", 50),
      ing("b", "x", 20, { percentInFormula: "99" }), ing("b", "z", 80),
    ]);
    const rows = diffCompositions(composeFormula("a", c), composeFormula("b", c));
    expect(countStatuses(rows)).toEqual({ added: 1, removed: 1, changed: 1, same: 0 });
    expect(rows.find((r) => r.key === "m:x")).toMatchObject({ shareA: 50, shareB: 20, delta: -30 });
  });

  it("treats the same recipe in another batch size as unchanged", () => {
    const c = ctx([ing("a", "x", 1), ing("a", "y", 9), ing("b", "x", 54), ing("b", "y", 486)]);
    expect(countStatuses(diffCompositions(composeFormula("a", c), composeFormula("b", c))).same).toBe(2);
  });

  it("leaves solvents out of the pure basis", () => {
    const c = ctx([ing("a", "x", 10), ing("a", "dpg", 90), ing("b", "x", 10)]);
    const rows = diffCompositions(composeFormula("a", c), composeFormula("b", c), "neat");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ shareA: 100, shareB: 100, status: "same" });
  });

  it("does not fail on empty formulas", () => {
    expect(diffCompositions(new Map(), new Map())).toEqual([]);
  });
});

describe("composeFormula", () => {
  it("uses the dilution when stored neatGrams is missing and merges repeated materials", () => {
    const c = ctx([ing("a", "x", 1, { dilutionId: "d10" }), ing("a", "x", 1, { neatGrams: "1" })]);
    const f = composeFormula("a", c);
    expect(f.size).toBe(1);
    expect(totalWeighed(f)).toBe(2);
    expect(totalNeat(f)).toBeCloseTo(1.1);
  });

  it("breaks nested formulas down without diluting them twice", () => {
    const base = [ing("base", "x", 1, { dilutionId: "d10" }), ing("base", "y", 1, { dilutionId: "d10" })];
    const f = composeFormula("a", ctx([...base, ing("a", null, 0.5, { sourceFormulaId: "base", dilutionId: "d10" })]));
    expect(f.get("m:x")).toMatchObject({ weighed: 0.25 });
    expect(totalNeat(f)).toBeCloseTo(0.05);
  });

  it("applies the dilution to a nested neat formula", () => {
    const f = composeFormula("a", ctx([ing("base", "x", 6), ing("a", null, 0.7, { sourceFormulaId: "base", dilutionId: "d10" })]));
    expect(totalWeighed(f)).toBeCloseTo(0.7);
    expect(totalNeat(f)).toBeCloseTo(0.07);
  });

  it("keeps circular and empty nested formulas as one row", () => {
    const f = composeFormula("a", ctx([ing("a", null, 1, { sourceFormulaId: "a" }), ing("a", null, 2, { sourceFormulaId: "none" })]));
    expect(Array.from(f.keys())).toEqual(["f:a", "f:none"]);
  });
});

describe("withNeatGrams", () => {
  const neat = (rows: IngredientRow[], all: IngredientRow[] = []) => withNeatGrams(rows, ctx(all)).map((r) => Number(r.neatGrams));

  it("fills missing and corrects outdated pure mass from the dilution", () => {
    expect(neat([ing("a", "x", 0.2, { dilutionId: "d10" }), ing("a", "x", 0.005, { dilutionId: "d10", neatGrams: "0.000" })]))
      .toEqual([expect.closeTo(0.02), expect.closeTo(0.0005)]);
  });

  it("applies each row's own dilution, down to 0.001%", () => {
    const dilutions = [["d50", "50"], ["d10", "10"], ["d1", "1"], ["d001", "0.001"]].map(([id, dilutionPercent]) => ({
      id, dilutionPercent, neatMultiplier: String(Number(dilutionPercent) / 100),
    }));
    const rows = dilutions.map((d) => ing("a", d.id, 0.2, { dilutionId: d.id }));
    const got = withNeatGrams(rows, { ingredientsByFormula: new Map(), materials: [], dilutions });
    expect(got.map((r) => Number(r.neatGrams))).toEqual([0.1, 0.02, 0.002, 0.000002].map((n) => expect.closeTo(n, 10)));
    expect(Number((scaleByFactor(got, 0.1) as any[])[3].neatGrams)).toBeCloseTo(0.0000002, 10);
  });

  it("shows tiny amounts instead of zero", () => {
    expect(fmtGrams(0.000005)).toBe("0,0000050 g");
    expect(fmtGrams(0.0123)).toBe("0,012 g");
    expect(fmtGrams(0)).toBe("0,000 g");
    expect(fmtPercent(0.0004)).toBe("0,0004 %");
    expect(fmtPercent(8.644)).toBe("8,64 %");
  });

  it("keeps the stored strength of a material without a dilution", () => {
    expect(neat([ing("a", "x", 2, { neatGrams: "1" }), ing("a", "x", 2)])).toEqual([1, 2]);
  });

  it("takes an unstated nested formula from its own recipe, solvents excluded", () => {
    const base = [ing("base", "x", 1, { dilutionId: "d10" }), ing("base", "dpg", 1)];
    const rows = [ing("a", null, 1, { sourceFormulaId: "base" }), ing("a", null, 1, { sourceFormulaId: "base", neatGrams: "1" })];
    expect(neat(rows, base)).toEqual([expect.closeTo(0.05), 1]);
    expect(unstatedFormulaIds(rows, [])).toEqual(["base"]);
    // the comparison screen has to agree with the detail
    expect(totalNeat(composeFormula("a", ctx([...base, ...rows])))).toBeCloseTo(1.05);
  });
});

describe("neatGramsForWeight", () => {
  it("keeps strength when only the weight changes", () => {
    const d = [{ id: "d10", dilutionPercent: "10" }];
    expect(neatGramsForWeight({ gramsAsWeighed: "2", neatGrams: "1" }, 4, d)).toBe(2);
    expect(neatGramsForWeight({ gramsAsWeighed: "2", neatGrams: "9", dilutionId: "d10" }, 4, d)).toBeCloseTo(0.4);
    expect(neatGramsForWeight({ gramsAsWeighed: "0", neatGrams: "0" }, 4, d)).toBe(4);
  });
});

describe("version tree", () => {
  const f = (id: string, parentFormulaId: string | null, createdAt = id) => ({ id, name: id, parentFormulaId, createdAt });
  it("finds the family and survives missing or circular parents", () => {
    const all = [f("3", "2"), f("1", null), f("2", "1"), f("9", null), f("8", "gone")];
    expect(familyOf("3", all).map((x) => x.id)).toEqual(["1", "2", "3"]);
    expect(familyOf("8", all).map((x) => x.id)).toEqual(["8"]);
    const loop = new Map([f("p", "q"), f("q", "p")].map((x) => [x.id, x]));
    expect(rootIdOf("p", loop)).toBe("q");
    expect(layoutTree(familyOf("p", Array.from(loop.values())), 1000).positions.size).toBeGreaterThan(0);
  });
  it("switches to an indented list when the levels do not fit", () => {
    const all = [f("1", null), f("2", "1"), f("3", "2"), f("4", "1")];
    const wide = layoutTree(all, 1000);
    const narrow = layoutTree(all, 360);
    expect([wide.wide, narrow.wide]).toEqual([true, false]);
    expect(narrow.positions.size).toBe(4);
    narrow.positions.forEach((p) => expect(p.x + p.w).toBeLessThanOrEqual(360));
  });
});
