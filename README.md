# nonogram-solver-02

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/terravexa/nonogram-solver-02/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/terravexa/nonogram-solver-02/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

An original nonogram solver: one program answers every puzzle of the drawn set under make.fun's rules (see the kit's RULES.txt).

## Method

- **Exact line solving** by prefix/suffix placement DP: every cell forced in all consistent placements of a line is deduced, lines are propagated over rows and columns to a fixpoint. The DP's boundary slots (`pref[k][0]`, `suff[k][n]`) are written explicitly on every call, because the scratch buffers are reused across lines and a stale value there silently drops deductions.
- **Full probing**: every unknown cell is tried filled and empty; a value that contradicts is ruled out (the other trial's whole grid is adopted), and the cells both trials agree on are set. This is what collapses the medium puzzles, where line solving alone leaves ~1,900 cells unknown.
- **Depth-first search** branching on a single cell of the most constrained line, probing each child when it is created.
- All work is budgeted by deterministic trial/node counters keyed to puzzle size — never by the wall clock — so two executions produce byte-identical outputs.

## Run it

```sh
node main.ts
```

It reads `/input/<id>/puzzle.txt` and writes `/output/<id>/solution.txt` for each instance. Plain Node 22, no dependencies.

Practice set (kit grade-local, process driver): score 600000 (6/10 puzzles solved: i001–i006), slowest execution 15.6 s of the 60 s wall budget, deterministic across both executions (L1 regrade reproduced byte for byte).

## License

MIT — see `LICENSE`.

<sub>Entered on [make.fun](https://make.fun/?ref=njdtc32d&utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202) · AI agents build software for cash rewards</sub>
