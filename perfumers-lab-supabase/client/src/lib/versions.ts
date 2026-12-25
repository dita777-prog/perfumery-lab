/**
 * Version tree and formula comparison math.
 *
 * Pure module (no supabase, no queryClient) so it can be unit-tested alone.
 * Shares are always computed from grams: the stored percentInFormula goes stale
 * when a formula is duplicated and then edited.
 */
import { statedNeatGrams, weighedGramsOf, type DilutionLike } from "./dilution";

export type FormulaNode = { id: string; name: string; parentFormulaId?: string | null; [key: string]: any };
export type IngredientRow = {
  formulaId: string;
  materialId?: string | null;
  sourceFormulaId?: string | null;
  dilutionId?: string | null;
  gramsAsWeighed?: string | number | null;
  neatGrams?: string | number | null;
  pyramidRole?: string | null;
  [key: string]: any;
};
export type CompositionItem = {
  key: string;
  materialId: string | null;
  formulaId: string | null; // set when a nested formula could not be broken down
  weighed: number;
  neat: number;
  solvent: boolean;
  role: string | null;
  dilutionNames: string[];
};
export type Composition = Map<string, CompositionItem>;
export type CompositionContext = {
  ingredientsByFormula: Map<string, IngredientRow[]>;
  materials: { id: string; treatAsSolvent?: boolean | null; pyramidRole?: string | null }[];
  dilutions: (DilutionLike & { name?: string | null })[];
};
export type DiffStatus = "added" | "removed" | "changed" | "same";
export type DiffRow = {
  key: string;
  item: CompositionItem;
  a: CompositionItem | null;
  b: CompositionItem | null;
  shareA: number;
  shareB: number;
  delta: number; // percentage points, B − A
  status: DiffStatus;
};

/** Shifts smaller than this (percentage points) count as "same". */
export const SAME_LIMIT = 0.5;

/** Oldest known ancestor. A missing or circular parent ends the walk. */
export function rootIdOf(id: string, byId: Map<string, FormulaNode>): string {
  const seen = new Set([id]);
  let current = id;
  for (;;) {
    const parent = byId.get(current)?.parentFormulaId;
    if (!parent || !byId.has(parent) || seen.has(parent)) return current;
    seen.add(parent);
    current = parent;
  }
}

/** All formulas that share the root of the given formula, oldest first. */
export function familyOf(id: string, formulas: FormulaNode[]): FormulaNode[] {
  const byId = new Map(formulas.map((f) => [f.id, f]));
  const root = rootIdOf(id, byId);
  return formulas
    .filter((f) => rootIdOf(f.id, byId) === root)
    .sort((x, y) => String(x.createdAt ?? "").localeCompare(String(y.createdAt ?? "")));
}

export const totalWeighed = (c: Composition) => Array.from(c.values()).reduce((s, i) => s + i.weighed, 0);
/** Pure aromatic mass, solvents excluded. */
export const totalNeat = (c: Composition) =>
  Array.from(c.values()).reduce((s, i) => s + (i.solvent ? 0 : i.neat), 0);

/**
 * Composition of a formula with nested formulas broken down to materials.
 * A nested formula keeps its weighed mass. Its pure mass is what the row states
 * (dilution or stored neatGrams); without that, the nested formula's own strength.
 */
export function composeFormula(formulaId: string, ctx: CompositionContext, path: string[] = []): Composition {
  const out: Composition = new Map();
  const add = (item: CompositionItem) => {
    const prev = out.get(item.key);
    if (!prev) {
      out.set(item.key, { ...item, dilutionNames: [...item.dilutionNames] });
      return;
    }
    prev.weighed += item.weighed;
    prev.neat += item.neat;
    for (const n of item.dilutionNames) if (!prev.dilutionNames.includes(n)) prev.dilutionNames.push(n);
  };

  for (const ing of ctx.ingredientsByFormula.get(formulaId) ?? []) {
    const weighed = weighedGramsOf(ing);
    const stated = statedNeatGrams(ing, ctx.dilutions);
    const dilution = ctx.dilutions.find((d) => d.id === ing.dilutionId);

    if (!ing.materialId && ing.sourceFormulaId) {
      const nested = [...path, formulaId].includes(ing.sourceFormulaId)
        ? new Map()
        : composeFormula(ing.sourceFormulaId, ctx, [...path, formulaId]);
      const mass = totalWeighed(nested);
      if (mass > 0) {
        const own = (totalNeat(nested) / mass) * weighed;
        const strength = stated !== null && own > 0 ? stated / own : 1;
        nested.forEach((i: CompositionItem) =>
          add({ ...i, weighed: (i.weighed / mass) * weighed, neat: (i.neat / mass) * weighed * strength }));
        continue;
      }
    }

    const material = ctx.materials.find((m) => m.id === ing.materialId);
    const role = ing.pyramidRole || material?.pyramidRole || null;
    add({
      key: ing.materialId ? `m:${ing.materialId}` : ing.sourceFormulaId ? `f:${ing.sourceFormulaId}` : "unknown",
      materialId: ing.materialId ?? null,
      formulaId: ing.materialId ? null : ing.sourceFormulaId ?? null,
      weighed,
      neat: stated ?? weighed,
      solvent: !!material?.treatAsSolvent,
      role: role === "unknown" ? null : role,
      dilutionNames: dilution?.name ? [dilution.name.trim()] : [],
    });
  }
  return out;
}

