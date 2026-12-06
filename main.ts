// Rubik's Cube solver for make.fun rubiks-cube-solver-01-run-20261206.
// Kociemba two-phase search, written from scratch: cubie model, coordinate
// move tables and pruning tables are all computed here at startup, the
// search is budgeted by node count only (never by the wall clock), so two
// runs on the same set write identical bytes. Node 22, no dependencies.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---- Cube model -----------------------------------------------------------
// Faces U R F D L B. A move number is face*3 + power (0 quarter turn,
// 1 half turn, 2 counter-quarter). Corners URF UFL ULB UBR DFR DLF DBL DRB,
// edges UR UF UL UB DR DF DL DB FR FL BL BR. The six quarter turns below
// are the competition's stated move semantics.
const FACES = 'URFDLB';
const MOVE_NAMES: string[] = [];
for (const f of FACES) MOVE_NAMES.push(f, f + '2', f + "'");
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of each face

const BASIC_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const BASIC_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const BASIC_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const BASIC_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// A cube as four plain arrays (lengths 8, 8, 12, 12).
type CubeT = { cp: number[]; co: number[]; ep: number[]; eo: number[] };
function solvedCube(): CubeT {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}
function cloneCube(c: CubeT): CubeT {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}
// Scratch arrays for turnFace: the search calls it millions of times, so
// it reuses these instead of allocating four arrays per turn.
const TMP_CP = new Array<number>(8);
const TMP_CO = new Array<number>(8);
const TMP_EP = new Array<number>(12);
const TMP_EO = new Array<number>(12);
// Apply one quarter turn of `face` in place.
function turnFace(c: CubeT, face: number): void {
  const cp = BASIC_CP[face], co = BASIC_CO[face], ep = BASIC_EP[face], eo = BASIC_EO[face];
  for (let to = 0; to < 8; to++) {
    const from = cp[to];
    TMP_CP[to] = c.cp[from];
    TMP_CO[to] = (c.co[from] + co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = ep[to];
    TMP_EP[to] = c.ep[from];
    TMP_EO[to] = (c.eo[from] + eo[to]) % 2;
  }
  for (let i = 0; i < 8; i++) { c.cp[i] = TMP_CP[i]; c.co[i] = TMP_CO[i]; }
  for (let i = 0; i < 12; i++) { c.ep[i] = TMP_EP[i]; c.eo[i] = TMP_EO[i]; }
}
// Apply move number m (face*3 + power) in place.
function applyMove(c: CubeT, m: number): void {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) turnFace(c, face);
}
function applyMoves(c: CubeT, moves: number[]): void {
  for (const m of moves) applyMove(c, m);
}

