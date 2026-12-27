"""Numbers and paths for the objects in Live, and reading their values."""

import time

from .errors import Refused

# What an object can contain, by the name Live gives the list or the single object.
CHILD_LISTS = (
    "tracks", "return_tracks", "scenes", "cue_points", "devices", "clip_slots", "arrangement_clips",
    "parameters", "chains", "return_chains", "sends",
)
SINGLE_CHILDREN = ("master_track", "mixer_device", "volume", "panning", "clip")


def is_there(thing):
    """An object that was deleted in Live still exists in Python, but equals None."""
    return thing is not None and bool(thing != None)  # noqa: E711


class Numbers:
    """Gives each object a number for as long as it exists. Numbers are never used twice."""

    def __init__(self):
        # Another number after each start of Live, so that one from before cannot mean another object now.
        self._next = int(time.time()) * 100000
        self._things = {}
        self._numbers = {}
        self._prune_at = 10000

    def of(self, thing):
        # Live can use the address of a deleted object again.
        key = (type(thing).__name__, thing._live_ptr)
        known = self._numbers.get(key)
        if known is not None and is_there(self._things[known]):
            return known
        if known is not None:
            del self._things[known]
        self._next += 1
        self._numbers[key], self._things[self._next] = self._next, thing
        if len(self._things) > self._prune_at:
            self._prune()
        return self._next

    def find(self, number):
        thing = self._things.get(int(number)) if str(number).isdigit() else None
        return thing if is_there(thing) else None

    def _prune(self):
        self._things = {n: thing for n, thing in self._things.items() if is_there(thing)}
        self._numbers = {key: n for key, n in self._numbers.items() if n in self._things}
        self._prune_at = max(10000, 2 * len(self._things))


# One for all Sets that are opened, because this module stays loaded until Live is closed.
numbers = Numbers()


def children(thing, name):
    """The objects in a list of `thing`, or the single object as a list. Empty when it has none."""
    try:
        found = getattr(thing, name)
        if name not in SINGLE_CHILDREN:
            return list(found)
        return [found] if is_there(found) else []
    except (AttributeError, RuntimeError, TypeError):
        # Live raises these for things a kind of object does not have, such as the clips of a group track.
        return []


def path_of(thing):
    """Live's own name for a place, such as `live_set tracks 0 devices 1 parameters 5`. None when it is not known."""
    steps = []
    while True:
        parent = getattr(thing, "canonical_parent", None)
        if not is_there(parent):
            # Only the Set itself has nothing around it.
            return " ".join(["live_set"] + steps[::-1]) if hasattr(thing, "tracks") else None
        step = _step_to(parent, thing)
        if step is None:
            return None
        steps.append(step)
        thing = parent


def _step_to(parent, thing):
    for name in SINGLE_CHILDREN + CHILD_LISTS:
        for index, child in enumerate(children(parent, name)):
            if child == thing:
                return name if name in SINGLE_CHILDREN else "%s %d" % (name, index)
    return None


def track_of(thing):
    """The track around a clip, a device or a parameter: the last step before the Set. None for the Set itself."""
    while True:
        parent = getattr(thing, "canonical_parent", None)
        if not is_there(parent):
            return None
        if not is_there(getattr(parent, "canonical_parent", None)):
            return thing
        thing = parent


def value_of(thing, name):
    """A property as plain data, or None when the object has no such property."""
    if name.startswith("_"):
        return None
    try:
        value = getattr(thing, name)
        if name == "warp_markers":
            return {"warp_markers": [{"beat_time": m.beat_time, "sample_time": m.sample_time} for m in value]}
        if name == "value_items":
            return [str(item) for item in value]
    except (AttributeError, RuntimeError, TypeError):
        return None
    if isinstance(value, str):
        return value
    if isinstance(value, int):
        # Live's own kinds of number, and True and False.
        return int(value)
    return value if isinstance(value, float) else None


# --- Many reads in one request ---

STARTS = {
    "live_set": lambda song: song,
    "live_set view selected_parameter": lambda song: song.view.selected_parameter,
    "live_set view selected_track": lambda song: song.view.selected_track,
    "live_set view selected_scene": lambda song: song.view.selected_scene,
}


def read(song, args):
    path = args.get("path", "live_set")
    if path not in STARTS:
        raise Refused("this place cannot be read")
    thing = STARTS[path](song)
    first = numbers.of(thing) if is_there(thing) else 0
    results = []
    for operation in args.get("operations", []):
        if operation.get("type") == "set-id":
            # An unknown number changes nothing, and the answer shows that.
            thing = numbers.find(operation.get("value")) or thing
            results.append(str(numbers.of(thing) if is_there(thing) else 0))
        elif is_there(thing):
            results.append(_operate(thing, operation))
        else:
            results.append({"exists": False, "get-child-ids": []}.get(operation.get("type")))
    return {"path": path, "id": str(first), "results": results}


def _operate(thing, operation):
    kind, name = operation.get("type"), operation.get("property")
    if kind == "exists":
        return True
    if kind == "get-field" and name == "path":
        return path_of(thing)
    if kind == "get-child-ids":
        return ["id %d" % numbers.of(child) for child in children(thing, name)]
    if kind in ("get", "get-property"):
        return value_of(thing, name)
    if kind == "call" and operation.get("method") == "str_for_value":
        try:
            return str(thing.str_for_value(float(operation["args"][0])))
        except (AttributeError, RuntimeError):
            return None
    raise Refused("this cannot be asked of Live")
