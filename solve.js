// diff-speed-01: a fast, byte-identical drop-in for makefun-diff 1.0.0.
//
// Own implementation, written from the rule stated in the competition kit
// (competition.yaml / RULES.txt) and in the house baseline's vendor
// header (baselines/makefun-diff/vendor/makefun-diff/index.js). It is not
// a wrapper of any public diff library: no jsdiff, no diff-fast, nothing
// else is imported or bundled.
//
// The rule, briefly: a text is cut after every "\n" (the only separator;
// "\r" is part of its line) and a last line with no "\n" is a line too.
// The edit script keeps the common prefix, then the common suffix of what
// is left; between them Myers's greedy search runs from the first lines,
// keeping on each diagonal the path reaching furthest into the old text,
// taking the deletion when a deletion and an insertion reach the same
// point, never moving past either text's end, pruning no edge diagonal,
// and following every run of equal lines as far as it goes; the first
// path to reach both ends is the script. The patch is
// "makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I", then per
// hunk "@ os ol ns nl" and one line per covered line ("=" kept, "-"
// deleted, "+" inserted); each change run lists deletions before
// insertions and shows up to 3 kept lines before and after it; two runs
// at most 6 kept lines apart share a hunk. A line ending its text with
// no newline is written with one and followed by a line "%". Identical
// texts are the first line alone.
//
// Speed over the baseline comes from the Myers search alone, and from
// nothing else: the baseline spends its time building one linked path
// object per diagonal per depth (millions of small objects, plus a
// garbage-collection pass over them). This version stores only integers:
// one Int32Array per depth holds that depth's furthest-x per diagonal
// (Vs[d][k + d], -1 when unreachable), each row allocated once at its
// exact size. The forward pass makes exactly the baseline's choices
// (same candidates, same deletion-on-tie rule, same edge guards, same
// first-hit order); the script is recovered by walking those rows back
// from the first (d, k) that reaches both ends, re-applying the same
// choice rule at each step. Lines are compared as strings, but only
// inside a snake (a few tens of thousands of comparisons per case);
// interning them first would cost far more than those comparisons save,
// so there is no interning step. The patch is built straight into one
// string array and joined once.

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** A text's lines, each with its "\n" (the last one without, when the text does not end in one). */
function tokenize(text) {
  const parts = text.split('\n');
  const lines = [];
  const last = parts.length - 1;
  for (let i = 0; i < last; i++) lines.push(parts[i] + '\n');
  if (parts[last] !== '') lines.push(parts[last]);
  return lines;
}

/**
 * The edit script of `a` into `b` (arrays of line strings) as [kind,
 * count] runs in order, kind 0 = keep, 1 = delete, 2 = insert.
 * Reproduces the baseline's search exactly: same candidates, same
 * deletion-on-tie rule, same edge guards, same first-hit order.
 */
function editRuns(a, b) {
  const n = a.length;
  const m = b.length;

  // V history: one Int32Array per depth, Vs[d][k + d] the furthest x on
  // diagonal k after d edits, -1 when unreachable. Rows are allocated
  // once at their exact size, so nothing is ever copied; the inner loop
  // hoists the current and previous rows, so each access is one deref.
  const Vs = [];
  let row = new Int32Array(1);

  // d = 0: the initial snake from (0, 0).
  let x = 0;
  const lim0 = n < m ? n : m;
  while (x < lim0 && a[x] === b[x]) x++;
  row[0] = x;
  Vs.push(row);
  if (x === n && x === m) return [];

  let D = -1;
  let K = 0;
  outer: for (let d = 1; d <= n + m; d++) {
    const prev = Vs[d - 1];
    row = new Int32Array(2 * d + 1);
    Vs.push(row);
    // Diagonal k at depth d-1 lives at prev[k + d - 1]. For the deletion
    // candidate (k-1) that is prev[k + d - 2]; for the insertion candidate
    // (k+1) it is prev[k + d]. Both advance by 2 as k does; the current
    // diagonal lives at row[k + d].
    for (let k = -d, ci = 0, iDown = -2, iRight = 0; k <= d; k += 2, ci += 2, iDown += 2, iRight += 2) {
      const vDown = k > -d ? prev[iDown] : -1;
      const vRight = k < d ? prev[iRight] : -1;
      // Same edge guards as the baseline: a deletion needs one more old
      // line to consume, an insertion one more new line.
      const canRemove = vDown >= 0 && vDown < n;
      const canAdd = vRight >= 0 && vRight - (k + 1) < m;
      if (!canRemove && !canAdd) {
        row[ci] = -1;
        continue;
      }
      // Same choice: furthest into the old text, deletion on a tie.
      const byDel = canRemove ? vDown : -2;
      const byIns = canAdd ? vRight - 1 : -2;
      let xx = byDel >= byIns ? vDown + 1 : vRight;
      if (xx === n && xx - k === m) {
        D = d;
        K = k;
        break outer;
      }
      // The snake: y = xx - k, so y < m is xx < m + k, and one limit
      // covers both ends.
      const lim = m + k < n ? m + k : n;
      while (xx < lim && a[xx] === b[xx - k]) xx++;
      row[ci] = xx;
      if (xx === n && xx - k === m) {
        D = d;
        K = k;
        break outer;
      }
    }
  }
  if (D < 0) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Backtrack from (D, K), re-applying the forward choice rule at each
  // step. Segments are collected last-first, then reversed and merged.
  const segs = [];
  let d = D;
  let k = K;
  x = n; // the endpoint's old position at (D, K)
  while (d > 0) {
    const prev = Vs[d - 1];
    const vDown = k > -d ? prev[k + d - 2] : -1;
    const vRight = k < d ? prev[k + d] : -1;
    const canRemove = vDown >= 0 && vDown < n;
    const canAdd = vRight >= 0 && vRight - (k + 1) < m;
    const byDel = canRemove ? vDown : -2;
    const byIns = canAdd ? vRight - 1 : -2;
    let xMove;
    let kind;
    let xPrev;
    if (byDel >= byIns) {
      xMove = vDown + 1;
      kind = DELETE;
      xPrev = vDown;
      k = k - 1;
    } else {
      xMove = vRight;
      kind = INSERT;
      xPrev = vRight;
      k = k + 1;
    }
    const snake = x - xMove;
    if (snake > 0) segs.push([KEEP, snake]);
    segs.push([kind, 1]);
    x = xPrev;
    d--;
  }
  const x0 = Vs[0][0];
  if (x0 > 0) segs.push([KEEP, x0]);

  const runs = [];
  for (let i = segs.length - 1; i >= 0; i--) {
    const s = segs[i];
    const lastRun = runs.length ? runs[runs.length - 1] : null;
    if (lastRun && lastRun[0] === s[0]) lastRun[1] += s[1];
    else runs.push([s[0], s[1]]);
  }
  return runs;
}