// ---- Coordinates ----------------------------------------------------------
// Binomial coefficients C[n][k] for n <= 12.
const CNK: number[][] = [];
for (let n = 0; n <= 12; n++) {
  CNK.push(new Array<number>(13).fill(0));
  for (let k = 0; k <= n; k++) CNK[n][k] = k === 0 || k === n ? 1 : CNK[n - 1][k - 1] + CNK[n - 1][k];
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
// Lehmer code of a permutation (values 0..n-1) -> 0..n!-1.
function permIndex(p: number[]): number {
  let idx = 0;
  for (let i = 0; i < p.length; i++) {
    let smaller = 0;
    for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) smaller++;
    idx += smaller * FACT[p.length - 1 - i];
  }
  return idx;
}
function permFromIndex(idx: number, n: number, out: number[]): void {
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    idx -= q * f;
    out[i] = avail.splice(q, 1)[0];
  }
}
const POW3 = [1, 3, 9, 27, 81, 243, 729];
function twistOf(co: number[]): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t += co[i] * POW3[6 - i];
  return t;
}
function twistToCo(t: number, co: number[]): void {
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = t % 3;
    sum += co[i];
    t = (t / 3) | 0;
  }
  co[7] = (3 - (sum % 3)) % 3;
}
function flipOf(eo: number[]): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}
function flipToEo(f: number, eo: number[]): void {
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    eo[i] = f & 1;
    sum += eo[i];
    f >>= 1;
  }
  eo[11] = sum % 2;
}
// UD-slice coordinate: combinatorial index of the 4 positions holding the
// slice edges FR FL BL BR (8..11). Positions p0<p1<p2<p3 give
// C(p0,1)+C(p1,2)+C(p2,3)+C(p3,4), range 0..494; the coordinate is
// 494 minus that sum, so 0 is the solved state (slice edges in the middle
// layer, positions 8..11).
function sliceOf(ep: number[]): number {
  const pos: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return 494 - (CNK[pos[0]][1] + CNK[pos[1]][2] + CNK[pos[2]][3] + CNK[pos[3]][4]);
}
function sliceToPositions(s: number, pos: number[]): void {
  let raw = 494 - s;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (CNK[p + 1][k] <= raw) p++;
    pos[k - 1] = p;
    raw -= CNK[p][k];
  }
}
// Corner permutation 0..40319.
function cpIndex(cp: number[]): number { return permIndex(cp); }
function cpFromIndex(idx: number, cp: number[]): void { permFromIndex(idx, 8, cp); }
// Permutation of the 8 non-slice edges (0..7) in their positions, 0..40319.
function ep8Index(ep: number[]): number {
  const seq: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] < 8) seq.push(ep[i]);
  return permIndex(seq);
}
// Permutation of the 4 slice edges within the slice positions, 0..23.
function spIndex(ep: number[]): number {
  const seq: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) seq.push(ep[i] - 8);
  return permIndex(seq);
}

// ---- Facelet parsing ------------------------------------------------------
// Kociemba facelet order U,R,F,D,L,B, nine facelets each, read row by row.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
function faceletIndex(face: string, n: number): number {
  return 9 * FACES.indexOf(face) + n - 1;
}
// Recompute the two tables above from face names (kept explicit above for
// speed; this check runs once at startup and guards against a typo).
function buildFaceletTables(): void {
  const cf: number[][] = [
    [['U', 9], ['R', 1], ['F', 3]], [['U', 7], ['F', 1], ['L', 3]],
    [['U', 1], ['L', 1], ['B', 3]], [['U', 3], ['B', 1], ['R', 3]],
    [['D', 3], ['F', 9], ['R', 7]], [['D', 1], ['L', 9], ['F', 7]],
    [['D', 7], ['B', 9], ['L', 7]], [['D', 9], ['R', 9], ['B', 7]],
  ].map((tri) => tri.map(([f, n]) => faceletIndex(f as string, n as number)));
  const ef: number[][] = [
    [['U', 6], ['R', 2]], [['U', 8], ['F', 2]], [['U', 4], ['L', 2]], [['U', 2], ['B', 2]],
    [['D', 6], ['R', 8]], [['D', 2], ['F', 8]], [['D', 4], ['L', 8]], [['D', 8], ['B', 8]],
    [['F', 6], ['R', 4]], [['F', 4], ['L', 6]], [['B', 6], ['L', 4]], [['B', 4], ['R', 6]],
  ].map((pair) => pair.map(([f, n]) => faceletIndex(f as string, n as number)));
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) {
    if (CORNER_FACELET[i][n] !== cf[i][n]) throw new Error('corner facelet table mismatch');
  }
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) {
    if (EDGE_FACELET[i][n] !== ef[i][n]) throw new Error('edge facelet table mismatch');
  }
}
function cubeFromFacelets(s: string): CubeT | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2,
    );
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}
function cubeToFacelets(c: CubeT): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) {
      out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
    }
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) {
      out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
    }
  }
  return out.join('');
}

