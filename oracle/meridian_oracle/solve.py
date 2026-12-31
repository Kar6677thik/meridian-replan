"""Legal schedules and the first four tiers of the objective as a CP-SAT model.

Written from "Legal schedules" and "Objective" in docs/design.md and from ADR 0003, not from the search or its
checker. The numbers in the comments are the rule numbers of that section.
"""

from collections import defaultdict
from collections.abc import Mapping
from dataclasses import dataclass

from ortools.sat.python import cp_model

from meridian_oracle.plan import Place, Plan, Task

TIERS = ("kept_value", "changed_count", "shift_minutes", "finish")
NOT_TRIED = "NOT_TRIED"
"""A tier means nothing until every tier above it is proven, so the solver does not go on after an open one."""


@dataclass(frozen=True)
class Limits:
    """Per tier. The deterministic limit does not depend on the machine; the other only guards against a hang."""

    deterministic_time: float = 60.0
    wall_seconds: float = 300.0
    seed: int = 1


Tiers = tuple[int, int, int, int]
Places = Mapping[str, Place]


@dataclass(frozen=True)
class Answer:
    claim: str
    """OPTIMAL only if every tier is proven, INFEASIBLE only on CP-SAT's proof, otherwise FEASIBLE or UNKNOWN."""
    tier_statuses: tuple[str, ...]
    tiers: Tiers | None
    """Measured on `places` by `measure`, and equal to what CP-SAT reported for each proven tier."""
    places: Places | None
    deterministic_time: float
    wall_seconds: float


@dataclass(frozen=True)
class _TaskVars:
    kept: cp_model.IntVar
    start: cp_model.IntVar
    uses: Mapping[str, cp_model.IntVar]


@dataclass(frozen=True)
class _Model:
    model: cp_model.CpModel
    tasks: Mapping[str, _TaskVars]
    objectives: tuple[cp_model.LinearExprT, ...]
    """In the order of TIERS, each to be minimized; the kept value is negated."""


def measure(plan: Plan, places: Places) -> Tiers:
    """The four tiers of a schedule; tasks that are not in `places` are left out."""
    kept = [(task, places[task.id]) for task in plan.tasks if task.id in places]
    moved = [(place, task.baseline) for task, place in kept if task.baseline is not None]
    return (
        sum(task.value for task, _ in kept),
        sum(1 for place, baseline in moved if place != baseline),
        sum(abs(place.start - baseline.start) for place, baseline in moved),
        max([plan.now, *(place.start + task.duration for task, place in kept)]),
    )


def solve(plan: Plan, limits: Limits | None = None) -> Answer:
    """Optimizes one tier at a time and fixes each proven optimum before the next."""
    limits = limits or Limits()
    statuses: list[str] = []
    optima: list[int] = []
    hints: list[int] = []
    best: Places | None = None
    deterministic_time = 0.0
    wall_seconds = 0.0
    for index, tier in enumerate(TIERS):
        built = _build(plan)
        for objective, optimum in zip(built.objectives, optima, strict=False):
            built.model.add(objective <= optimum)
        for variable, value in zip(_all_variables(built), hints, strict=False):
            built.model.add_hint(variable, value)
        built.model.minimize(built.objectives[index])
        solver = _solver(limits)
        status = solver.solve(built.model)
        deterministic_time += solver.response_proto.deterministic_time
        wall_seconds += solver.wall_time
        statuses.append(solver.status_name(status))
        if status == cp_model.MODEL_INVALID:
            raise RuntimeError(f"CP-SAT refused the model: {built.model.validate()}")
        if status == cp_model.INFEASIBLE and best is not None:
            raise RuntimeError(f"Tier {tier} is infeasible although the tier above it has a solution.")
        if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            best = _read_places(built, solver)
        if status != cp_model.OPTIMAL:
            break
        optima.append(round(solver.objective_value))
        hints = [solver.value(variable) for variable in _all_variables(built)]
        reached = _as_minimized(measure(plan, best or {}))[index]
        if reached != optima[-1]:
            raise RuntimeError(f"CP-SAT reports {optima[-1]} for {tier}, but its schedule has {reached}.")

    return Answer(
        claim=_claim(statuses, best),
        tier_statuses=(*statuses, *([NOT_TRIED] * (len(TIERS) - len(statuses)))),
        tiers=None if best is None else measure(plan, best),
        places=best,
        deterministic_time=deterministic_time,
        wall_seconds=wall_seconds,
    )


