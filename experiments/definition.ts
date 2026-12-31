import { DEFAULT_MAX_EXPANSIONS } from "../src/domain/search.ts";

/** The experiment as it is run. The manifest of a run repeats every value. */
export const MASTER_SEED = 20_261_228;
export const CASE_COUNT = 1000;
export const SEARCH_EXPANSIONS = DEFAULT_MAX_EXPANSIONS;
/** The enumerator gets every case with at most this many combinations of places, whatever its size class. */
export const ENUMERATION_LIMIT = 2_000_000;

export const REPETITIONS = 3;
/** Solved before each timed run and not recorded, so that the code is compiled when the clock starts. */
export const WARM_UP = { seed: 9_000_000, cases: 60, expansions: 5000 } as const;
