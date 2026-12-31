// Rejects attribution trailers and tool mentions; see AGENTS.md section 1.
//   node scripts/attribution-guard.mjs                  scan every file git would track
//   node scripts/attribution-guard.mjs --message FILE   check one commit message
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const FORBIDDEN =
  /co-authored-by|generated[ -](?:with|by)|claude|anthropic|copilot|chatgpt|openai|codex|ai-generated|\u{1F916}/iu;

// These files state or implement the rule, so they have to name what it forbids.
const RULE_FILES = new Set([
  "AGENTS.md",
  "CLAUDE.md",
  "scripts/attribution-guard.mjs",
  "tests/guard/attribution-guard.test.ts",
]);

/** @returns {string[]} one "label:line: text" entry per offending line */
function violations(label, text) {
  return text
    .split(/\r?\n/)
    .flatMap((line, index) => (FORBIDDEN.test(line) ? [`${label}:${index + 1}: ${line.trim()}`] : []));
}

function scanFiles() {
  const listed = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    encoding: "utf8",
  });
  const files = listed.split("\0").filter((file) => file !== "" && existsSync(file));
  const found = files
    .filter((file) => !RULE_FILES.has(file))
    .flatMap((file) => [...violations("file name", file), ...violations(file, readFileSync(file, "utf8"))]);
  if (readFileSync("AGENTS.md", "utf8") !== readFileSync("CLAUDE.md", "utf8")) {
    found.push("AGENTS.md and CLAUDE.md differ");
  }
  return found;
}

const [flag, messageFile] = process.argv.slice(2);
if (flag !== undefined && (flag !== "--message" || messageFile === undefined)) {
  console.error("usage: attribution-guard.mjs [--message FILE]");
  process.exit(2);
}
const found = messageFile === undefined ? scanFiles() : violations("message", readFileSync(messageFile, "utf8"));
if (found.length > 0) {
  console.error(`attribution guard: forbidden text, see AGENTS.md section 1\n${found.join("\n")}`);
  process.exit(1);
}
