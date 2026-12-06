# Rubik's Cube Solver

[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/kornztt/rubiks-cube-solver-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/kornztt/rubiks-cube-solver-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

A fast Rubik's Cube solver written from scratch for the [make.fun bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206): one program answers all 10 cubes of a set in a single run.

## How it works

Kociemba two-phase search, implemented from scratch in a single `main.ts` (Node 22, no dependencies, no network):

- **Cube model** — cubie representation (corner/edge permutation + orientation) with the 18 half-turn-metric moves, parsed from the 54-letter Kociemba facelet string.
- **Coordinates** — corner twist (2187), edge flip (2048), UD-slice (495), corner permutation (40320), edge permutation (40320) and slice permutation (24). All move tables are computed from the cubie model at startup.
- **Pruning tables** — breadth-first search builds four tables: (twist, slice), (flip, slice), (corner perm, slice perm) and (edge perm, slice perm).
- **Search** — phase 1 (IDA\*) reaches a state with oriented pieces and slice edges in the middle layer, then phase 2 (IDA\* with iterative deepening, restricted to U/D quarter turns and half turns) finishes the cube. The search is budgeted by **node count only**, never by the wall clock, so two runs on the same set write byte-identical outputs.
- **Two passes per cube** — a first pass finds a solution quickly; a second pass spends the remaining node budget trying phase-1 states at deeper depths to shorten the total.

## Run

```sh
node main.ts
```

It reads `/input/i001..i010/cube.txt` and writes `/output/<id>/solution.txt` for each cube (override the directories with `MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR`). It verifies every solution by replay before writing it.

## Practice set results

On the kit's practice set: **663,800 / 1,000,000** (10/10 solved; move lengths 20, 20, 20, 21, 19, 20, 21, 18, 19, 20), in about 15 seconds on one CPU — well inside the 60-second wall budget. The house baseline (two-phase 1.0.0) scores about 564,967 on the same set.

## License

MIT — see [LICENSE](LICENSE).
