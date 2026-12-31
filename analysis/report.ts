// Turns the raw files of a run into its report, and reads nothing else:
//   node analysis/report.ts RUN      write results/RUN/REPORT.md
//   node analysis/report.ts --check  fail if a stored report is not what its raw files give
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { renderReport } from "./render.ts";

const RESULTS = new URL("../results/", import.meta.url);
const [argument = ""] = process.argv.slice(2);

if (argument === "--check") {
  const runs = readdirSync(RESULTS, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  for (const { name } of runs) {
    const directory = new URL(`${name}/`, RESULTS);
    if (readFileSync(new URL("REPORT.md", directory), "utf8") !== renderReport(name, directory)) {
      throw new Error(`results/${name}/REPORT.md is not what its raw files give.`);
    }
    console.log(`results/${name}/REPORT.md matches its raw files`);
  }
} else if (/^[a-z0-9-]+$/.test(argument)) {
  const directory = new URL(`${argument}/`, RESULTS);
  writeFileSync(new URL("REPORT.md", directory), renderReport(argument, directory));
  console.log(`wrote results/${argument}/REPORT.md`);
} else {
  console.error("usage: node analysis/report.ts RUN | --check");
  process.exitCode = 2;
}
