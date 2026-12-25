/**
 * Dilution-aware calculation helpers.
 *
 * A formula_ingredient has two mass fields:
 *   - gramsAsWeighed: what you physically weigh on the scale (includes any
 *     carrier/solvent from the dilution).
 *   - neatGrams: the pure aromatic mass after the dilution's concentration
 *     is applied. Equal to gramsAsWeighed for a neat (100%) ingredient.
 *
 * A dilution pointer (ing.dilutionId) references material_dilutions, which
 * stores a neatMultiplier (= dilutionPercent / 100). neatGrams is persisted at
 * the row level, but rows written outside the app can miss it or hold a rounded
 * or outdated value. Screens therefore pass rows through withNeatGrams (see
 * versions.ts) first, which lets the dilution on the row decide.
 */

export type DilutionLike = { id: string; neatMultiplier?: string | null; dilutionPercent?: string | null };
export type IngredientLike = {
  gramsAsWeighed?: string | number | null;
  neatGrams?: string | number | null;
  dilutionId?: string | null;
};

/** Physical batch weight contribution — includes carrier/solvent. */
export function weighedGramsOf(ing: IngredientLike | null | undefined): number {
  const v = parseFloat(String(ing?.gramsAsWeighed ?? "0"));
  return Number.isFinite(v) ? v : 0;
}

/**
 * Pure aromatic mass contribution. Falls back to gramsAsWeighed when neatGrams
 * isn't populated (the case for legacy rows or freshly-created 100% ingredients
 * that haven't had neatGrams persisted yet).
 */
export function neatGramsOf(ing: IngredientLike | null | undefined): number {
  if (ing?.neatGrams != null && ing.neatGrams !== "") {
    const v = parseFloat(String(ing.neatGrams));
    if (Number.isFinite(v)) return v;
  }
  return weighedGramsOf(ing);
}

/**
 * Neat multiplier for an ingredient, derived from the dilution pointer if
 * present, otherwise 1 (100% neat). Prefers the explicit neatMultiplier
 * column, falls back to dilutionPercent/100.
 */
export function neatMultiplierFor(
  ing: IngredientLike | null | undefined,
  dilutions: DilutionLike[] | null | undefined,
): number {
  if (!ing?.dilutionId) return 1;
  const dil = (dilutions || []).find((d) => d.id === ing.dilutionId);
  if (!dil) return 1;
  const mult = parseFloat(String(dil.neatMultiplier ?? ""));
  if (Number.isFinite(mult) && mult > 0) return mult;
  const pct = parseFloat(String(dil.dilutionPercent ?? ""));
  if (Number.isFinite(pct) && pct > 0) return pct / 100;
  return 1;
}

/**
 * Pure mass as the row itself states it: weighed × dilution when a dilution is
 * set, otherwise the stored neatGrams. Null when the row says neither.
 */
export function statedNeatGrams(
  ing: IngredientLike | null | undefined,
  dilutions: DilutionLike[] | null | undefined,
): number | null {
  if (ing?.dilutionId && (dilutions || []).some((d) => d.id === ing.dilutionId)) {
    return weighedGramsOf(ing) * neatMultiplierFor(ing, dilutions);
  }
  const stored = parseFloat(String(ing?.neatGrams ?? ""));
  return Number.isFinite(stored) ? stored : null;
}

/** Pure mass after the weighed mass changes, keeping the row's current strength. */
export function neatGramsForWeight(
  ing: IngredientLike | null | undefined,
  newWeighed: number,
  dilutions: DilutionLike[] | null | undefined,
): number {
  const weighed = weighedGramsOf(ing);
  if (ing?.dilutionId || weighed <= 0) return newWeighed * neatMultiplierFor(ing, dilutions);
  return newWeighed * (neatGramsOf(ing) / weighed);
}

/**
 * Stock deduction amount: the physical (weighed) mass. material_sources
 * tracks the material as physically purchased and stored — for a
 * pre-diluted material (e.g. "Benzoin Resinoid, Siam 50% DPG"), the
 * dilution percentage is part of the material's identity, not something
 * added at weighing time. The carrier that comes with it is already
 * physically in the bottle and leaves the shelf along with the aromatic
 * portion, so deductions must use gramsAsWeighed, not neatGrams — using
 * neatGrams here silently under-deducts diluted materials (e.g. a 50%
 * material would only ever have half its true consumption recorded).
 */
export function stockDeductionGrams(ing: IngredientLike | null | undefined): number {
  return weighedGramsOf(ing);
}

/** Solvent mass carried into the formula by this ingredient's dilution. */
export function dilutionSolventGrams(ing: IngredientLike | null | undefined): number {
  return weighedGramsOf(ing) - neatGramsOf(ing);
}
