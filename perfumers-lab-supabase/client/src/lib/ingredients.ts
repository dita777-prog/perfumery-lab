import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "./supabase";
import { unstatedFormulaIds, withNeatGrams, type IngredientRow } from "./versions";

const PAGE = 1000; // Supabase returns at most 1000 rows per request

/** Ingredients of the given formulas and of every formula nested in them. */
export async function fetchIngredients(ids: string[]): Promise<IngredientRow[]> {
  const done = new Set<string>();
  const rows: IngredientRow[] = [];
  let pending = ids;
  while (pending.length > 0) {
    pending.forEach((id) => done.add(id));
    const batch: IngredientRow[] = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supabase
        .from("formula_ingredients")
        .select("id, formula_id, material_id, source_formula_id, dilution_id, grams_as_weighed, neat_grams, pyramid_role")
        .in("formula_id", pending)
        .order("id")
        .range(from, from + PAGE - 1);
      if (error) throw new Error(`Formula ingredients: ${error.message}`);
      for (const r of data ?? []) {
        batch.push({
          formulaId: r.formula_id, materialId: r.material_id, sourceFormulaId: r.source_formula_id, dilutionId: r.dilution_id,
          gramsAsWeighed: r.grams_as_weighed, neatGrams: r.neat_grams, pyramidRole: r.pyramid_role,
        });
      }
      if ((data ?? []).length < PAGE) break;
    }
    rows.push(...batch);
    pending = Array.from(new Set(batch.map((r) => r.sourceFormulaId).filter((id): id is string => !!id && !done.has(id))));
  }
  return rows;
}

export function groupByFormula(rows: IngredientRow[]): Map<string, IngredientRow[]> {
  const out = new Map<string, IngredientRow[]>();
  for (const r of rows) {
    const list = out.get(r.formulaId);
    if (list) list.push(r);
    else out.set(r.formulaId, [r]);
  }
  return out;
}

const NONE: any[] = [];

/** Ingredients of one formula with neatGrams filled in and corrected from the dilutions. */
export function useFormulaIngredients(formulaId: string): any[] {
  const { data: raw = NONE } = useQuery<any[]>({ queryKey: ["/api/formulas", formulaId, "ingredients"] });
  const { data: materials = NONE } = useQuery<any[]>({ queryKey: ["/api/materials"] });
  const { data: dilutions = NONE } = useQuery<any[]>({ queryKey: ["/api/dilutions"] });
  const nestedIds = useMemo(() => unstatedFormulaIds(raw, dilutions), [raw, dilutions]);
  const { data: nested = NONE } = useQuery<IngredientRow[]>({
    queryKey: ["nested-ingredients", ...nestedIds],
    queryFn: () => fetchIngredients(nestedIds),
    enabled: nestedIds.length > 0,
    staleTime: 0,
  });
  return useMemo(
    () => withNeatGrams(raw, { ingredientsByFormula: groupByFormula(nested), materials, dilutions }),
    [raw, nested, materials, dilutions],
  );
}
