import { readFileSync } from "node:fs";
import { type Answer, SOLVERS, type Solver, TIER_NAMES } from "../experiments/answers.ts";
import { type Fields, list, number, orNull, record, text } from "../experiments/json.ts";
import { gapTo, isProven, isSameAnswer, judge, type Verdict } from "../experiments/judge.ts";
import { type CaseRecord, readAnswers, readCaseRecords, readTimings } from "../experiments/raw.ts";
import { countBy, percent, quantile, table } from "./stats.ts";

const SOLVER_NAMES: Readonly<Record<Solver, string>> = {
  right_shift: "Right shift",
  enumeration: "Enumeration",
  search: "Bounded search",
  cp_sat: "CP-SAT",
};
const CLAIMS = ["OPTIMAL", "INFEASIBLE", "FEASIBLE", "UNKNOWN"] as const;
/** ADR 0001 is to be revisited when more cases than this end without a proof. */
const ADR_UNPROVEN_SHARE = 0.1;
const TARGET_MILLISECONDS = 200;
const KIB_PER_MIB = 1024;

interface Row {
  readonly entry: CaseRecord;
  readonly answers: ReadonlyMap<Solver, Answer>;
  readonly verdict: Verdict;
}

interface Run {
  readonly id: string;
  readonly directory: URL;
  readonly manifest: Fields;
  readonly definition: Fields;
  readonly invocations: readonly Fields[];
  readonly cases: readonly CaseRecord[];
  readonly answers: readonly Answer[];
  readonly rows: readonly Row[];
}

/** The report of one run, from its manifest and raw files and nothing else. */
export function renderReport(id: string, directory: URL): string {
  const run = loadRun(id, directory);
  const sections = [
    introduction(run),
    requirements(run),
    whatTheCasesContain(run),
    proofs(run),
    gaps(run),
    timing(run),
    exclusions(run),
    limitations(),
  ];
  return `${sections.join("\n\n")}\n`;
}

function loadRun(id: string, directory: URL): Run {
  const manifest = record(JSON.parse(readFileSync(new URL("manifest.json", directory), "utf8")));
  const cases = readCaseRecords(directory);
  const answers = [...readAnswers(directory, "solutions"), ...readAnswers(directory, "oracle")];
  const byCase = new Map<string, Answer[]>();
  for (const answer of answers) byCase.set(answer.case, [...(byCase.get(answer.case) ?? []), answer]);
  const rows = cases.map((entry): Row => {
    const own = byCase.get(entry.case) ?? [];
    const bySolver = new Map(own.map((answer) => [answer.solver, answer]));
    if (bySolver.size !== own.length) throw new Error(`${entry.case} was answered twice by one solver.`);
    return { entry, answers: bySolver, verdict: judge(own) };
  });
  return {
    id,
    directory,
    manifest,
    definition: record(manifest.definition),
    invocations: list(manifest.invocations).map(record),
    cases,
    answers,
    rows,
  };
}

function introduction({ id, manifest, definition, cases, rows }: Run): string {
  const { hardware, software, source } = manifest;
  const { cpu, logicalCpus, memoryMiB, note } = record(hardware);
  const { system, node, python, ortools } = record(software);
  const { searchExpansions, enumerationCandidates, cpSat } = record(definition.budgets);
  const { deterministicTimePerTier, wallSecondsPerTier } = record(cpSat);
  const isComplete = SOLVERS.every(
    (solver) => solver === "enumeration" || rows.every((row) => row.answers.has(solver)),
  );
  return [
    `# Experiment \`${id}\``,
    "`node analysis/report.ts` writes this file from the raw files next to it. Do not edit it by hand.",
    definition.isFullExperiment === true && isComplete
      ? `All ${cases.length} cases were run.`
      : "**This run is incomplete or smaller than the experiment. Its numbers are not results.**",
    `- Cases: ${cases.length}, from master seed ${record(definition.seeds).master}. \`cases.jsonl\` has the seed and the hash of every plan.`,
    `- Budgets: ${searchExpansions} expansions for the search; enumeration for cases with at most ${enumerationCandidates} combinations of places; ${deterministicTimePerTier} units of deterministic time and ${wallSecondsPerTier} s per tier for CP-SAT, with one worker.`,
    `- Code: no commit existed. \`manifest.json\` names every source file by its hash; the hash over all of them is \`${text(record(source).sha256)}\`.`,
    `- Machine: ${cpu}, ${logicalCpus} logical CPUs, ${memoryMiB} MiB; ${system}.${note === null ? "" : ` ${text(note)}`}`,
    `- Software: Node ${node}, Python ${python}, OR-Tools ${ortools}.`,
  ]
    .join("\n\n")
    .replaceAll("\n\n- ", "\n- ")
    .replace("\n- Cases", "\n\n- Cases");
}