// ---- Move tables (computed from the cubie model at startup) ---------------
// Phase-1 coordinates: twist 2187, flip 2048, slice 495, 18 moves.
// Phase-2 coordinates: corner perm 40320, edge perm 40320, slice perm 24,
// 10 moves (U U2 U' D D2 D' R2 L2 F2 B2).
const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495;
const N_CP = 40320, N_EP = 40320, N_SP = 24;
const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

let TWIST_MOVE: Int16Array;
let FLIP_MOVE: Int16Array;
let SLICE_MOVE: Int16Array;
// Corner/edge permutation coordinates run to 40319, past Int16's 32767,
// so these two tables must be Int32.
let CP_MOVE: Int32Array;
let EP_MOVE: Int32Array;
let SP_MOVE: Int16Array;
// Pruning tables: phase-1 depth of (twist,slice) and (flip,slice);
// phase-2 depth of (corner perm, slice perm) and (edge perm, slice perm).
let PRUN_TS: Uint8Array;
let PRUN_FS: Uint8Array;
let PRUN_CS: Uint8Array;
let PRUN_ES: Uint8Array;

function buildMoveTables(): void {
  TWIST_MOVE = new Int16Array(N_TWIST * 18);
  FLIP_MOVE = new Int16Array(N_FLIP * 18);
  SLICE_MOVE = new Int16Array(N_SLICE * 18);
  const c = solvedCube();
  const pos = [0, 0, 0, 0];
  for (let t = 0; t < N_TWIST; t++) {
    twistToCo(t, c.co);
    c.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    c.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let m = 0; m < 18; m++) {
      const d = cloneCube(c);
      applyMove(d, m);
      TWIST_MOVE[t * 18 + m] = twistOf(d.co);
    }
  }
  for (let f = 0; f < N_FLIP; f++) {
    flipToEo(f, c.eo);
    c.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    c.co = [0, 0, 0, 0, 0, 0, 0, 0];
    c.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    for (let m = 0; m < 18; m++) {
      const d = cloneCube(c);
      applyMove(d, m);
      FLIP_MOVE[f * 18 + m] = flipOf(d.eo);
    }
  }
  for (let s = 0; s < N_SLICE; s++) {
    sliceToPositions(s, pos);
    c.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    // Place slice edges at the decoded positions, others in order.
    let nextNon = 0;
    const isSlicePos = new Array<boolean>(12).fill(false);
    for (const p of pos) isSlicePos[p] = true;
    const sliceEdge = [8, 9, 10, 11];
    let si = 0;
    for (let i = 0; i < 12; i++) {
      if (isSlicePos[i]) c.ep[i] = sliceEdge[si++];
      else c.ep[i] = nextNon++;
    }
    c.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    c.co = [0, 0, 0, 0, 0, 0, 0, 0];
    c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let m = 0; m < 18; m++) {
      const d = cloneCube(c);
      applyMove(d, m);
      SLICE_MOVE[s * 18 + m] = sliceOf(d.ep);
    }
  }
  CP_MOVE = new Int32Array(N_CP * 10);
  EP_MOVE = new Int32Array(N_EP * 10);
  SP_MOVE = new Int16Array(N_SP * 10);
  for (let p = 0; p < N_CP; p++) {
    cpFromIndex(p, c.cp);
    c.co = [0, 0, 0, 0, 0, 0, 0, 0];
    c.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let k = 0; k < 10; k++) {
      const d = cloneCube(c);
      applyMove(d, PHASE2_MOVES[k]);
      CP_MOVE[p * 10 + k] = cpIndex(d.cp);
    }
  }
  for (let p = 0; p < N_EP; p++) {
    // Non-slice edges permuted in positions 0..7, slice edges in order.
    const perm: number[] = [];
    permFromIndex(p, 8, perm);
    c.ep = [...perm, 8, 9, 10, 11];
    c.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    c.co = [0, 0, 0, 0, 0, 0, 0, 0];
    c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let k = 0; k < 10; k++) {
      const d = cloneCube(c);
      applyMove(d, PHASE2_MOVES[k]);
      EP_MOVE[p * 10 + k] = ep8Index(d.ep);
    }
  }
  for (let p = 0; p < N_SP; p++) {
    const perm: number[] = [];
    permFromIndex(p, 4, perm);
    c.ep = [0, 1, 2, 3, 4, 5, 6, 7, perm[0] + 8, perm[1] + 8, perm[2] + 8, perm[3] + 8];
    c.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    c.co = [0, 0, 0, 0, 0, 0, 0, 0];
    c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let k = 0; k < 10; k++) {
      const d = cloneCube(c);
      applyMove(d, PHASE2_MOVES[k]);
      SP_MOVE[p * 10 + k] = spIndex(d.ep);
    }
  }
}

