import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ArrowLeftRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { supabase } from "@/lib/supabase";
import { cn } from "@/lib/utils";
import {
  NODE_HEIGHT, SAME_LIMIT, composeFormula, countStatuses, diffCompositions, familyOf, layoutTree, rootIdOf,
  totalNeat, totalWeighed,
  type Composition, type DiffRow, type DiffStatus, type FormulaNode, type IngredientRow,
} from "@/lib/versions";

const PAGE = 1000; // Supabase returns at most 1000 rows per request

/** Ingredients of the given formulas and of every formula nested in them. */
async function fetchIngredients(ids: string[]): Promise<IngredientRow[]> {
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

const nf = (digits: number) => new Intl.NumberFormat("cs-CZ", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const nf2 = nf(2);
const nf4 = nf(4);
const signed = (v: number, f: Intl.NumberFormat) => {
  const s = f.format(Math.abs(v));
  return (/[1-9]/.test(s) ? (v > 0 ? "+" : "−") : "") + s;
};
const fmtDate = (d: any) =>
  d ? new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—";

const STATUS: { key: DiffStatus; label: string; group: string; color: string }[] = [
  { key: "added", label: "added", group: "Added in B", color: "text-emerald-400" },
  { key: "removed", label: "removed", group: "Removed, only in A", color: "text-rose-400" },
  { key: "changed", label: "changed", group: "Changed share", color: "text-amber-400" },
  { key: "same", label: "same", group: "Same", color: "text-muted-foreground" },
];
const ROLES = ["top", "high", "middle", "bottom", "base"];
const SELECT = "h-10 w-full min-w-0 rounded-md border border-border bg-secondary px-2 text-sm";

function Mark({ side, className }: { side: "A" | "B"; className?: string }) {
  return (
    <span className={cn("inline-grid h-5 w-5 shrink-0 place-items-center rounded text-xs font-bold text-black",
      side === "A" ? "bg-neutral-400" : "bg-[hsl(183,55%,56%)]", className)}>{side}</span>
  );
}

function Bars({ a, b, max }: { a: number; b: number; max: number }) {
  return (
    <div className="grid gap-0.5 text-xs tabular-nums">
      {[a, b].map((v, i) => (
        <div key={i} className="grid grid-cols-[minmax(0,1fr)_4rem] items-center gap-2">
          <div className={cn("h-2 rounded-sm", i === 0 ? "bg-neutral-400" : "bg-[hsl(183,55%,56%)]")}
            style={{ width: `${max > 0 ? (v / max) * 100 : 0}%` }} />
          <span className="whitespace-nowrap text-right">{nf2.format(v)} %</span>
        </div>
      ))}
    </div>
  );
}

export function FormulaVersions({ formulaId, onBack, onOpenFormula }: {
  formulaId: string;
  onBack: () => void;
  onOpenFormula: (id: string) => void;
}) {
  const { data: formulas = [] } = useQuery<any[]>({ queryKey: ["/api/formulas"] });
  const { data: materials = [] } = useQuery<any[]>({ queryKey: ["/api/materials"] });
  const { data: dilutions = [] } = useQuery<any[]>({ queryKey: ["/api/dilutions"] });
  const { data: families = [] } = useQuery<any[]>({ queryKey: ["/api/olfactive-families"] });

  const [seriesId, setSeriesId] = useState(formulaId);
  const [view, setView] = useState<"tree" | "compare">("tree");
  const [focusId, setFocusId] = useState(formulaId);
  const parentOf = (id: string): string | null => {
    const p = formulas.find((f) => f.id === id)?.parentFormulaId;
    return p && formulas.some((f) => f.id === p) ? p : null;
  };
  // Opened on a version that has a parent: that pair is ready to compare.
  const [a, setA] = useState<string | null>(() => parentOf(formulaId) ?? formulaId);
  const [b, setB] = useState<string | null>(() => (parentOf(formulaId) ? formulaId : null));

  const family = useMemo(() => familyOf(seriesId, formulas), [seriesId, formulas]);
  const byId = useMemo(() => new Map<string, FormulaNode>(formulas.map((f) => [f.id, f])), [formulas]);
  const series = useMemo(() => {
    const count = new Map<string, number>();
    for (const f of formulas) {
      const r = rootIdOf(f.id, byId);
      count.set(r, (count.get(r) ?? 0) + 1);
    }
    const root = rootIdOf(seriesId, byId);
    return Array.from(count).filter(([id, n]) => n > 1 || id === root)
      .map(([id, n]) => ({ id, n, name: byId.get(id)?.name ?? "" }))
      .sort((x, y) => x.name.localeCompare(y.name));
  }, [formulas, byId, seriesId]);

  const ids = useMemo(
    () => Array.from(new Set([...family.map((f) => f.id), a, b].filter((x): x is string => !!x))).sort(),
    [family, a, b],
  );
  const { data: rows, error, isPlaceholderData } = useQuery<IngredientRow[]>({
    queryKey: ["formula-versions", ...ids],
    queryFn: () => fetchIngredients(ids),
    enabled: ids.length > 0,
    staleTime: 0,
    gcTime: 0,
    placeholderData: (prev) => prev,
  });

  const compositions = useMemo(() => {
    const out = new Map<string, Composition>();
    if (!rows) return out;
    const ingredientsByFormula = new Map<string, IngredientRow[]>();
    for (const r of rows) {
      const list = ingredientsByFormula.get(r.formulaId);
      if (list) list.push(r);
      else ingredientsByFormula.set(r.formulaId, [r]);
    }
    for (const id of ids) out.set(id, composeFormula(id, { ingredientsByFormula, materials, dilutions }));
    return out;
  }, [rows, ids, materials, dilutions]);

  const pick = (id: string) => {
    setFocusId(id);
    if (a === id) setA(null);
    else if (b === id) setB(null);
    else if (!a) setA(id);
    else if (!b) setB(id);
    else { setA(id); setB(null); }
  };
  const changeSeries = (id: string) => {
    const next = familyOf(id, formulas);
    const last = next[next.length - 1];
    const p = last && parentOf(last.id);
    setSeriesId(id);
    setFocusId(last?.id ?? id);
    setA(p || id);
    setB(p ? last.id : null);
    if (!p) setView("tree");
  };
  const compare = (x: string, y: string) => { setA(x); setB(y); setView("compare"); };

  const ready = !!rows && !(isPlaceholderData && [a, b].some((id) => id && !compositions.get(id)?.size));

  return (
    <div className="mx-auto h-full max-w-6xl overflow-y-auto p-4 md:p-6">
      <button onClick={onBack} className="mb-3 ml-10 flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground md:ml-0" data-testid="button-versions-back">
        <ArrowLeft size={16} /> Back to formula
      </button>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-xl font-semibold">Versions</h1>
        <label className="min-w-0 flex-1 text-xs text-muted-foreground sm:max-w-sm">
          Formula series
          <select className={cn(SELECT, "mt-1 text-foreground")} value={rootIdOf(seriesId, byId)} onChange={(e) => changeSeries(e.target.value)} data-testid="select-series">
            {series.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.n})</option>)}
          </select>
        </label>
        <div className="flex w-full gap-1 rounded-lg border border-border bg-card p-1 sm:w-auto">
          {(["tree", "compare"] as const).map((v) => (
            <button key={v} aria-pressed={view === v} disabled={v === "compare" && !(a && b)} onClick={() => setView(v)} data-testid={`tab-${v}`}
              className={cn("h-9 flex-1 whitespace-nowrap rounded-md px-4 text-sm disabled:opacity-40",
                view === v ? "bg-primary font-medium text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
              {v === "tree" ? "Version tree" : "Compare"}
            </button>
          ))}
        </div>
      </div>

      {error ? (
        <p className="text-sm text-destructive">Versions could not be loaded: {(error as Error).message}</p>
      ) : !ready ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : view === "compare" && a && b ? (
        <CompareView a={a} b={b} setA={setA} setB={setB} family={family} formulas={formulas} byId={byId}
          compositions={compositions} materials={materials} olfactive={families} />
      ) : (
        <TreeView family={family} byId={byId} compositions={compositions} a={a} b={b} focusId={focusId}
          onPick={pick} onCompare={compare} onOpenFormula={onOpenFormula} />
      )}
    </div>
  );
}

function TreeView({ family, byId, compositions, a, b, focusId, onPick, onCompare, onOpenFormula }: {
  family: FormulaNode[];
  byId: Map<string, FormulaNode>;
  compositions: Map<string, Composition>;
  a: string | null;
  b: string | null;
  focusId: string;
  onPick: (id: string) => void;
  onCompare: (a: string, b: string) => void;
  onOpenFormula: (id: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!box.current) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);
  const layout = useMemo(() => layoutTree(family, width), [family, width]);
  const at = layout.positions;
  const comp = (id: string): Composition => compositions.get(id) ?? new Map();
  const focus = byId.get(focusId);
  const focusParent = focus?.parentFormulaId ? byId.get(focus.parentFormulaId) : undefined;
  const note = focus?.changeNotes || focus?.versionGoal;

  return (
    <div>
      <p className="mb-3 text-sm text-muted-foreground">
        Click two versions to compare them. Numbers show the change from the previous version:{" "}
        <span className="whitespace-nowrap text-emerald-400">+ added</span>, <span className="whitespace-nowrap text-rose-400">− removed</span>,{" "}
        <span className="whitespace-nowrap text-amber-400">~ changed</span>.
      </p>
      <div className="sticky top-0 z-10 mb-4 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 rounded-lg border border-border bg-card p-3 shadow-lg sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
        {([["A", a], ["B", b]] as const).map(([side, id]) => (
          <div key={side} className="col-start-1 flex min-w-0 items-center gap-2 text-sm sm:col-start-auto">
            <Mark side={side} />
            {id ? <span className="min-w-0 break-words">{byId.get(id)?.name}</span> : <span className="text-muted-foreground">pick a version</span>}
          </div>
        ))}
        <Button className="col-start-2 row-span-2 row-start-1 sm:col-start-3 sm:row-span-1" size="sm" disabled={!a || !b}
          onClick={() => a && b && onCompare(a, b)} data-testid="button-compare">Compare</Button>
      </div>

      <div ref={box} className="relative" style={{ height: layout.height }}>
        {width > 0 && (
          <>
            <svg className="pointer-events-none absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
              {family.map((f) => {
                const to = at.get(f.id);
                const from = f.parentFormulaId ? at.get(f.parentFormulaId) : undefined;
                if (!to || !from) return null;
                const active = (a === f.parentFormulaId && b === f.id) || (b === f.parentFormulaId && a === f.id);
                const y = to.y + NODE_HEIGHT / 2;
                const y0 = from.y + NODE_HEIGHT / 2;
                const mid = (from.x + from.w + to.x) / 2;
                return (
                  <path key={f.id} fill="none" strokeWidth={2} stroke={active ? "hsl(183,55%,56%)" : "hsl(0,0%,30%)"}
                    d={layout.wide
                      ? `M${from.x + from.w} ${y0}C${mid} ${y0} ${mid} ${y} ${to.x} ${y}`
                      : `M${from.x + 9} ${from.y + NODE_HEIGHT}V${y}H${to.x}`} />
                );
              })}
            </svg>
            {family.map((f) => {
              const p = at.get(f.id);
              if (!p) return null;
              const side = a === f.id ? "A" : b === f.id ? "B" : null;
              const hasParent = !!f.parentFormulaId && at.has(f.parentFormulaId);
              const n = hasParent ? countStatuses(diffCompositions(comp(f.parentFormulaId!), comp(f.id))) : null;
              return (
                <button key={f.id} title={f.name} aria-pressed={!!side} onClick={() => onPick(f.id)} data-testid={`version-${f.id}`}
                  style={{ left: p.x, top: p.y, width: p.w, height: NODE_HEIGHT }}
                  className={cn("absolute flex flex-col justify-between rounded-lg border bg-card px-3 py-2 text-left hover:border-neutral-500",
                    side === "A" ? "border-neutral-400 ring-1 ring-neutral-400" : side === "B" ? "border-[hsl(183,55%,56%)] ring-1 ring-[hsl(183,55%,56%)]" : "border-border")}>
                  <span className={cn("line-clamp-2 pr-6 text-sm font-medium leading-tight", f.status === "archive" && "text-muted-foreground")}>{f.name}</span>
                  {side && <Mark side={side} className="absolute right-2 top-2" />}
                  <span className="flex gap-2 whitespace-nowrap text-xs tabular-nums text-muted-foreground">
                    <span>{fmtDate(f.createdAt)}</span>
                    {!n ? <span>first version</span> : n.added + n.removed + n.changed === 0 ? <span>no change</span> : (
                      <>
                        <span className="text-emerald-400">+{n.added}</span>
                        <span className="text-rose-400">−{n.removed}</span>
                        <span className="text-amber-400">~{n.changed}</span>
                      </>
                    )}
                  </span>
                </button>
              );
            })}
          </>
        )}
      </div>

      {focus && (
        <div className="mt-5 space-y-2 rounded-lg border border-border bg-card p-4 text-sm">
          <h2 className="font-semibold">{focus.name}</h2>
          <p className="text-muted-foreground">
            {focus.status || "active"}, {comp(focus.id).size} materials, {nf4.format(totalWeighed(comp(focus.id)))} g weighed
          </p>
          {note && <p className="max-w-prose whitespace-pre-wrap">{note}</p>}
          {family.length === 1 && <p className="text-muted-foreground">This formula has no other versions yet. Duplicate it to create one.</p>}
          <div className="flex flex-wrap gap-2 pt-1">
            {focusParent && (
              <Button size="sm" variant="outline" className="h-auto min-h-9 whitespace-normal text-left" onClick={() => onCompare(focusParent.id, focus.id)}
                data-testid="button-compare-parent">Compare with previous ({focusParent.name})</Button>
            )}
            <Button size="sm" variant="outline" onClick={() => onOpenFormula(focus.id)}>Open formula</Button>
          </div>
        </div>
      )}
    </div>
  );
}

function CompareView({ a, b, setA, setB, family, formulas, byId, compositions, materials, olfactive }: {
  a: string;
  b: string;
  setA: (id: string) => void;
  setB: (id: string) => void;
  family: FormulaNode[];
  formulas: FormulaNode[];
  byId: Map<string, FormulaNode>;
  compositions: Map<string, Composition>;
  materials: any[];
  olfactive: any[];
}) {
  const [onlyDiff, setOnlyDiff] = useState(false);
  const [rescale, setRescale] = useState(false);
  const [neat, setNeat] = useState(false);

  const ca: Composition = compositions.get(a) ?? new Map();
  const cb: Composition = compositions.get(b) ?? new Map();
  const ta = totalWeighed(ca);
  const tb = totalWeighed(cb);
  const factor = rescale && ta > 0 && tb > 0 ? ta / tb : 1;
  const rows = diffCompositions(ca, cb, neat ? "neat" : "weighed");
  const counts = countStatuses(rows);
  const max = Math.max(0, ...rows.flatMap((r) => [r.shareA, r.shareB]));

  // Pyramid leaves solvents out, so roles add up to 100 % of the aromatic part.
  const aromatic = rows.filter((r) => !r.item.solvent);
  const sumA = aromatic.reduce((s, r) => s + r.shareA, 0);
  const sumB = aromatic.reduce((s, r) => s + r.shareB, 0);
  const pyramid = ROLES.map((role) => {
    const of = aromatic.filter((r) => r.item.role === role);
    return {
      role,
      a: sumA > 0 ? (of.reduce((s, r) => s + r.shareA, 0) / sumA) * 100 : 0,
      b: sumB > 0 ? (of.reduce((s, r) => s + r.shareB, 0) / sumB) * 100 : 0,
    };
  });
  const pyramidMax = Math.max(0, ...pyramid.flatMap((p) => [p.a, p.b]));

  const materialOf = (r: DiffRow) => materials.find((m) => m.id === r.item.materialId);
  const nameOf = (r: DiffRow) => materialOf(r)?.name ?? (r.item.formulaId && byId.get(r.item.formulaId)?.name) ?? "Unknown";
  const dilutionOf = (r: DiffRow) => {
    const [x, y] = [r.a, r.b].map((i) => (i ? i.dilutionNames.slice().sort().join(" + ") || "undiluted" : null));
    if (x && y && x !== y) return `${x} → ${y}`;
    return (y ?? x) === "undiluted" ? "" : y ?? x ?? "";
  };
  const noRole = aromatic.filter((r) => !r.item.role || !ROLES.includes(r.item.role));

  const familyIds = new Set(family.map((f) => f.id));
  const others = formulas.filter((f) => !familyIds.has(f.id)).sort((x, y) => (x.name || "").localeCompare(y.name || ""));
  const option = (f: FormulaNode) => <option key={f.id} value={f.id}>{f.name} ({fmtDate(f.createdAt)})</option>;

  const side = (label: "A" | "B", id: string, set: (id: string) => void, c: Composition, total: number, scaled: boolean) => (
    <div className="min-w-0 space-y-2 rounded-lg border border-border bg-card p-3">
      <div className="flex items-center gap-2">
        <Mark side={label} />
        <select className={SELECT} value={id} onChange={(e) => set(e.target.value)} aria-label={`Version ${label}`} data-testid={`select-version-${label}`}>
          <optgroup label="This series">{family.map(option)}</optgroup>
          <optgroup label="Other formulas">{others.map(option)}</optgroup>
        </select>
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs tabular-nums">
        <span><span className="text-muted-foreground">{scaled ? "Weighed, rescaled" : "Weighed"}</span> {nf4.format(total)} g</span>
        <span><span className="text-muted-foreground">Concentration</span> {nf2.format(totalWeighed(c) > 0 ? (totalNeat(c) / totalWeighed(c)) * 100 : 0)} %</span>
        <span><span className="text-muted-foreground">Created</span> {fmtDate(byId.get(id)?.createdAt)}</span>
      </div>
    </div>
  );
  const cols = "lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1.9fr)_5.5rem_5.5rem_6rem_4.5rem]";

  return (
    <div>
      <div className="grid items-center gap-2 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
        {side("A", a, setA, ca, ta, false)}
        <Button size="sm" variant="outline" aria-label="Swap A and B" onClick={() => { setA(b); setB(a); }} data-testid="button-swap"><ArrowLeftRight size={16} /></Button>
        {side("B", b, setB, cb, tb * factor, factor !== 1)}
      </div>

      <div className="my-4 flex flex-wrap items-baseline gap-x-6 gap-y-1 text-sm" data-testid="diff-summary">
        {STATUS.map((s) => (
          <span key={s.key} className="flex items-baseline gap-1.5">
            <b className={cn("text-2xl leading-none", s.key === "same" ? "text-foreground" : s.color)}>{counts[s.key]}</b>{s.label}
          </span>
        ))}
        <span className="text-xs text-muted-foreground">A shift under {nf(1).format(SAME_LIMIT)} percentage points counts as same.</span>
      </div>

      <div className="mb-3 flex flex-wrap gap-x-6 gap-y-1 text-sm">
        {([["Differences only", onlyDiff, setOnlyDiff], ["Rescale B to the weight of A", rescale, setRescale], ["Shares of pure material", neat, setNeat]] as const).map(([label, value, set]) => (
          <label key={label} className="flex min-h-9 cursor-pointer items-center gap-2">
            <Checkbox checked={value} onCheckedChange={(v) => set(v === true)} /> {label}
          </label>
        ))}
      </div>

      <div className="overflow-hidden rounded-lg border border-border bg-card text-sm" data-testid="diff-table">
        <div className={cn("hidden gap-3 px-4 py-2 text-xs text-muted-foreground lg:grid", cols)}>
          <span>Material</span><span>Share of {neat ? "pure material" : "weighed mass"}, A above B</span>
          <span className="text-right">A, g</span><span className="text-right">B, g</span><span className="text-right">Difference, g</span><span className="text-right">% points</span>
        </div>
        {STATUS.filter((s) => !(onlyDiff && s.key === "same")).map((s) => {
          const list = rows.filter((r) => r.status === s.key);
          if (list.length === 0) return null;
          return (
            <div key={s.key}>
              <div className={cn("border-t border-border bg-secondary/40 px-4 py-2 font-medium", s.color)}>{s.group}</div>
              {list.map((r) => {
                const ga = r.a?.weighed ?? null;
                const gb = r.b ? r.b.weighed * factor : null;
                const fam = olfactive.find((f) => f.id === materialOf(r)?.olfactiveFamilyId);
                const cell = (label: string, text: string) => (
                  <div className="whitespace-nowrap tabular-nums lg:text-right"><span className="block text-xs text-muted-foreground lg:hidden">{label}</span>{text}</div>
                );
                return (
                  <div key={r.key} className={cn("grid grid-cols-3 items-center gap-x-3 gap-y-2 border-t border-border px-4 py-2.5", cols)}>
                    <div className="col-span-2 flex min-w-0 items-baseline gap-2 lg:col-span-1">
                      <span className="family-dot" style={{ background: fam?.color || "hsl(0,0%,45%)" }} />
                      <div className="min-w-0 break-words">
                        {nameOf(r)}
                        <div className="text-xs text-muted-foreground">{[dilutionOf(r), fam?.name].filter(Boolean).join(", ")}</div>
                      </div>
                    </div>
                    <div className={cn("text-right font-semibold tabular-nums lg:order-last", s.color)}>
                      {signed(r.delta, nf2)}<span className="block text-xs font-normal text-muted-foreground lg:hidden">% points</span>
                    </div>
                    <div className="col-span-3 lg:col-span-1"><Bars a={r.shareA} b={r.shareB} max={max} /></div>
                    {cell("A, g", ga === null ? "–" : nf4.format(ga))}
                    {cell("B, g", gb === null ? "–" : nf4.format(gb))}
                    {cell("Difference, g", signed((gb ?? 0) - (ga ?? 0), nf4))}
                  </div>
                );
              })}
            </div>
          );
        })}
        {rows.length === 0 ? (
          <p className="border-t border-border p-4 text-muted-foreground">Neither version has any ingredients.</p>
        ) : onlyDiff && counts.same === rows.length ? (
          <p className="border-t border-border p-4 text-muted-foreground">Both versions have the same composition.</p>
        ) : null}
      </div>

      {aromatic.length > 0 && (
        <div className="mt-5 space-y-3 rounded-lg border border-border bg-card p-4 text-sm">
          <h2 className="font-semibold">Pyramid</h2>
          {pyramid.map((p) => (
            <div key={p.role} className="grid grid-cols-[4rem_minmax(0,1fr)_4rem] items-center gap-3">
              <span className="capitalize">{p.role}</span>
              <Bars a={p.a} b={p.b} max={pyramidMax} />
              <b className="text-right tabular-nums">{signed(p.b - p.a, nf2)}</b>
            </div>
          ))}
          {noRole.length > 0 && <p className="text-xs text-muted-foreground">No pyramid role: {noRole.map(nameOf).join(", ")}.</p>}
        </div>
      )}
    </div>
  );
}