function requirements({ answers, rows }: Run): string {
  const suggestions = answers.filter(({ places }) => places !== null);
  const search = answers.filter(({ solver }) => solver === "search");
  const bySolver = (pick: (verdict: Verdict) => readonly Solver[], solver: Solver): number =>
    rows.filter(({ verdict }) => pick(verdict).includes(solver)).length;
  const refuted = (solver: Solver): number =>
    rows.filter(({ verdict }) => verdict.contradictions.some(({ prover }) => prover === solver)).length;
  const joint = pairs(rows, "search", "cp_sat");
  const small = pairs(rows, "search", "enumeration");
  const oracle = pairs(rows, "cp_sat", "enumeration");
  const line = (name: string, bad: number, of: number, unit: string): readonly string[] => [
    name,
    `${bad} of ${of} ${unit}`,
    bad === 0 ? "met" : "**FAILED**",
  ];
  const agreement = (name: string, both: readonly (readonly [Answer, Answer])[]): readonly string[] =>
    line(name, both.filter(([a, b]) => !isSameAnswer(a, b)).length, both.length, "cases differ");
  const invalid = SOLVERS.reduce((sum, solver) => sum + bySolver((verdict) => verdict.invalid, solver), 0);
  const misreported = SOLVERS.reduce((sum, solver) => sum + bySolver((verdict) => verdict.misreported, solver), 0);
  const sameSchedule = small.filter(([a, b]) => JSON.stringify(sorted(a)) !== JSON.stringify(sorted(b))).length;
  return [
    "## Requirements",
    table(
      ["Requirement", "Found", "Result"],
      [
        line("No schedule of any solver breaks a rule (`checkSchedule`)", invalid, suggestions.length, "schedules"),
        line("No solver reports an objective its schedule does not have", misreported, suggestions.length, "schedules"),
        line(
          "No proof of the search is refuted by a legal schedule of another solver",
          refuted("search"),
          search.filter(isProven).length,
          "proofs",
        ),
        agreement("Search and CP-SAT agree on all four tiers when both have a proof", joint),
        agreement("Search and enumeration agree on all four tiers when both have a proof", small),
        line(
          "There, they also pick the same schedule among equals (tier 5)",
          sameSchedule,
          small.length,
          "cases differ",
        ),
        agreement("CP-SAT and enumeration agree on all four tiers when both have a proof", oracle),
        line(
          "No proof of CP-SAT is refuted by a legal schedule of another solver",
          refuted("cp_sat"),
          answers.filter(({ solver, provenTiers }) => solver === "cp_sat" && provenTiers > 0).length,
          "proofs, partial ones included",
        ),
      ],
    ),
    "CP-SAT does not model tier 5, the tie-break by ids, starts and bundles. Only enumeration checks it.",
  ].join("\n\n");
}

function sorted({ places }: Answer): unknown {
  return places === null ? null : Object.entries(places).sort(([a], [b]) => (a < b ? -1 : 1));
}

/** The cases on which both solvers finished their proof. */
function pairs(rows: readonly Row[], first: Solver, second: Solver): readonly (readonly [Answer, Answer])[] {
  return rows.flatMap((row) => {
    const [a, b] = [row.answers.get(first), row.answers.get(second)];
    return a !== undefined && b !== undefined && isProven(a) && isProven(b) ? [[a, b] as const] : [];
  });
}

function whatTheCasesContain({ cases }: Run): string {
  const groups = [...new Set(cases.map(({ stratum }) => stratum))];
  const count = (test: (entry: CaseRecord) => boolean): number => cases.filter(test).length;
  const features = countBy(
    cases.flatMap((entry) => entry.features),
    (feature) => feature,
  );
  const redraws = cases.map((entry) => entry.redraws);
  return [
    "## Cases",
    table(
      ["Stratum", "Cases", "tiny", "medium", "full", "drawn", "delayed", "also shown by others"],
      groups.map((stratum) => {
        const mine = (test: (entry: CaseRecord) => boolean): number =>
          count((entry) => entry.stratum === stratum && test(entry));
        return [
          stratum,
          mine(() => true),
          mine(({ size }) => size === "tiny"),
          mine(({ size }) => size === "medium"),
          mine(({ size }) => size === "full"),
          mine(({ kind }) => kind === "drawn"),
          mine(({ kind }) => kind === "delayed"),
          (features.get(stratum) ?? 0) - mine(() => true),
        ];
      }),
    ),
    "Tiny plans have 2 to 4 tasks, medium ones 5 to 8 and full ones 9 to 12. In a drawn case the old places are random. A delayed case is a plan that fitted, after `reportDelay` recorded late work. A case always shows the difficulty of its stratum, measured from the plan, and may show others.",
    `Other features: ${[...features]
      .filter(([feature]) => !groups.includes(feature))
      .map(([feature, hits]) => `${feature} in ${hits}`)
      .join(", ")}.`,
    `The generator threw away ${redraws.reduce((sum, n) => sum + n, 0)} draws that were not a valid case of their stratum, at most ${Math.max(...redraws)} for one case. This happened before any solver ran and looked only at the plan.`,
  ].join("\n\n");
}

