import { analyzeRows, type RowInfo } from './analysis.ts';
import { freeTableName, type TableSource } from './defs.ts';
import type { Env } from './env.ts';
import { canonicalName, evaluate, NAME_SRC } from './expr.ts';
import type { SpecialPoint } from './special.ts';
import { keepNote, stripNote } from './statements.ts';
import { formatDecimal } from './view.ts';

/** A graph y = f(x), or an implicit curve f(x, y) = 0. Keep the original
 *  expression in the definition so its slider and function references survive. */
interface Rewrite {
  definition: string;
  plot: string;
}
interface CurveReference {
  name: string;
  graph: boolean;
  rewrite?: Rewrite;
}

const unary = new RegExp(`^(${NAME_SRC})\\s*\\(\\s*x\\s*\\)$`);
const binary = new RegExp(`^(${NAME_SRC})\\s*\\(\\s*x\\s*,\\s*y\\s*\\)$`);

function curveReference(
  text: string,
  graph: boolean,
  defs: Env,
  used: ReadonlySet<string>,
): CurveReference | undefined {
  const code = stripNote(text).trim();
  let body: string;
  if (graph) {
    const rhs = /^y\s*=\s*(.+)$/.exec(code)?.[1] ?? /^(.+?)\s*=\s*y$/.exec(code)?.[1];
    if (!rhs) return;
    body = rhs;
  } else {
    // Only split a single equality. More complex syntax can still snap
    // to the marker without guessing which parts of the row to rewrite.
    const [left, right, extra] = code.split('=').map(s => s.trim());
    if (!left || !right || extra !== undefined) return;
    body = right === '0' ? left : left === '0' ? right : `(${left}) - (${right})`;
  }
  const existing = (graph ? unary : binary).exec(body)?.[1];
  if (existing && defs.fns.get(canonicalName(existing))?.params.length === (graph ? 1 : 2))
    return { name: existing, graph };

  const name = ['f', 'g', 'h'].find(n => !used.has(n)) ?? freeTableName('f', used);
  const call = name + (graph ? '(x)' : '(x, y)');
  return {
    name,
    graph,
    rewrite: { definition: `${call} = ${body}`, plot: keepNote(text, graph ? `y = ${call}` : `${call} = 0`) },
  };
}

function markerExpression({ name, graph }: CurveReference, { kind, root }: NonNullable<SpecialPoint['source']>) {
  const bounds = root.range?.map(v => ', ' + formatDecimal(v, 17)).join('') ?? '';
  const at = (body: string) => `roots(${body}${bounds})[${root.index}]`;
  if (kind === 'y-intercept') return `(0, ${graph ? `${name}(0)` : at(`${name}(0, y)`)})`;
  if (kind === 'x-intercept') return `(${at(graph ? name : `${name}(x, 0)`)}, 0)`;
  const x = at(name + (kind === 'stationary' ? "'" : "''"));
  return `(${x}, ${name}(${x}))`;
}

/** Plan both ends together, giving two points from one curve the same
 *  definition. The caller can use coordinates for any unsupported marker. */
export function markerReferences<T extends Pick<RowInfo, 'text' | 'def' | 'geometry' | 'cls'>>(
  equations: readonly T[],
  markers: readonly { eq: T; pt: SpecialPoint }[],
  defs: Env,
  tables?: TableSource,
) {
  const expressions = new Map<SpecialPoint, string>();
  const rewrites = new Map<T, Rewrite>();
  const used = new Set(defs.names.keys());
  for (const { def } of equations) {
    if (def) used.add(def.name);
    if (def?.kind === 'fn') for (const p of def.params) used.add(p);
  }
  const curves = new Map<T, CurveReference>();
  const candidates = markers.flatMap(({ eq, pt }) => {
    const object = eq.cls?.object;
    if (!pt.source || eq.geometry || object?.kind !== 'curve') return [];
    const graph = object.form === 'graph';
    if ((!graph || pt.source.kind !== 'y-intercept') && defs.names.has('roots')) return [];
    const curve = curves.get(eq) ?? curveReference(eq.text, graph, defs, used);
    if (!curve) return [];
    curves.set(eq, curve);
    used.add(curve.name);
    return [{ eq, pt, text: markerExpression(curve, pt.source) }];
  });
  if (!candidates.length) return { expressions, rewrites };

  // A named field can still depend on x after f(0), and a numerical search
  // can miss a root. Check the proposed points against the markers before
  // rewriting any curve. Only definitions and affected plots are needed.
  const plots = new Map<T, number>();
  const trial: string[] = [];
  for (const eq of equations) {
    const rewrite = curves.get(eq)?.rewrite;
    if (rewrite) {
      trial.push(rewrite.definition);
      plots.set(eq, trial.length);
      trial.push(rewrite.plot);
    } else if (eq.def) trial.push(eq.text);
  }
  const { rows, constEnv } = analyzeRows([...trial, ...candidates.map(c => c.text)], { readouts: false, tables });
  const close = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * (1 + Math.abs(b));
  candidates.forEach(({ eq, pt, text }, i) => {
    const plot = plots.get(eq);
    if (plot !== undefined && (rows[plot - 1].error || rows[plot].error || rows[plot].cpu?.type !== 'implicit2d'))
      return;
    const { cpu, error } = rows[trial.length + i];
    if (error || cpu?.type !== 'point' || cpu.dim !== 2) return;
    try {
      if (!close(evaluate(cpu.coords[0], constEnv), pt.x) || !close(evaluate(cpu.coords[1], constEnv), pt.y)) return;
    } catch {
      return; // The rewritten coordinates depend on a missing value.
    }
    expressions.set(pt, text);
    const rewrite = curves.get(eq)?.rewrite;
    if (rewrite) rewrites.set(eq, rewrite);
  });
  return { expressions, rewrites };
}
