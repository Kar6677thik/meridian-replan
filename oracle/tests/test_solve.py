"""Worked examples whose answers follow from the written rules by hand. The enumerator covers the rest."""

import json
import unittest
from pathlib import Path

from meridian_oracle.plan import Bundle, Place, Plan, Resource, Task, UnreadablePlanError, read_snapshot
from meridian_oracle.solve import NOT_TRIED, Answer, Limits, measure, solve

FIXTURES = Path(__file__).parents[2] / "fixtures"
NOW = 1000
DEADLINE = 1060


def on(*resource_ids: str, bundle_id: str = "b1") -> Bundle:
    return Bundle(bundle_id, resource_ids)


def at(start: int, bundle_id: str = "b1") -> Place:
    return Place(start, bundle_id)


def task(  # noqa: PLR0913 - one argument per field of a task
    task_id: str,
    duration: int = 20,
    *,
    after: tuple[str, ...] = (),
    bundles: tuple[Bundle, ...] = (on("r1"),),
    value: int | None = None,
    baseline: Place | None = None,
    status: str = "planned",
) -> Task:
    return Task(task_id, duration, after, bundles, value is None, value or 0, baseline, status)


def plan(*tasks: Task, blocked: tuple[tuple[int, int], ...] = (), deadline: int = DEADLINE) -> Plan:
    return Plan(NOW, deadline, (Resource("r1", blocked), Resource("r2", ())), tasks)


def fixture(name: str) -> Plan:
    return read_snapshot(json.loads((FIXTURES / f"{name}.plan.json").read_text(encoding="utf-8")))