function proofs({ answers, cases, rows }: Run): string {
  const perSolver = SOLVERS.map((solver) => {
    const own = answers.filter((answer) => answer.solver === solver);
    const claims = countBy(own, ({ claim }) => claim);
    return [
      SOLVER_NAMES[solver],
      own.length,
      ...CLAIMS.map((claim) => claims.get(claim) ?? 0),
      percent(own.filter(isProven).length, own.length),
    ];
  });
  const coverage = (name: string, group: readonly Row[]): readonly (string | number)[] => {
    const has = ({ answers: own }: Row, solver: Solver): boolean => {
      const answer = own.get(solver);
      return answer !== undefined && isProven(answer);
    };
    const both = group.filter((row) => has(row, "search") && has(row, "cp_sat")).length;
    const search = group.filter((row) => has(row, "search")).length;
    const cpSat = group.filter((row) => has(row, "cp_sat")).length;
    return [
      name,
      group.length,
      both,
      percent(both, group.length),
      cpSat - both,
      search - both,
      group.length - search - cpSat + both,
    ];
  };
  const groupsOf = (keyOf: (entry: CaseRecord) => string): readonly (readonly (string | number)[])[] =>
    [...new Set(cases.map(keyOf))].map((key) =>
      coverage(
        key,
        rows.filter(({ entry }) => keyOf(entry) === key),
      ),
    );
  const search = answers.filter(({ solver }) => solver === "search");
  const unproven = search.filter((answer) => !isProven(answer)).length;
  const isOverThreshold = unproven > ADR_UNPROVEN_SHARE * search.length;
  const partial = countBy(
    answers.filter((answer) => answer.solver === "cp_sat" && !isProven(answer)),
    ({ provenTiers }) => String(provenTiers),
  );
  const neither = rows.filter((row) =>
    (["search", "cp_sat"] as const).every((solver) => {
      const answer = row.answers.get(solver);
      return answer !== undefined && !isProven(answer);
    }),
  );
  return [
    "## Proofs and unknowns",
    table(["Solver", "Cases", ...CLAIMS, "proven"], perSolver),
    "`FEASIBLE` is a legal schedule without a proof. `UNKNOWN` is no schedule and no proof. The right shift never claims a proof.",
    `The search ended without a proof in ${unproven} of ${search.length} cases (${percent(unproven, search.length)}). ADR 0001 is to be revisited above ${ADR_UNPROVEN_SHARE * 100}%, so that condition is ${isOverThreshold ? "**met**" : "not met"}.`,
    partial.size === 0
      ? "CP-SAT finished its proof in every case."
      : `Unfinished CP-SAT cases by the number of tiers proven: ${[...partial].map(([tiers, n]) => `${tiers} of 4 in ${n}`).join(", ")}. Neither solver has a proof for: ${neither.length === 0 ? "none" : neither.map(({ entry }) => entry.case).join(", ")}.`,
    "Where both have a proof, and where only one has:",
    table(
      ["Group", "Cases", "both", "share", "only CP-SAT", "only search", "neither"],
      [
        coverage("all", rows),
        ...groupsOf(({ stratum }) => stratum),
        ...groupsOf(({ size }) => size),
        ...groupsOf(({ kind }) => kind),
      ],
    ),
  ].join("\n\n");
}