def _claim(statuses: list[str], best: Places | None) -> str:
    if best is None:
        return "INFEASIBLE" if statuses == ["INFEASIBLE"] else "UNKNOWN"
    return "OPTIMAL" if statuses == ["OPTIMAL"] * len(TIERS) else "FEASIBLE"


def _as_minimized(tiers: Tiers) -> Tiers:
    kept_value, changed_count, shift_minutes, finish = tiers
    return -kept_value, changed_count, shift_minutes, finish


def _solver(limits: Limits) -> cp_model.CpSolver:
    solver = cp_model.CpSolver()
    solver.parameters.num_workers = 1
    solver.parameters.random_seed = limits.seed
    solver.parameters.max_deterministic_time = limits.deterministic_time
    solver.parameters.max_time_in_seconds = limits.wall_seconds
    return solver


def _all_variables(built: _Model) -> list[cp_model.IntVar]:
    return [variable for task in built.tasks.values() for variable in (task.kept, task.start, *task.uses.values())]


def _read_places(built: _Model, solver: cp_model.CpSolver) -> Places:
    places: dict[str, Place] = {}
    for task_id, variables in built.tasks.items():
        if not solver.boolean_value(variables.kept):
            continue
        [bundle_id] = [bundle_id for bundle_id, used in variables.uses.items() if solver.boolean_value(used)]
        places[task_id] = Place(solver.value(variables.start), bundle_id)
    return places


def _build(plan: Plan) -> _Model:
    model = cp_model.CpModel()
    tasks = {task.id: _add_task(model, plan, task) for task in plan.tasks}
    _add_dependencies(model, plan, tasks)
    _add_resources(model, plan, tasks)
    return _Model(model, tasks, _objectives(model, plan, tasks))


def _add_task(model: cp_model.CpModel, plan: Plan, task: Task) -> _TaskVars:
    fixed = task.baseline if task.status != "planned" else None
    if fixed is None and task.status != "planned":
        raise ValueError(f"{task.id} is {task.status} but has no place.")
    # Rule 5: future work starts at `now` or later. Rule 6: everything that is kept ends by the deadline.
    earliest, latest = plan.now, plan.deadline - task.duration
    if fixed is not None:  # Rule 4: a fixed task that is kept sits exactly at its assignment.
        earliest = fixed.start if task.started else max(earliest, fixed.start)
        latest = min(latest, fixed.start)
    kept = model.new_bool_var(f"kept[{task.id}]")
    if earliest > latest:
        model.add(kept == 0)
        start = model.new_int_var(plan.now, plan.now, f"start[{task.id}]")
    else:
        start = model.new_int_var(earliest, latest, f"start[{task.id}]")
    if task.mandatory or task.started:  # Rule 1.
        model.add(kept == 1)
    # Rule 7: exactly one of the task's own bundles, which for a fixed task is the recorded one.
    uses = {
        bundle.id: model.new_bool_var(f"uses[{task.id},{bundle.id}]")
        for bundle in task.bundles
        if fixed is None or bundle.id == fixed.bundle_id
    }
    model.add(sum(uses.values()) == kept)
    return _TaskVars(kept, start, uses)


def _add_dependencies(model: cp_model.CpModel, plan: Plan, tasks: Mapping[str, _TaskVars]) -> None:
    durations = {task.id: task.duration for task in plan.tasks}
    for task in plan.tasks:
        if task.started:  # Rule 3: nothing can make it wait any more.
            continue
        after = tasks[task.id]
        for before_id in task.predecessor_ids:  # Rule 2.
            before = tasks[before_id]
            model.add_implication(after.kept, before.kept)
            model.add(after.start >= before.start + durations[before_id]).only_enforce_if(after.kept)


