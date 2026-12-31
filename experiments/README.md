# The experiment

1,000 seeded plans, three solvers and an independent oracle. [design.md](../docs/design.md#checking-the-search-built) explains the design.

```sh
npm run oracle:setup                       # once: Python 3.12, OR-Tools and the lint tools, from oracle/uv.lock
npm run oracle:check                       # lint, types and tests of the oracle, then CP-SAT against enumeration
npm run experiment:smoke                   # 42 cases in a few seconds; part of npm run check
taskset -c 0 npm run bench -- --run NAME   # all 1,000 cases into results/NAME
npm run report -- NAME                     # write results/NAME/REPORT.md from the raw files
```

`UV_PROJECT_ENVIRONMENT` moves the Python environment out of `oracle/.venv`. uv and these scripts both read it.

Timing needs a process that is pinned to one CPU and refuses to run otherwise. Pin it to a CPU whose clock is steady; the manifest records how fine the clock is on each.

One step at a time, for a machine that is shared:

```sh
taskset -c 0 node experiments/run.ts --run NAME --step solve --minutes 8
```

The steps are `cases`, `solve`, `certify` and `time`, and `time` runs once per repetition. A stopped step continues where it ended, and exits with code 3 while work is left. A run refuses to continue with other code or settings than it began with.

| File in `results/NAME` | One line per |
|---|---|
| `manifest.json` | not lines: code hashes, machine, versions, seeds, budgets, and every command with its times and errors |
| `cases.jsonl` | case: seed, stratum, size, and the hash of the plan that the seed gives |
| `solutions.jsonl` | case and solver: claim, objective, schedule, and what `checkSchedule` found |
| `oracle.jsonl` | case: the same for CP-SAT |
| `timing.jsonl` | case and repetition: milliseconds of one search |