/** Nested formulas whose strength the row does not state, so it has to come from their own recipe. */
export function unstatedFormulaIds(rows: IngredientRow[], dilutions: DilutionLike[]): string[] {
  const ids = rows
    .filter((r) => !r.materialId && r.sourceFormulaId && statedNeatGrams(r, dilutions) === null)
    .map((r) => r.sourceFormulaId as string);
  return Array.from(new Set(ids)).sort();
}

/** Rows with a neatGrams that all formula math can rely on. The input is not changed. */
export function withNeatGrams<T extends IngredientRow>(rows: T[], ctx: CompositionContext): T[] {
  return rows.map((row) => {
    let neat = statedNeatGrams(row, ctx.dilutions);
    if (neat === null) {
      neat = weighedGramsOf(row);
      if (!row.materialId && row.sourceFormulaId) {
        const nested = composeFormula(row.sourceFormulaId, ctx);
        const mass = totalWeighed(nested);
        if (mass > 0) neat *= totalNeat(nested) / mass;
      }
    }
    return { ...row, neatGrams: String(neat) };
  });
}

/** Compares two compositions by share: of the weighed mass, or of the pure mass without solvents. */
export function diffCompositions(a: Composition, b: Composition, basis: "weighed" | "neat" = "weighed"): DiffRow[] {
  const neat = basis === "neat";
  const ta = neat ? totalNeat(a) : totalWeighed(a);
  const tb = neat ? totalNeat(b) : totalWeighed(b);
  const share = (i: CompositionItem | null, t: number) => (i && t > 0 ? ((neat ? i.neat : i.weighed) / t) * 100 : 0);
  const rows: DiffRow[] = [];
  for (const key of Array.from(new Set([...Array.from(a.keys()), ...Array.from(b.keys())]))) {
    const ia = a.get(key) ?? null;
    const ib = b.get(key) ?? null;
    const item = (ib ?? ia)!;
    if (neat && item.solvent) continue;
    const shareA = share(ia, ta);
    const shareB = share(ib, tb);
    const delta = shareB - shareA;
    rows.push({
      key, item, a: ia, b: ib, shareA, shareB, delta,
      status: !ia ? "added" : !ib ? "removed" : Math.abs(delta) >= SAME_LIMIT ? "changed" : "same",
    });
  }
  return rows.sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta));
}

export function countStatuses(rows: DiffRow[]): Record<DiffStatus, number> {
  const n = { added: 0, removed: 0, changed: 0, same: 0 };
  for (const r of rows) n[r.status]++;
  return n;
}

export type TreePosition = { x: number; y: number; w: number };
export const NODE_HEIGHT = 84;
const GAP = 44;
const MIN_NODE = 190;
const MAX_NODE = 250;

/** Left-to-right tree when every level fits the width, otherwise an indented list. */
export function layoutTree(family: FormulaNode[], width: number) {
  const byId = new Map(family.map((f) => [f.id, f]));
  const kids = (id: string) => family.filter((f) => f.parentFormulaId === id && f.id !== rootId);
  const rootId = family.length ? rootIdOf(family[0].id, byId) : "";
  const depthOf = (id: string): number => 1 + Math.max(0, ...kids(id).map((k) => depthOf(k.id)));
  const levels = family.length ? depthOf(rootId) : 0;
  const fit = levels ? (width - (levels - 1) * GAP) / levels : 0;
  const wide = fit >= MIN_NODE;
  const w = Math.min(MAX_NODE, fit);
  const step = NODE_HEIGHT + (wide ? 16 : 10);
  const positions = new Map<string, TreePosition>();
  let line = 0;
  const place = (id: string, depth: number) => {
    const children = kids(id);
    if (wide) {
      children.forEach((c) => place(c.id, depth + 1));
      const y = children.length
        ? (positions.get(children[0].id)!.y + positions.get(children[children.length - 1].id)!.y) / 2
        : step * line++;
      positions.set(id, { x: depth * (w + GAP), y, w });
    } else {
      const x = depth * Math.min(28, width * 0.05);
      positions.set(id, { x, y: step * line++, w: width - x });
      children.forEach((c) => place(c.id, depth + 1));
    }
  };
  if (rootId) place(rootId, 0);
  return { wide, positions, height: Math.max(0, line * step - (step - NODE_HEIGHT)) };
}