// Breadth-first search filling a pruning table over pairs (a, b) with
// move table moveA (sizeA x nMoves) and moveB (sizeB x nMoves).
function buildPrune(
  sizeA: number, sizeB: number, moveA: Int16Array | Int32Array, moveB: Int16Array | Int32Array, nMoves: number,
): Uint8Array {
  const total = sizeA * sizeB;
  const table = new Uint8Array(total).fill(255);
  const queue = new Int32Array(total);
  let head = 0, tail = 0;
  table[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const idx = queue[head++];
    const d = table[idx] + 1;
    const a = (idx / sizeB) | 0;
    const b = idx - a * sizeB;
    const baseA = a * nMoves;
    const baseB = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const nidx = moveA[baseA + m] * sizeB + moveB[baseB + m];
      if (table[nidx] === 255) {
        table[nidx] = d;
        queue[tail++] = nidx;
      }
    }
  }
  return table;
}

function buildPruneTables(): void {
  PRUN_TS = buildPrune(N_TWIST, N_SLICE, TWIST_MOVE, SLICE_MOVE, 18);
  PRUN_FS = buildPrune(N_FLIP, N_SLICE, FLIP_MOVE, SLICE_MOVE, 18);
  PRUN_CS = buildPrune(N_CP, N_SP, CP_MOVE, SP_MOVE, 10);
  PRUN_ES = buildPrune(N_EP, N_SP, EP_MOVE, SP_MOVE, 10);
}

// ---- Two-phase search -----------------------------------------------------
// Node budget (counted deterministically) shared by one cube's whole search.
let nodes = 0;
let nodeLimit = 0;
let aborted = false;
// Current best solution (move numbers) for the cube being solved.
let bestMoves: number[] | null = null;
let bestLen = 99;
let bestD1 = 0;
// Length of the phase-2 solution found by the last successful search2 call.
let phase2Len = 0;
// Search control: stopSearch unwinds every DFS at once (budget out, first
// solution found in find-first mode, or phase-1 solution cap reached).
let stopSearch = false;
let stopAtFirst = true;
let p1Tried = 0;
let p1Cap = 1000000;
// Per-phase-2-state node cap (0 = none): a phase-2 search that runs past
// it is abandoned so one hopeless state cannot eat the cube's budget.
let p2Nodes = 0;
let p2Limit = 0;
let p2Abort = false;

// Phase-1 DFS state, kept in module scope to avoid allocation in the loop.
const seq1 = new Int16Array(13);
const seq2 = new Int16Array(19);
// Candidate moves, one slot per search depth: search1 and search2 both
// recurse, so a single shared scratch array would be clobbered by the
// child call before the parent resumes its loop.
const CAND1 = new Int16Array(13 * 18);
const CAND1H = new Int16Array(13 * 18);
const CAND1T = new Int16Array(13 * 18);
const CAND1F = new Int16Array(13 * 18);
const CAND1S = new Int16Array(13 * 18);
const CAND2 = new Int16Array(19 * 10);
const CAND2H = new Int16Array(19 * 10);
const CAND2C = new Int32Array(19 * 10);
const CAND2E = new Int32Array(19 * 10);
const CAND2S = new Int16Array(19 * 10);