class SolveTest(unittest.TestCase):
    def proven(self, candidate: Plan) -> tuple[Answer, dict[str, int]]:
        answer = solve(candidate)
        self.assertEqual(answer.claim, "OPTIMAL")
        self.assertEqual(answer.tier_statuses, ("OPTIMAL",) * 4)
        assert answer.places is not None
        return answer, {task_id: place.start for task_id, place in answer.places.items()}

    def assert_infeasible(self, candidate: Plan) -> None:
        answer = solve(candidate)
        self.assertEqual((answer.claim, answer.places, answer.tiers), ("INFEASIBLE", None, None))
        self.assertEqual(answer.tier_statuses, ("INFEASIBLE", NOT_TRIED, NOT_TRIED, NOT_TRIED))

    def test_two_smaller_tasks_beat_one(self) -> None:
        answer, starts = self.proven(fixture("two-beat-one"))
        self.assertEqual(answer.tiers, (16, 0, 0, 1080))
        self.assertEqual(sorted(starts), ["t2", "t3"])

    def test_no_slack_forces_an_unrelated_move(self) -> None:
        answer, starts = self.proven(fixture("no-slack"))
        self.assertEqual(answer.tiers, (0, 2, 40, 1050))
        self.assertEqual(starts, {"t1": 985, "t2": 1030, "t3": 1010, "t4": 1010})

    def test_fewer_changes_come_before_fewer_minutes(self) -> None:
        tasks = (task("a", baseline=at(1000)), task("b", baseline=at(1020)))
        answer, starts = self.proven(plan(*tasks, blocked=((1000, 1001),)))
        self.assertEqual((answer.tiers, starts), ((0, 1, 40, 1060), {"a": 1040, "b": 1020}))

    def test_another_bundle_counts_as_one_change_without_shift(self) -> None:
        either = (on("r1"), on("r2", bundle_id="b2"))
        running = task("a", 40, baseline=at(990), status="running")
        answer, _ = self.proven(plan(running, task("b", bundles=either, baseline=at(1010))))
        self.assertEqual(answer.tiers, (0, 1, 0, 1030))
        self.assertEqual((answer.places or {})["b"], at(1010, "b2"))

    def test_a_task_without_a_baseline_cannot_have_moved(self) -> None:
        answer, starts = self.proven(plan(task("a"), task("b", baseline=at(1000))))
        self.assertEqual((answer.tiers, starts), ((0, 0, 0, 1040), {"a": 1020, "b": 1000}))

    def test_a_kept_task_needs_all_its_ancestors(self) -> None:
        chain = (task("a", 30, value=1), task("b", 30, value=1, after=("a",)), task("c", 10, value=5, after=("b",)))
        answer, starts = self.proven(plan(*chain))
        self.assertEqual((answer.tiers, sorted(starts)), ((2, 0, 0, 1060), ["a", "b"]))

    def test_a_started_successor_waits_for_nothing(self) -> None:
        late = task("a", value=5, baseline=at(980), after=())
        running = task("b", baseline=at(990), status="running", after=("a",))
        last = task("c", after=("b",), baseline=at(1010))
        _, starts = self.proven(plan(late, running, last, deadline=1030))
        self.assertEqual(starts, {"b": 990, "c": 1010})

    def test_started_work_is_kept_even_if_optional(self) -> None:
        answer, starts = self.proven(plan(task("a", value=3, baseline=at(990), status="running")))
        self.assertEqual((answer.tiers, starts), ((3, 0, 0, 1010), {"a": 990}))

    def test_a_pin_fixes_the_place_and_not_the_decision(self) -> None:
        pinned = task("a", value=1, baseline=at(1010), status="pinned")
        _, starts = self.proven(plan(pinned, task("b", 40, value=9)))
        self.assertEqual(starts, {"b": 1000})
        _, starts = self.proven(plan(pinned, task("b", 30, value=9)))
        self.assertEqual(starts, {"a": 1010, "b": 1030})

    def test_a_pin_in_the_past_cannot_be_met(self) -> None:
        _, starts = self.proven(plan(task("a", value=5, baseline=at(999), status="pinned")))
        self.assertEqual(starts, {})
        self.assert_infeasible(plan(task("a", baseline=at(999), status="pinned")))

    def test_the_deadline_binds_facts_and_pins(self) -> None:
        self.assert_infeasible(plan(task("a", 61, baseline=at(1000), status="running")))
        self.assert_infeasible(plan(task("a", baseline=at(1041), status="pinned")))
        self.proven(plan(task("a", baseline=at(1040), status="pinned")))

    def test_blocked_time_binds_future_work_only(self) -> None:
        blocked = ((990, 1020), (1010, 1025), (5000, 6000))
        running = task("a", 20, baseline=at(985), status="running")
        _, starts = self.proven(plan(running, task("b"), blocked=blocked))
        self.assertEqual(starts, {"a": 985, "b": 1025})
        self.assert_infeasible(plan(task("b", 36), blocked=blocked))

    def test_mandatory_work_that_cannot_fit(self) -> None:
        self.assert_infeasible(plan(task("a", 31), task("b", 30)))
        self.proven(plan(task("a", 30), task("b", 30)))

    def test_a_plan_without_tasks_and_one_without_time(self) -> None:
        self.assertEqual(self.proven(plan())[0].tiers, (0, 0, 0, NOW))
        self.assertEqual(self.proven(plan(task("a", 1, value=1, baseline=at(NOW)), deadline=NOW))[1], {})

    def test_no_time_to_think_is_never_a_proof(self) -> None:
        self.assertNotEqual(solve(fixture("no-slack"), Limits(deterministic_time=0.0)).claim, "INFEASIBLE")

    def test_measure_counts_what_the_design_says(self) -> None:
        candidate = plan(task("a", baseline=at(1010)), task("b", value=4), task("c", value=7, baseline=at(1000)))
        self.assertEqual(measure(candidate, {"a": at(1003), "b": at(1023)}), (4, 1, 7, 1043))


class ReadTest(unittest.TestCase):
    def test_refuses_what_it_does_not_know(self) -> None:
        good = json.loads((FIXTURES / "no-slack.plan.json").read_text(encoding="utf-8"))
        broken_plan = {**good["plan"], "now": True}
        broken: list[object] = [[], {**good, "schemaVersion": 2}, {**good, "plan": None}, {**good, "plan": broken_plan}]
        for bad in broken:
            with self.assertRaises(UnreadablePlanError):
                read_snapshot(bad)


if __name__ == "__main__":
    unittest.main()