function gaps({ rows }: Run): string {
  const known = rows.flatMap((row) => {
    const { certified } = row.verdict;
    return certified === null || certified === "none" ? [] : [{ row, best: certified }];
  });
  const impossible = rows.filter(({ verdict }) => verdict.certified === "none").length;
  const compare = (
    name: string,
    solver: Solver,
    isCounted: (answer: Answer) => boolean,
  ): readonly (string | number)[] => {
    const own = known.flatMap(({ row, best }) => {
      const answer = row.answers.get(solver);
      return answer !== undefined && isCounted(answer) ? [{ answer, best }] : [];
    });
    const differences = own.flatMap(({ answer, best }) =>
      answer.measured === null ? [] : [gapTo(best, answer.measured)],
    );
    const inTier = (tier: number): string => {
      const amounts = differences.flatMap((gap) => (gap !== null && gap.tier === tier ? [gap.amount] : []));
      if (amounts.length === 0) return "0";
      return `${amounts.length} (${quantile(amounts, 0.5)} / ${quantile(amounts, 0.95)} / ${Math.max(...amounts)})`;
    };
    return [
      name,
      own.length,
      own.length - differences.length,
      differences.filter((gap) => gap === null).length,
      ...TIER_NAMES.map((_, tier) => inTier(tier)),
    ];
  };
  const short = known.flatMap(({ row, best }) => {
    const measured = row.answers.get("search")?.measured ?? null;
    return measured !== null && gapTo(best, measured) === null ? [] : [row.entry.case];
  });
  return [
    "## Gaps to the proven best",
    `A best schedule is proven for ${known.length} cases, by CP-SAT, the search or enumeration. For ${impossible} more it is proven that none exists. The other ${rows.length - known.length - impossible} have no known best and are not in this table.`,
    table(
      ["Solver", "Cases", "no schedule", "as good as the best", ...TIER_NAMES.map((name) => `worse in ${name}`)],
      [
        compare("Right shift", "right_shift", () => true),
        compare("Search, all", "search", () => true),
        compare("Search, only without its own proof", "search", (answer) => !isProven(answer)),
      ],
    ),
    "Each case counts once, in the first tier where it falls short. The brackets hold the median, the 95th percentile and the largest shortfall in that tier.",
    short.length === 0
      ? "The search never fell short of a proven best."
      : `The search fell short in: ${short.join(", ")}.`,
  ].join("\n\n");
}

