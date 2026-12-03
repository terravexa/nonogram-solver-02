// Nonogram solver v2 — original implementation.
// Reads /input/<id>/puzzle.txt for i001..i010 and writes /output/<id>/solution.txt.
// Method: exact line solving by prefix/suffix placement DP (with the two
// scratch-reuse fixes that make it match the kit reference line solver
// exactly), constraint propagation over rows and columns, full probing
// (every unknown cell tried both ways; a contradicting value is ruled out
// and the cells both trials agree on are set), then depth-first search
// branching on a single cell of the most constrained line, probing at
// every node. Work is budgeted by trial propagations and search nodes
// (never by the wall clock), so two executions are byte-identical.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Cell states: 0 = unknown, 1 = filled, 2 = empty.
const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// Deterministic budgets per puzzle, keyed by the longer side. The strong
// inference (probing) collapses the small and medium puzzles, so they get
// a generous budget; the large ones get a bounded lottery ticket so the
// whole set stays far inside the 60 s wall (a timed-out run scores
// nothing on any puzzle).
function budgets(longSide) {
  if (longSide <= 30) return { probeWork: 60000, dfsWork: 300000, dfsNodes: 50000 };
  if (longSide <= 50) return { probeWork: 60000, dfsWork: 300000, dfsNodes: 50000 };
  return { probeWork: 30000, dfsWork: 10000, dfsNodes: 30 };
}

// ---------------------------------------------------------------------------
// Puzzle parsing
// ---------------------------------------------------------------------------
export function parsePuzzle(text) {
  const raw = text.split('\n');
  const [w, h] = raw[0].trim().split(/\s+/).map(Number);
  const clues = [];
  for (let i = 1; i < raw.length && clues.length < h + w; i++) {
    const line = raw[i].trim();
    if (line === '' || line === '0') {
      clues.push([]);
    } else {
      clues.push(line.split(/\s+/).map(Number));
    }
  }
  while (clues.length < h + w) clues.push([]);
  return { w, h, rowClues: clues.slice(0, h), colClues: clues.slice(h, h + w) };
}

// Scratch buffers reused across line solves so propagation does not allocate
// on every call. One Scratch is shared by a Puzzle; solveLine never runs
// re-entrantly, so sharing is safe.
export class Scratch {
  constructor(maxN, maxM) {
    this.pref = new Uint8Array((maxM + 1) * (maxN + 1));
    this.suff = new Uint8Array((maxM + 1) * (maxN + 1));
    this.fillOk = new Uint16Array(maxN + 1);
    this.canEmpty = new Uint8Array(maxN);
    this.canFill = new Uint8Array(maxN);
    this.diff = new Int16Array(maxN + 1);
  }
}

// ---------------------------------------------------------------------------
// Line solving. `line` is a Uint8Array of length n with UNKNOWN/FILLED/EMPTY.
// Returns false on contradiction, otherwise applies every forced deduction
// (a cell forced in all consistent placements) and returns true.
// `changed` is filled with the indices whose value this call set.
// ---------------------------------------------------------------------------
// Dev-only call counter (reported on stderr when NONO_DEBUG is set).
let solveLineCalls = 0;
export function getSolveLineCalls() { return solveLineCalls; }

