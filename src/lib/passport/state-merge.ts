import type { KpassStateBundle } from "./kpass-state";

/**
 * Three-way merge of two kpass logins that both started from `base`.
 *
 * Two kpass calls for the same user can run at once on different servers (a
 * double tap, two tabs). Each one saves the whole login folder, so without a
 * merge the last save wins and the other call's new files are lost, such as
 * the private key of a session the user then approves. Here every file either
 * side changed is kept; when both changed the same JSON file, their keys are
 * merged, and on a true clash "ours" (the newer save) wins.
 */
export function mergeKpassState(
  base: KpassStateBundle,
  ours: KpassStateBundle,
  theirs: KpassStateBundle,
): KpassStateBundle {
  const files: Record<string, string> = {};
  const names = new Set([...Object.keys(base.files), ...Object.keys(ours.files), ...Object.keys(theirs.files)]);
  for (const name of names) {
    const b = base.files[name];
    const o = ours.files[name];
    const t = theirs.files[name];
    let pick: string | undefined;
    if (o === t) pick = o;
    else if (o === b) pick = t; // only they changed it
    else if (t === b) pick = o; // only we changed it
    else if (o !== undefined && t !== undefined) pick = mergeFile(b, o, t);
    else pick = o ?? t; // one side deleted, the other changed: keep the change
    if (pick !== undefined) files[name] = pick;
  }
  return { v: 1, files };
}

function parseJson(b64: string | undefined): unknown {
  if (b64 === undefined) return undefined;
  try {
    return JSON.parse(Buffer.from(b64, "base64").toString("utf8"));
  } catch {
    return Symbol.for("not-json");
  }
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function mergeFile(b: string | undefined, o: string, t: string): string {
  const bj = parseJson(b);
  const oj = parseJson(o);
  const tj = parseJson(t);
  if (!isObj(oj) || !isObj(tj)) return o;
  const merged = mergeObj(isObj(bj) ? bj : {}, oj, tj);
  return Buffer.from(JSON.stringify(merged, null, 2)).toString("base64");
}

function same(a: unknown, b: unknown) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function mergeObj(
  b: Record<string, unknown>,
  o: Record<string, unknown>,
  t: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of new Set([...Object.keys(b), ...Object.keys(o), ...Object.keys(t)])) {
    const [bv, ov, tv] = [b[k], o[k], t[k]];
    let v: unknown;
    if (same(ov, tv)) v = ov;
    else if (same(ov, bv)) v = tv;
    else if (same(tv, bv)) v = ov;
    else if (isObj(ov) && isObj(tv)) v = mergeObj(isObj(bv) ? bv : {}, ov, tv);
    else if (Array.isArray(ov) && Array.isArray(tv)) {
      // Lists (e.g. of sessions): keep every entry either side has.
      const seen = new Set<string>();
      v = [...ov, ...tv].filter((x) => {
        const key = JSON.stringify(x);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    } else v = ov !== undefined ? ov : tv;
    if (v !== undefined) out[k] = v;
  }
  return out;
}
