"""Reads a plan file, format version 1. The application validates plans; this only refuses what it cannot read."""

from collections.abc import Callable, Mapping
from dataclasses import dataclass

FORMAT = "meridian-plan"
SCHEMA_VERSION = 1
STATUSES = ("planned", "pinned", "running", "finished")


class UnreadablePlanError(ValueError):
    """The text is not a plan file of the known version."""


@dataclass(frozen=True)
class Place:
    start: int
    bundle_id: str


@dataclass(frozen=True)
class Bundle:
    id: str
    resource_ids: tuple[str, ...]


@dataclass(frozen=True)
class Resource:
    id: str
    blocked: tuple[tuple[int, int], ...]


@dataclass(frozen=True)
class Task:
    id: str
    duration: int
    predecessor_ids: tuple[str, ...]
    bundles: tuple[Bundle, ...]
    mandatory: bool
    value: int
    """0 for a mandatory task, which has no value in the file."""
    baseline: Place | None
    status: str

    @property
    def started(self) -> bool:
        return self.status in ("running", "finished")


@dataclass(frozen=True)
class Plan:
    now: int
    deadline: int
    resources: tuple[Resource, ...]
    tasks: tuple[Task, ...]


def read_snapshot(snapshot: object) -> Plan:
    """Turns parsed JSON into a plan."""
    fields = _record(snapshot)
    if fields.get("format") != FORMAT or fields.get("schemaVersion") != SCHEMA_VERSION:
        raise UnreadablePlanError(f"Expected {FORMAT}, schema version {SCHEMA_VERSION}.")
    plan = _record(fields.get("plan"))
    return Plan(
        now=_whole(plan.get("now")),
        deadline=_whole(plan.get("deadline")),
        resources=_each(plan.get("resources"), _resource),
        tasks=_each(plan.get("tasks"), _task),
    )


def _resource(raw: object) -> Resource:
    fields = _record(raw)
    return Resource(id=_text(fields.get("id")), blocked=_each(fields.get("blocked"), _interval))


def _interval(raw: object) -> tuple[int, int]:
    fields = _record(raw)
    return _whole(fields.get("start")), _whole(fields.get("end"))


def _task(raw: object) -> Task:
    fields = _record(raw)
    status = _text(fields.get("status"))
    if status not in STATUSES:
        raise UnreadablePlanError(f"Unknown status {status!r}.")
    value, assignment = fields.get("value"), fields.get("assignment")
    return Task(
        id=_text(fields.get("id")),
        duration=_whole(fields.get("durationMinutes")),
        predecessor_ids=_each(fields.get("predecessorIds"), _text),
        bundles=_each(fields.get("bundles"), _bundle),
        mandatory=_flag(fields.get("mandatory")),
        value=0 if value is None else _whole(value),
        baseline=None if assignment is None else _place(assignment),
        status=status,
    )


def _bundle(raw: object) -> Bundle:
    fields = _record(raw)
    return Bundle(id=_text(fields.get("id")), resource_ids=_each(fields.get("resourceIds"), _text))


def _place(raw: object) -> Place:
    fields = _record(raw)
    return Place(start=_whole(fields.get("start")), bundle_id=_text(fields.get("bundleId")))


def _record(raw: object) -> Mapping[str, object]:
    if not isinstance(raw, dict):
        raise UnreadablePlanError(f"Expected an object, got {raw!r}.")
    return raw


def _each[T](raw: object, read: Callable[[object], T]) -> tuple[T, ...]:
    if not isinstance(raw, list):
        raise UnreadablePlanError(f"Expected a list, got {raw!r}.")
    return tuple(read(item) for item in raw)


def _whole(raw: object) -> int:
    # In Python a bool is an int, but true is not a minute.
    if not isinstance(raw, int) or isinstance(raw, bool):
        raise UnreadablePlanError(f"Expected a whole number, got {raw!r}.")
    return raw


def _flag(raw: object) -> bool:
    if not isinstance(raw, bool):
        raise UnreadablePlanError(f"Expected true or false, got {raw!r}.")
    return raw


def _text(raw: object) -> str:
    if not isinstance(raw, str):
        raise UnreadablePlanError(f"Expected text, got {raw!r}.")
    return raw