def _add_resources(model: cp_model.CpModel, plan: Plan, tasks: Mapping[str, _TaskVars]) -> None:
    """Rule 7. Facts may lie on blocked time, so each resource gets one constraint with them and one without."""
    everything: dict[str, list[cp_model.IntervalVar]] = defaultdict(list)
    future: dict[str, list[cp_model.IntervalVar]] = defaultdict(list)
    for task in plan.tasks:
        variables = tasks[task.id]
        for bundle in task.bundles:
            if bundle.id not in variables.uses:
                continue
            interval = model.new_optional_fixed_size_interval_var(
                variables.start, task.duration, variables.uses[bundle.id], f"work[{task.id},{bundle.id}]"
            )
            for resource_id in bundle.resource_ids:
                everything[resource_id].append(interval)
                if not task.started:
                    future[resource_id].append(interval)
    for resource in plan.resources:
        closed = [
            model.new_fixed_size_interval_var(start, end - start, f"blocked[{resource.id},{start}]")
            for start, end in _merged(resource.blocked, plan.now, plan.deadline)
        ]
        model.add_no_overlap(everything[resource.id])
        model.add_no_overlap([*future[resource.id], *closed])


def _merged(intervals: tuple[tuple[int, int], ...], since: int, until: int) -> list[tuple[int, int]]:
    """Blocked times may overlap each other in a plan, and only those from `since` to `until` can matter."""
    merged: list[tuple[int, int]] = []
    for raw_start, raw_end in sorted(intervals):
        start, end = max(raw_start, since), min(raw_end, until)
        if start >= end:
            continue
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], end))
        else:
            merged.append((start, end))
    return merged


def _objectives(
    model: cp_model.CpModel, plan: Plan, tasks: Mapping[str, _TaskVars]
) -> tuple[cp_model.LinearExprT, ...]:
    changes: list[cp_model.LinearExprT] = []
    shifts: list[cp_model.LinearExprT] = []
    finish = model.new_int_var(plan.now, plan.deadline, "finish")
    for task in plan.tasks:
        variables = tasks[task.id]
        model.add(finish >= variables.start + task.duration).only_enforce_if(variables.kept)
        # A fixed task that is kept is at its baseline, and a task without a baseline cannot have moved.
        if task.status == "planned" and task.baseline is not None:
            changes.append(variables.kept - _is_unchanged(model, task.id, variables, task.baseline))
            shifts.append(_shift(model, plan, task.id, variables, task.baseline))
    # An objective needs at least one variable, and a plan may have nothing to count.
    zero = model.new_constant(0)
    return (
        zero - sum(task.value * tasks[task.id].kept for task in plan.tasks),
        cp_model.LinearExpr.sum([zero, *changes]),
        cp_model.LinearExpr.sum([zero, *shifts]),
        zero + finish,
    )


def _is_unchanged(model: cp_model.CpModel, task_id: str, variables: _TaskVars, baseline: Place) -> cp_model.IntVar:
    """True exactly when the task is kept at its old start on its old bundle."""
    unchanged = model.new_bool_var(f"unchanged[{task_id}]")
    same_bundle = variables.uses[baseline.bundle_id]
    model.add_implication(unchanged, same_bundle)
    model.add(variables.start == baseline.start).only_enforce_if(unchanged)
    model.add(variables.start != baseline.start).only_enforce_if(same_bundle, unchanged.negated())
    return unchanged


def _shift(model: cp_model.CpModel, plan: Plan, task_id: str, variables: _TaskVars, baseline: Place) -> cp_model.IntVar:
    """At least the distance to the old start if the task is kept; minimizing makes it exact."""
    farthest = max(abs(plan.now - baseline.start), abs(plan.deadline - baseline.start))
    shift = model.new_int_var(0, farthest, f"shift[{task_id}]")
    model.add(shift >= variables.start - baseline.start).only_enforce_if(variables.kept)
    model.add(shift >= baseline.start - variables.start).only_enforce_if(variables.kept)
    return shift