function h1(t: number, f: number, s: number): number {
  const a = PRUN_TS[t * N_SLICE + s];
  const b = PRUN_FS[f * N_SLICE + s];
  return a > b ? a : b;
}
function h2(cp: number, ep: number, sp: number): number {
  const a = PRUN_CS[cp * N_SP + sp];
  const b = PRUN_ES[ep * N_SP + sp];
  return a > b ? a : b;
}

// Phase-2 depth-first search from (cp, ep, sp). On success writes the
// phase-2 moves into seq2[0..phase2Len) and returns true.
function search2(cp: number, ep: number, sp: number, depth: number, maxDepth: number, prevFace: number): boolean {
  if (stopSearch || p2Abort) return false;
  nodes++;
  p2Nodes++;
  if (p2Limit > 0 && p2Nodes > p2Limit) { p2Abort = true; return false; }
  if (nodes > nodeLimit) { aborted = true; stopSearch = true; return false; }
  const h = h2(cp, ep, sp);
  if (h === 0) { phase2Len = depth; return true; }
  if (depth + h > maxDepth) return false;
  if (depth === maxDepth) return false;
  // Try moves in order of increasing resulting heuristic.
  const cbase = depth * 10;
  let n = 0;
  for (let k = 0; k < 10; k++) {
    const m = PHASE2_MOVES[k];
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (face === OPP[prevFace] && face < prevFace) continue;
    const ncp = CP_MOVE[cp * 10 + k];
    const nep = EP_MOVE[ep * 10 + k];
    const nsp = SP_MOVE[sp * 10 + k];
    CAND2[cbase + n] = k;
    CAND2H[cbase + n] = h2(ncp, nep, nsp);
    CAND2C[cbase + n] = ncp;
    CAND2E[cbase + n] = nep;
    CAND2S[cbase + n] = nsp;
    n++;
  }
  // Insertion sort by heuristic (n <= 10), carrying the child coords.
  for (let i = 1; i < n; i++) {
    const ck = CAND2[cbase + i], ch = CAND2H[cbase + i];
    const cc = CAND2C[cbase + i], ce = CAND2E[cbase + i], cs = CAND2S[cbase + i];
    let j = i - 1;
    while (j >= 0 && CAND2H[cbase + j] > ch) {
      CAND2[cbase + j + 1] = CAND2[cbase + j]; CAND2H[cbase + j + 1] = CAND2H[cbase + j];
      CAND2C[cbase + j + 1] = CAND2C[cbase + j]; CAND2E[cbase + j + 1] = CAND2E[cbase + j]; CAND2S[cbase + j + 1] = CAND2S[cbase + j];
      j--;
    }
    CAND2[cbase + j + 1] = ck; CAND2H[cbase + j + 1] = ch;
    CAND2C[cbase + j + 1] = cc; CAND2E[cbase + j + 1] = ce; CAND2S[cbase + j + 1] = cs;
  }
  for (let i = 0; i < n; i++) {
    const k = CAND2[cbase + i];
    if (depth + 1 + CAND2H[cbase + i] > maxDepth) continue;
    const m = PHASE2_MOVES[k];
    seq2[depth] = m;
    if (search2(CAND2C[cbase + i], CAND2E[cbase + i], CAND2S[cbase + i], depth + 1, maxDepth, (m / 3) | 0)) return true;
    if (stopSearch || p2Abort) return false;
  }
  return false;
}

// Phase-2 search with iterative deepening: tries the depth limit from the
// heuristic up, so the solution found for a phase-1 state is the shortest
// one for that state (a plain DFS can return a needlessly long first hit).
// The per-state node budget is shared across the levels; p2Abort stops
// the whole attempt for this state.
function search2best(cp: number, ep: number, sp: number, maxD2: number): boolean {
  const h = h2(cp, ep, sp);
  for (let lim = h; lim <= maxD2; lim++) {
    p2Abort = false;
    if (search2(cp, ep, sp, 0, lim, -1)) return true;
    if (p2Abort || stopSearch) return false;
  }
  return false;
}