/** makefun-diff 1.0.0's answer for one case's input: its patch string. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const a = tokenize(input.old);
  const b = tokenize(input.new);
  const n = a.length;
  const m = b.length;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;

  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  const mid = editRuns(a.slice(prefix, n - suffix), b.slice(prefix, m - suffix));
  for (let i = 0; i < mid.length; i++) runs.push(mid[i]);
  if (suffix > 0) runs.push([KEEP, suffix]);

  // The change runs: each a stretch of deletions and insertions between
  // two kept lines, at old line o and new line p.
  const chO = [];
  const chP = [];
  const chD = [];
  const chI = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (let i = 0; i < runs.length; i++) {
    const kind = runs[i][0];
    const count = runs[i][1];
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    const ci = chO.length - 1;
    if (ci < 0 || chO[ci] + chD[ci] !== o || chP[ci] + chI[ci] !== p) {
      chO.push(o);
      chP.push(p);
      chD.push(0);
      chI.push(0);
    }
    const j = chO.length - 1;
    if (kind === DELETE) {
      chD[j] += count;
      o += count;
      deleted += count;
    } else {
      chI[j] += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 2 * 3 kept lines apart share one.
  const hunks = [];
  for (let ci = 0; ci < chO.length; ci++) {
    const h = hunks.length ? hunks[hunks.length - 1] : null;
    const prev = h ? h[h.length - 1] : -1;
    if (prev >= 0 && chO[ci] - (chO[prev] + chD[prev]) <= 6) h.push(ci);
    else hunks.push([ci]);
  }

  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (let hi = 0; hi < hunks.length; hi++) {
    const h = hunks[hi];
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, chO[first] - 3);
    const newStart = chP[first] - (chO[first] - oldStart);
    const after = Math.min(3, n - (chO[last] + chD[last]));
    const oldEnd = chO[last] + chD[last] + after;
    const newEnd = chP[last] + chI[last] + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (let t = 0; t < h.length; t++) {
      const ci = h[t];
      for (; at < chO[ci]; at++) {
        const line = a[at];
        out.push(line.charCodeAt(line.length - 1) === 10 ? '=' + line : '=' + line + '\n%\n');
      }
      for (let i = 0; i < chD[ci]; i++) {
        const line = a[chO[ci] + i];
        out.push(line.charCodeAt(line.length - 1) === 10 ? '-' + line : '-' + line + '\n%\n');
      }
      for (let i = 0; i < chI[ci]; i++) {
        const line = b[chP[ci] + i];
        out.push(line.charCodeAt(line.length - 1) === 10 ? '+' + line : '+' + line + '\n%\n');
      }
      at = chO[ci] + chD[ci];
    }
    for (; at < oldEnd; at++) {
      const line = a[at];
      out.push(line.charCodeAt(line.length - 1) === 10 ? '=' + line : '=' + line + '\n%\n');
    }
  }
  return out.join('');
}