export function solveLine(clues, line, n, changed, sc) {
  solveLineCalls++;
  const m = clues.length;
  // Fast path: a line with no unknowns only needs a cheap consistency check.
  let hasUnknown = false;
  for (let i = 0; i < n; i++) if (line[i] === UNKNOWN) { hasUnknown = true; break; }
  if (!hasUnknown) return lineMatches(clues, line, n);
  const stride = n + 1;
  // pref[k][i]: first k blocks fit inside cells [0, i).
  // suff[k][i]: blocks k..m-1 fit inside cells [i, n).
  const pref = sc.pref;
  const suff = sc.suff;
  // Prefix sums of "cell may be filled" for O(1) block-range checks.
  const fillOk = sc.fillOk;
  for (let i = 0; i < n; i++) fillOk[i + 1] = fillOk[i] + (line[i] !== EMPTY ? 1 : 0);

  pref[0] = 1;
  for (let i = 1; i <= n; i++) pref[i] = pref[i - 1] && line[i - 1] !== FILLED ? 1 : 0;
  for (let k = 1; k <= m; k++) {
    const base = k * stride;
    const prev = (k - 1) * stride;
    const len = clues[k - 1];
    // pref[k][0] = 0: k blocks cannot fit in zero cells. The scratch is
    // reused across lines, so this slot must be written, never assumed 0.
    pref[base] = 0;
    for (let i = 1; i <= n; i++) {
      let ok = pref[base + i - 1] && line[i - 1] !== FILLED ? 1 : 0;
      if (!ok) {
        const s = i - len;
        if (s >= 0 && fillOk[i] - fillOk[s] === len) {
          if (s === 0) {
            ok = k === 1 ? 1 : 0;
          } else {
            ok = pref[prev + s - 1] && line[s - 1] !== FILLED ? 1 : 0;
          }
        }
      }
      pref[base + i] = ok;
    }
  }

  suff[m * stride + n] = 1;
  for (let i = n - 1; i >= 0; i--) {
    suff[m * stride + i] = suff[m * stride + i + 1] && line[i] !== FILLED ? 1 : 0;
  }
  for (let k = m - 1; k >= 0; k--) {
    const base = k * stride;
    const next = (k + 1) * stride;
    const len = clues[k];
    // suff[k][n] = 0: remaining blocks cannot fit in zero cells. It is
    // read by the first step of the downward loop below, so it must be
    // written before the loop, not after it.
    suff[base + n] = 0;
    for (let i = n - 1; i >= 0; i--) {
      let ok = line[i] !== FILLED && suff[base + i + 1] ? 1 : 0;
      if (!ok) {
        const e = i + len;
        if (e <= n && fillOk[e] - fillOk[i] === len) {
          if (e === n) {
            ok = suff[next + n];
          } else {
            ok = line[e] !== FILLED && suff[next + e + 1] ? 1 : 0;
          }
        }
      }
      suff[base + i] = ok;
    }
  }

  if (!pref[m * stride + n]) return false;

  // canEmpty[p]: some k with first k blocks before p and the rest after p.
  // canFill[p]: some block k placed at a start s covering p.
  const canEmpty = sc.canEmpty;
  const canFill = sc.canFill;
  canEmpty.fill(0, 0, n);
  canFill.fill(0, 0, n);
  for (let k = 0; k <= m; k++) {
    const pbase = k * stride;
    const sbase = k * stride;
    for (let p = 0; p < n; p++) {
      if (pref[pbase + p] && suff[sbase + p + 1]) canEmpty[p] = 1;
    }
  }
  const diff = sc.diff;
  diff.fill(0, 0, n + 1);
  for (let k = 0; k < m; k++) {
    const len = clues[k];
    const pbase = k * stride;
    const sbase = (k + 1) * stride;
    for (let s = 0; s + len <= n; s++) {
      const e = s + len;
      if (fillOk[e] - fillOk[s] !== len) continue;
      let before;
      if (s === 0) before = k === 0;
      else before = pref[pbase + s - 1] && line[s - 1] !== FILLED;
      if (!before) continue;
      let after;
      if (e === n) after = suff[sbase + n] === 1;
      else after = line[e] !== FILLED && suff[sbase + e + 1] === 1;
      if (!after) continue;
      diff[s]++;
      diff[e]--;
    }
  }
  let run = 0;
  for (let p = 0; p < n; p++) {
    run += diff[p];
    if (run > 0) canFill[p] = 1;
  }

  for (let p = 0; p < n; p++) {
    if (!canEmpty[p] && !canFill[p]) return false;
    if (line[p] === UNKNOWN) {
      if (!canEmpty[p]) {
        line[p] = FILLED;
        changed.push(p);
      } else if (!canFill[p]) {
        line[p] = EMPTY;
        changed.push(p);
      }
    } else if (line[p] === FILLED && !canFill[p]) {
      return false;
    } else if (line[p] === EMPTY && !canEmpty[p]) {
      return false;
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// Solver state: one puzzle.
// ---------------------------------------------------------------------------
export class Puzzle {
  constructor(w, h, rowClues, colClues, scratch) {
    this.w = w;
    this.h = h;
    this.rowClues = rowClues;
    this.colClues = colClues;
    this.grid = new Uint8Array(w * h); // 0 unknown, 1 filled, 2 empty
    this.lineBuf = new Uint8Array(Math.max(w, h));
    if (scratch) {
      this.scratch = scratch;
    } else {
      let maxM = 0;
      for (const cl of [...rowClues, ...colClues]) if (cl.length > maxM) maxM = cl.length;
      this.scratch = new Scratch(Math.max(w, h), maxM);
    }
  }

  rowLine(r) {
    const line = this.lineBuf.subarray(0, this.w);
    line.set(this.grid.subarray(r * this.w, r * this.w + this.w));
    return line;
  }

  colLine(c) {
    const line = this.lineBuf.subarray(0, this.h);
    for (let r = 0; r < this.h; r++) line[r] = this.grid[r * this.w + c];
    return line;
  }

  writeRow(r, line, changed) {
    for (const p of changed) this.grid[r * this.w + p] = line[p];
  }

  writeCol(c, line, changed) {
    for (const p of changed) this.grid[p * this.w + c] = line[p];
  }

  // Propagate from an initial dirty set. dirty is an array of line ids:
  // 0..h-1 rows, h..h+w-1 columns. Returns false on contradiction.
  propagate(dirty) {
    const rowDirty = new Uint8Array(this.h);
    const colDirty = new Uint8Array(this.w);
    const stack = [];
    const pushRow = (r) => { if (!rowDirty[r]) { rowDirty[r] = 1; stack.push(r); } };
    const pushCol = (c) => { if (!colDirty[c]) { colDirty[c] = 1; stack.push(this.h + c); } };
    for (const id of dirty) {
      if (id < this.h) pushRow(id);
      else pushCol(id - this.h);
    }
    const changed = [];
    while (stack.length) {
      const id = stack.pop();
      changed.length = 0;
      if (id < this.h) {
        const line = this.rowLine(id);
        rowDirty[id] = 0;
        if (!solveLine(this.rowClues[id], line, this.w, changed, this.scratch)) return false;
        this.writeRow(id, line, changed);
        for (const p of changed) pushCol(p);
      } else {
        const c = id - this.h;
        const line = this.colLine(c);
        colDirty[c] = 0;
        if (!solveLine(this.colClues[c], line, this.h, changed, this.scratch)) return false;
        this.writeCol(c, line, changed);
        for (const p of changed) pushRow(p);
      }
    }
    return true;
  }

  isComplete() {
    for (let i = 0; i < this.grid.length; i++) if (this.grid[i] === UNKNOWN) return false;
    return true;
  }

  verify() {
    for (let r = 0; r < this.h; r++) {
      if (!lineMatches(this.rowClues[r], this.grid.subarray(r * this.w, r * this.w + this.w), this.w)) return false;
    }
    const col = new Uint8Array(this.h);
    for (let c = 0; c < this.w; c++) {
      for (let r = 0; r < this.h; r++) col[r] = this.grid[r * this.w + c];
      if (!lineMatches(this.colClues[c], col, this.h)) return false;
    }
    return true;
  }

  clone() {
    const p = new Puzzle(this.w, this.h, this.rowClues, this.colClues, this.scratch);
    p.grid.set(this.grid);
    return p;
  }
}

function lineMatches(clues, line, n) {
  let k = 0;
  let i = 0;
  while (i < n) {
    if (line[i] === FILLED) {
      let len = 0;
      while (i < n && line[i] === FILLED) { len++; i++; }
      if (k >= clues.length || clues[k] !== len) return false;
      k++;
    } else {
      i++;
    }
  }
  return k === clues.length;
}

function allLines(puz) {
  const ids = [];
  for (let r = 0; r < puz.h; r++) ids.push(r);
  for (let c = 0; c < puz.w; c++) ids.push(puz.h + c);
  return ids;
}

// ---------------------------------------------------------------------------
// Full probing: line solving, then every unknown cell tried filled and
// empty. A value that contradicts is ruled out (the other trial's whole
// grid is adopted); the cells both trials agree on are set. Repeats until
// a full pass moves nothing. Returns 'solved', 'stuck' or 'contradiction'.
// `budget.work` counts trial propagations and bounds the total probing work.
// ---------------------------------------------------------------------------
export function probe(puz, budget) {
  const { w, h } = puz;
  const all = allLines(puz);
  if (!puz.propagate(all)) return 'contradiction';
  for (let round = 0; round < 100; round++) {
    let moved = false;
    for (let idx = 0; idx < w * h; idx++) {
      if (puz.grid[idx] !== UNKNOWN) continue;
      if (budget.work <= 0) return 'stuck';
      const r = (idx / w) | 0;
      const c = idx % w;
      const t1 = puz.clone();
      t1.grid[idx] = FILLED;
      budget.work--;
      const okF = t1.propagate([r, h + c]);
      const t2 = puz.clone();
      t2.grid[idx] = EMPTY;
      budget.work--;
      const okE = t2.propagate([r, h + c]);
      if (!okF && !okE) return 'contradiction';
      if (!okF) {
        puz.grid.set(t2.grid);
        if (puz.isComplete()) return puz.verify() ? 'solved' : 'contradiction';
        moved = true;
        continue;
      }
      if (!okE) {
        puz.grid.set(t1.grid);
        if (puz.isComplete()) return puz.verify() ? 'solved' : 'contradiction';
        moved = true;
        continue;
      }
      let changed = false;
      for (let i = 0; i < w * h; i++) {
        if (puz.grid[i] === UNKNOWN && t1.grid[i] !== UNKNOWN && t1.grid[i] === t2.grid[i]) {
          puz.grid[i] = t1.grid[i];
          changed = true;
        }
      }
      if (changed) {
        moved = true;
        if (!puz.propagate(all)) return 'contradiction';
        if (puz.isComplete()) return puz.verify() ? 'solved' : 'contradiction';
      }
    }
    if (!moved) return 'stuck';
  }
  return 'stuck';
}

// The unknown cell to branch on: the first unknown cell of the line with
// the fewest unknown cells.
function branchCell(puz) {
  const { w, h } = puz;
  let best = -1;
  let bestCount = Infinity;
  for (let y = 0; y < h; y++) {
    let n = 0;
    let first = -1;
    for (let x = 0; x < w; x++) if (puz.grid[y * w + x] === UNKNOWN) {
      n++;
      if (first < 0) first = y * w + x;
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  for (let x = 0; x < w; x++) {
    let n = 0;
    let first = -1;
    for (let y = 0; y < h; y++) if (puz.grid[y * w + x] === UNKNOWN) {
      n++;
      if (first < 0) first = y * w + x;
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  return best;
}

// Depth-first search (iterative, explicit stack) branching on a single
// cell, probing each child when it is created. The root puzzle passed in
// must already be probed to a fixpoint by the caller. Returns a solved
// Puzzle or null. budget: {work, nodes} — both spent deterministically,
// never by clock.
export function search(puz, budget) {
  const stack = [puz];
  while (stack.length) {
    if (budget.work <= 0 || budget.nodes <= 0) return null;
    const cur = stack.pop();
    if (cur.isComplete()) {
      if (cur.verify()) return cur;
      continue;
    }
    if (budget.nodes <= 0 || budget.work <= 0) return null;
    budget.nodes--;
    const cell = branchCell(cur);
    if (cell < 0) continue;
    // Push EMPTY first so FILLED is tried first (planted density ~0.5).
    for (const v of [EMPTY, FILLED]) {
      const child = cur.clone();
      child.grid[cell] = v;
      const st = probe(child, budget);
      if (st === 'solved') return child;
      if (st === 'contradiction') continue;
      stack.push(child);
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------
function solvePuzzle(puz) {
  const b = budgets(Math.max(puz.w, puz.h));
  const rootBudget = { work: b.probeWork };
  const st = probe(puz, rootBudget);
  const probeWorkUsed = b.probeWork - rootBudget.work;
  if (st === 'solved') {
    return { grid: puz.grid, solved: true, workUsed: probeWorkUsed, nodesUsed: 0 };
  }
  if (st === 'contradiction') {
    return { grid: puz.grid, solved: false, workUsed: probeWorkUsed, nodesUsed: 0 };
  }
  const dfsBudget = { work: b.dfsWork, nodes: b.dfsNodes };
  const solved = search(puz, dfsBudget);
  return {
    grid: solved ? solved.grid : puz.grid,
    solved: !!solved,
    workUsed: probeWorkUsed + (b.dfsWork - dfsBudget.work),
    nodesUsed: b.dfsNodes - dfsBudget.nodes,
  };
}

function main() {
  const debug = !!process.env.NONO_DEBUG;
  const ids = readdirSync(INPUT_DIR).sort();
  for (const id of ids) {
    const text = readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8');
    const { w, h, rowClues, colClues } = parsePuzzle(text);
    const puz = new Puzzle(w, h, rowClues, colClues);
    const { grid, solved, workUsed, nodesUsed } = solvePuzzle(puz);
    if (debug) console.error(`${id} ${w}x${h} solved=${solved} work=${workUsed} nodes=${nodesUsed} solveLineCalls=${solveLineCalls}`);
    const rows = [];
    for (let r = 0; r < h; r++) {
      let s = '';
      for (let c = 0; c < w; c++) s += grid[r * w + c] === FILLED ? '#' : '.';
      rows.push(s);
    }
    mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
    writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), rows.join('\n') + '\n');
  }
}

// Only run as a program, not when imported by a dev test.
if (process.argv[1] && import.meta.url === 'file://' + process.argv[1]) main();