function timing({ directory, definition, invocations, cases, answers }: Run): string {
  const timings = readTimings(directory);
  const { repetitions, warmUp } = record(definition.timing);
  const numbers = [...new Set(timings.map(({ repetition }) => repetition))].sort((a, b) => a - b);
  const isComplete =
    numbers.length === repetitions &&
    numbers.every((n) => timings.filter(({ repetition }) => repetition === n).length === cases.length);
  if (!isComplete) return "## Search time\n\nThe timing is not complete, so nothing is reported.";
  const claims = new Map(answers.filter(({ solver }) => solver === "search").map((answer) => [answer.case, answer]));
  const strays = timings.filter(({ case: id, claim, nodes }) => {
    const answer = claims.get(id);
    return answer?.claim !== claim || answer.effort.nodes !== nodes;
  }).length;
  const shares = [
    ["p50", 0.5],
    ["p95", 0.95],
    ["p99", 0.99],
    ["largest", 1],
  ] as const;
  const describe = (name: string, isCounted: (claim: string) => boolean): readonly (readonly (string | number)[])[] => {
    const samples = numbers.map((n) =>
      timings
        .filter(({ repetition, claim }) => repetition === n && isCounted(claim))
        .map(({ milliseconds }) => milliseconds),
    );
    const size = samples[0]?.length ?? 0;
    if (size === 0) return [];
    return shares.map(([label, share]) => {
      const values = samples.map((sample) => quantile(sample, share));
      const show = (value: number): string => value.toFixed(value < 10 ? 2 : 0);
      return [
        name,
        size,
        label,
        ...values.map(show),
        show(quantile(values, 0.5)),
        `${show(Math.min(...values))} to ${show(Math.max(...values))}`,
      ];
    });
  };
  const isProof = (claim: string): boolean => claim === "OPTIMAL" || claim === "INFEASIBLE";
  const timed = invocations.filter((entry) => text(entry.command).includes("--step time") && entry.error === null);
  const probes = timed
    .map((entry) => orNull(record(entry.details).clock ?? null, record))
    .filter((probe) => probe !== null);
  const range = (read: (probe: Fields) => number): string => {
    const values = probes.map(read);
    return `${Math.min(...values)} to ${Math.max(...values)}`;
  };
  const cpus = [...new Set(timed.map((entry) => orNull(record(entry.details).allowedCpus, text) ?? "not known"))];
  const elsewhere = invocations
    .map((entry) => record(entry.details).clockByCpu)
    .filter((probes) => probes !== undefined)
    .flatMap((byCpu) => Object.entries(record(byCpu)))
    .map(([name, probe]) => [name, record(probe)] as const);
  const peaks = timed
    .map((entry) => record(entry.details).peakResidentKiB)
    .filter((value) => value !== undefined)
    .map((value) => number(value) / KIB_PER_MIB);
  const typicalP95 = quantile(
    numbers.map((n) =>
      quantile(
        timings.filter(({ repetition }) => repetition === n).map(({ milliseconds }) => milliseconds),
        0.95,
      ),
    ),
    0.5,
  );
  const overTarget = numbers.map(
    (n) =>
      timings.filter(({ repetition, milliseconds }) => repetition === n && milliseconds > TARGET_MILLISECONDS).length,
  );
  return [
    "## Search time",
    `Time of one \`repairPlan\` call in Node, pinned to one CPU (${cpus.join(", ")}), in milliseconds. Every repetition ran all ${cases.length} cases in the same order, in processes of its own that first solved ${record(warmUp).cases} other cases. **This is not the time from input to preview in a browser**, for which the brief sets a target of ${TARGET_MILLISECONDS} ms. That time was not measured.`,
    table(
      ["Cases", "Samples per repetition", "Quantile", ...numbers.map((n) => `run ${n}`), "median", "spread"],
      [
        ...describe("all", () => true),
        ...describe("with a proof", isProof),
        ...describe("budget used up", (claim) => !isProof(claim)),
      ],
    ),
    `Calls longer than ${TARGET_MILLISECONDS} ms: ${overTarget.join(", ")} of ${cases.length} per repetition. ${
      typicalP95 > TARGET_MILLISECONDS
        ? `At the 95th percentile the search alone already takes longer than the target allows for the whole way from input to preview, on this machine and with this mix of cases.`
        : "Staying below it here does not show that the target is met."
    }`,
    strays === 0
      ? "Every timed call gave the same status and the same number of expansions as the recorded solution."
      : `**${strays} timed calls gave another status or number of expansions than the recorded solution.**`,
    `The clock was read as fast as possible for a second before each of the ${probes.length} timed processes. Its smallest step was ${range((probe) => number(probe.smallestStepMicroseconds))} µs, its median step ${range((probe) => number(probe.medianStepMicroseconds))} µs, its largest ${range((probe) => number(probe.largestStepMicroseconds))} µs (this includes being interrupted by other work), and it went backwards ${range((probe) => number(probe.backwardSteps))} times.`,
    "The same probe on every CPU, taken once when the run started (steps in µs):",
    table(
      ["CPU", "smallest step", "median step", "largest step", "steps backwards"],
      elsewhere.map(([name, probe]) => [
        name,
        number(probe.smallestStepMicroseconds),
        number(probe.medianStepMicroseconds),
        number(probe.largestStepMicroseconds),
        number(probe.backwardSteps),
      ]),
    ),
    `Peak resident memory of these processes, Node itself included: ${Math.floor(Math.min(...peaks))} to ${Math.ceil(Math.max(...peaks))} MiB. The 128 MiB target is about the solver in a browser worker, which was not measured.`,
  ].join("\n\n");
}

function exclusions({ definition, invocations, cases, answers }: Run): string {
  const failed = invocations.filter((entry) => entry.error !== null);
  const skipped = cases.filter(
    (entry) => !answers.some(({ case: id, solver }) => id === entry.case && solver === "enumeration"),
  );
  const smallest =
    skipped.length === 0
      ? ""
      : ` The smallest of them has ${Math.min(...skipped.map(({ candidates }) => candidates))}.`;
  return [
    "## Exclusions and errors\n",
    `- Enumeration did not run on ${skipped.length} cases, because they have more than ${record(definition.budgets).enumerationCandidates} combinations of places.${smallest}`,
    ...(["right_shift", "search", "cp_sat"] as const).map((solver) => {
      const missing = cases.length - answers.filter((answer) => answer.solver === solver).length;
      return `- ${SOLVER_NAMES[solver]}: ${missing === 0 ? "ran on every case" : `**${missing} cases are missing**`}.`;
    }),
    failed.length === 0
      ? "- No command failed."
      : `- ${failed.length} commands failed and were started again: ${failed.map((entry) => `\`${text(entry.command)}\` (${orNull(entry.error, text)})`).join("; ")}.`,
  ].join("\n");
}

function limitations(): string {
  return [
    "## Limitations\n",
    "- The cases are synthetic. How often real plans look like them is not known.",
    "- One machine and one CPU. Other work on it can lengthen any time above.",
    "- The start of a delayed case fits because a simple first-fit rule built it; real accepted plans may be packed differently.",
    "- CP-SAT and the search were given different budgets, so their unknowns must not be compared as speed.",
    "- An agreement between the search and CP-SAT covers the rules as docs/design.md states them. If a rule there is wrong, both are.",
  ].join("\n");
}