// Phase-1 DFS. Returns true when the whole search should stop (budget out,
// first solution found in find-first mode, or phase-1 solution cap reached).
// The search state is carried by the coordinates alone; the cube is only
// rebuilt (by replaying the phase-1 moves from the scrambled cube) at a
// phase-1-solved leaf, to read off the phase-2 coordinates.
function search1(
  t: number, f: number, s: number, root: CubeT, depth: number, maxDepth1: number, maxDepth2: number, prevFace: number,
): boolean {
  if (stopSearch) return true;
  nodes++;
  if (nodes > nodeLimit) { aborted = true; stopSearch = true; return true; }
  const h = h1(t, f, s);
  if (depth + h > maxDepth1) return false;
  if (depth === maxDepth1) {
    if (h !== 0) return false;
    // Phase-1 solved: replay the phase-1 moves and read phase-2 coords.
    const cube = cloneCube(root);
    for (let i = 0; i < depth; i++) applyMove(cube, seq1[i]);
    const cp = cpIndex(cube.cp);
    const ep = ep8Index(cube.ep);
    const sp = spIndex(cube.ep);
    // Only a phase-2 solution strictly shorter than the best total so
    // far can improve it; the bound tightens as better solutions land.
    const lim = Math.min(maxDepth2, bestLen - depth - 1);
    if (lim < 0 || h2(cp, ep, sp) > lim) return false;
    p1Tried++;
    p2Nodes = 0;
    p2Abort = false;
    const found = stopAtFirst
      ? search2(cp, ep, sp, 0, lim, -1)
      : search2best(cp, ep, sp, lim);
    if (found) {
      const moves: number[] = [];
      for (let i = 0; i < depth; i++) moves.push(seq1[i]);
      for (let i = 0; i < phase2Len; i++) moves.push(seq2[i]);
      if (moves.length < bestLen) {
        bestLen = moves.length;
        bestMoves = moves;
        bestD1 = depth;
      }
      if (stopAtFirst || p1Tried >= p1Cap) { stopSearch = true; return true; }
    }
    if (p1Tried >= p1Cap) { stopSearch = true; return true; }
    return false;
  }
  // Try moves in order of increasing resulting phase-1 heuristic.
  const cbase = depth * 18;
  let n = 0;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (face === OPP[prevFace] && face < prevFace) continue;
    const nt = TWIST_MOVE[t * 18 + m];
    const nf = FLIP_MOVE[f * 18 + m];
    const ns = SLICE_MOVE[s * 18 + m];
    CAND1[cbase + n] = m;
    CAND1H[cbase + n] = h1(nt, nf, ns);
    CAND1T[cbase + n] = nt;
    CAND1F[cbase + n] = nf;
    CAND1S[cbase + n] = ns;
    n++;
  }
  // Insertion sort by heuristic (n <= 18), carrying the child coords.
  for (let i = 1; i < n; i++) {
    const ck = CAND1[cbase + i], ch = CAND1H[cbase + i];
    const ct = CAND1T[cbase + i], cf = CAND1F[cbase + i], cs = CAND1S[cbase + i];
    let j = i - 1;
    while (j >= 0 && CAND1H[cbase + j] > ch) {
      CAND1[cbase + j + 1] = CAND1[cbase + j]; CAND1H[cbase + j + 1] = CAND1H[cbase + j];
      CAND1T[cbase + j + 1] = CAND1T[cbase + j]; CAND1F[cbase + j + 1] = CAND1F[cbase + j]; CAND1S[cbase + j + 1] = CAND1S[cbase + j];
      j--;
    }
    CAND1[cbase + j + 1] = ck; CAND1H[cbase + j + 1] = ch;
    CAND1T[cbase + j + 1] = ct; CAND1F[cbase + j + 1] = cf; CAND1S[cbase + j + 1] = cs;
  }
  for (let i = 0; i < n; i++) {
    const m = CAND1[cbase + i];
    if (depth + 1 + CAND1H[cbase + i] > maxDepth1) continue;
    seq1[depth] = m;
    if (search1(
      CAND1T[cbase + i], CAND1F[cbase + i], CAND1S[cbase + i],
      root, depth + 1, maxDepth1, maxDepth2, (m / 3) | 0,
    )) return true;
  }
  return false;
}

