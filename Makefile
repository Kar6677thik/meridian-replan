# Short names for the npm scripts; every target says which one it runs.
.PHONY: help up check bench oracle

help:
	@echo "make up      npm run dev     Serve the application on http://127.0.0.1:18200"
	@echo "make check   npm run check   Run every check: guard, lint, types, tests, coverage, experiment smoke test, build, browser"
	@echo "             MERIDIAN_CHROMIUM=<path> uses an installed Chromium; on a machine whose clock differs"
	@echo "             between CPUs, run: taskset -c 0 make check"
	@echo "make oracle  npm run oracle:check"
	@echo "             Lint, types and tests of the CP-SAT oracle; needs uv and, once, npm run oracle:setup"
	@echo "make bench   npm run bench   Run the 1,000-case experiment into results/<date>-local; needs the oracle and one CPU:"
	@echo "             taskset -c 0 make bench"

up:
	npm run dev

check:
	npm run check

oracle:
	npm run oracle:check

bench:
	npm run bench
