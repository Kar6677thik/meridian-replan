import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));

describe("attribution guard", () => {
  let repo = "";
  const git = (...args: string[]) => spawnSync("git", args, { cwd: repo, encoding: "utf8" });
  const scan = () => spawnSync(process.execPath, ["scripts/attribution-guard.mjs"], { cwd: repo, encoding: "utf8" });

  // A disposable repository with its own identity; the project's repository is never touched.
  before(() => {
    repo = mkdtempSync(join(tmpdir(), "meridian-guard-"));
    for (const path of ["scripts", "AGENTS.md", "CLAUDE.md"]) {
      cpSync(join(root, path), join(repo, path), { recursive: true });
    }
    chmodSync(join(repo, "scripts/hooks/commit-msg"), 0o755);
    git("init", "-q");
    git("config", "user.name", "Fixture");
    git("config", "user.email", "fixture@example.invalid");
    git("config", "core.hooksPath", "scripts/hooks");
  });
  after(() => rmSync(repo, { recursive: true, force: true }));

  it("lets an ordinary commit through the hook", () => {
    const commit = git("commit", "-q", "--allow-empty", "-m", "feat(domain): reject overlapping pins");
    assert.equal(commit.status, 0, commit.stderr);
  });

  it("stops commits that carry attribution", () => {
    const messages = [
      "fix: x\n\nCo-Authored-By: Someone <someone@example.invalid>",
      "fix: x\n\nGenerated with a tool",
      "fix: ask Claude",
      "fix: x \u{1F916}",
    ];
    for (const message of messages) {
      const commit = git("commit", "-q", "--allow-empty", "-m", message);
      assert.notEqual(commit.status, 0, message);
      assert.match(commit.stderr, /attribution guard/);
    }
    assert.equal(git("rev-list", "--count", "HEAD").stdout.trim(), "1");
  });

  it("scans untracked files and names the line", () => {
    assert.equal(scan().status, 0);
    writeFileSync(join(repo, "notes.md"), "fine\nwritten by ChatGPT\n");
    const result = scan();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /notes\.md:2:/);
    rmSync(join(repo, "notes.md"));
  });

  it("fails when the two rule files differ", () => {
    writeFileSync(join(repo, "CLAUDE.md"), "different\n");
    assert.match(scan().stderr, /AGENTS\.md and CLAUDE\.md differ/);
  });
});