// ---- Driver ----------------------------------------------------------------
// Node budget per cube. Tuned on the practice set: big enough to find
// ~19-20 move solutions, small enough that 10 cubes stay far inside the
// 60 s wall even on a slower grader.
const NODE_BUDGET_PER_CUBE = 2000000;

function solveCube(cube: CubeT): number[] | null {
  nodes = 0;
  aborted = false;
  stopSearch = false;
  bestMoves = null;
  bestLen = 99;
  bestD1 = 0;
  phase2Len = 0;
  nodeLimit = NODE_BUDGET_PER_CUBE;
  const t0 = twistOf(cube.co);
  const f0 = flipOf(cube.eo);
  const s0 = sliceOf(cube.ep);
  const h1v = h1(t0, f0, s0);
  // Pass 1: find a first solution. Phase-1 depth from its lower bound up;
  // each phase-1 state gets a phase-2 search of up to 12 moves.
  stopAtFirst = true;
  for (let d1 = h1v; d1 <= 12 && bestMoves === null && !aborted; d1++) {
    p1Tried = 0;
    p1Cap = 1000000;
    stopSearch = false;
    search1(t0, f0, s0, cube, 0, d1, 12, -1);
  }
  // Pass 2: one enumeration of phase-1 states per depth, starting at the
  // depth the best solution used (shorter totals come from at least that
  // deep a phase-1 prefix); each state gets a phase-2 search capped at
  // whatever would still beat the best total, so the bound tightens
  // while the enumeration runs. A per-state node cap keeps one hopeless
  // phase-2 search from eating the budget.
  stopAtFirst = false;
  p2Limit = 0;
  const d1Start = bestD1 > 0 ? bestD1 : h1v;
  for (let d1 = d1Start; d1 <= 12 && bestMoves !== null && bestLen > 18 && !aborted; d1++) {
    p1Tried = 0;
    p1Cap = 100000;
    stopSearch = false;
    search1(t0, f0, s0, cube, 0, d1, 14, -1);
  }
  // Last resort (should not happen): a deeper phase-2 search with a
  // larger budget, so an instance is never left unanswered.
  if (bestMoves === null && !aborted) {
    nodeLimit = NODE_BUDGET_PER_CUBE * 4;
    stopAtFirst = true;
    for (let d1 = h1v; d1 <= 12 && bestMoves === null && !aborted; d1++) {
      p1Tried = 0;
      p1Cap = 1000000;
      stopSearch = false;
      search1(t0, f0, s0, cube, 0, d1, 18, -1);
    }
  }
  return bestMoves;
}

function isSolved(c: CubeT): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// ---- Entry point ------------------------------------------------------------
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

function main(): void {
  buildFaceletTables();
  buildMoveTables();
  buildPruneTables();
  const ids = readdirSync(INPUT_DIR).sort().filter((id) => /^i\d{3}$/.test(id));
  for (const id of ids) {
    const text = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
    const cube = cubeFromFacelets(text);
    if (cube === null) throw new Error('bad cube.txt for ' + id);
    const moves = solveCube(cube);
    if (moves === null) throw new Error('no solution found for ' + id);
    // Verify by replay before writing anything.
    const check = cloneCube(cube);
    applyMoves(check, moves);
    if (!isSolved(check)) throw new Error('solution does not solve ' + id);
    const outDir = join(OUTPUT_DIR, id);
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'solution.txt'), moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
  }
}

main();
