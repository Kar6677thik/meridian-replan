"""Reads one JSON object {"case", "snapshot"} per line from stdin and answers each with one JSON line on stdout."""

import argparse
import json
import platform
import sys
from importlib.metadata import version

from meridian_oracle.plan import read_snapshot
from meridian_oracle.solve import Answer, Limits, solve


def main() -> None:
    defaults = Limits()
    parser = argparse.ArgumentParser(prog="meridian_oracle", description=__doc__)
    parser.add_argument("--versions", action="store_true", help="print the versions in use and stop")
    parser.add_argument("--deterministic-time", type=float, default=defaults.deterministic_time)
    parser.add_argument("--wall-seconds", type=float, default=defaults.wall_seconds)
    parser.add_argument("--seed", type=int, default=defaults.seed)
    arguments = parser.parse_args()
    if arguments.versions:
        print(json.dumps({"python": platform.python_version(), "ortools": version("ortools")}))
        return
    limits = Limits(arguments.deterministic_time, arguments.wall_seconds, arguments.seed)
    for line in sys.stdin:
        request = json.loads(line)
        answer = solve(read_snapshot(request["snapshot"]), limits)
        # Flushed line by line, so that an interrupted run keeps every finished case.
        print(json.dumps({"case": request["case"], **_as_json(answer)}, separators=(",", ":")), flush=True)


def _as_json(answer: Answer) -> dict[str, object]:
    return {
        "claim": answer.claim,
        "tierStatuses": answer.tier_statuses,
        "tiers": answer.tiers,
        "places": None
        if answer.places is None
        else {task_id: [place.start, place.bundle_id] for task_id, place in answer.places.items()},
        "deterministicTime": round(answer.deterministic_time, 4),
        "wallSeconds": round(answer.wall_seconds, 4),
    }


if __name__ == "__main__":
    main()
