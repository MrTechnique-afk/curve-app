"""Runs a real control surface script outside Ableton Live: Curve's own, or Producer Pal's.

Usage: python3 fake_live.py <folder with the script's folder> <seconds between ticks> <Live's version> <script> [port]

The `Live` module and the song are stand-ins. Every attribute is asked of live-model.mjs, one JSON line
out on stdout and one back on stdin, so everything sees one Live Set.
"""

import importlib
import json
import sys
import time
import types

sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[1])
channel, sys.stdout = sys.stdout, sys.stderr


def ask(request):
    channel.write(json.dumps(request) + "\n")
    channel.flush()
    line = sys.stdin.readline()
    if not line:
        sys.exit(0)
    reply = json.loads(line)
    if "error" in reply:
        raise RuntimeError(reply["error"])  # as Live does
    return reply


class Coefficients:
    def __init__(self, x1, y1, x2, y2):
        self.x1, self.y1, self.x2, self.y2 = x1, y1, x2, y2


class Event:
    def __init__(self, time, value, control_coefficients=None):
        self.time, self.value = time, value
        self.control_coefficients = control_coefficients or Coefficients(0.5, 0.5, 0.5, 0.5)


class Thing:
    """One object in the Live Set."""

    def __init__(self, ident, kind):
        self.__dict__.update(_ident=ident, _kind=kind, _live_ptr=ident)

    def __eq__(self, other):
        if other is None:
            # What was deleted in Live equals None.
            return not ask({"object": self._ident, "kind": self._kind, "name": "__exists__"})["value"]
        return isinstance(other, Thing) and other._ident == self._ident

    def __setattr__(self, name, value):
        ask({"object": self._ident, "kind": self._kind, "name": name, "set": value})

    def __hash__(self):
        return hash(self._ident)

    def __getattr__(self, name):
        if name.startswith("_"):
            raise AttributeError(name)
        request = {"object": self._ident, "kind": self._kind, "name": name}
        reply = ask(request)
        if reply.get("missing"):
            raise AttributeError(name)
        if reply.get("method"):
            return lambda *args: decode(ask(dict(request, args=[encode(a) for a in args])).get("value"))
        return decode(reply.get("value"))


def encode(value):
    if isinstance(value, Thing):
        return {"object": value._ident}
    if isinstance(value, Event):
        c = value.control_coefficients
        return {"time": value.time, "value": value.value, "c": [c.x1, c.y1, c.x2, c.y2]}
    return value


def decode(value):
    if isinstance(value, list):
        return [decode(item) for item in value]
    if isinstance(value, dict):
        if "pitch" in value:
            return types.SimpleNamespace(**value)
        if "time" in value:
            return Event(value["time"], value["value"], Coefficients(*value["c"]))
        return Thing(value["object"], value["kind"])
    return value


VERSION = sys.argv[3].split(".")
application = types.SimpleNamespace(
    get_major_version=lambda: int(VERSION[0]),
    get_minor_version=lambda: int(VERSION[1]),
    get_bugfix_version=lambda: int(VERSION[2]),
)

Live = types.ModuleType("Live")
Live.Application = types.SimpleNamespace(get_application=lambda: application)
Live.Envelope = types.ModuleType("Live.Envelope")
Live.Envelope.EnvelopeEvent = Event
Live.Envelope.EnvelopeEventControlCoefficients = Coefficients
sys.modules["Live"] = Live
sys.modules["Live.Envelope"] = Live.Envelope

script = importlib.import_module(sys.argv[4])
if len(sys.argv) > 5:
    importlib.import_module(sys.argv[4] + ".script").PORTS = (int(sys.argv[5]),)

control_surface = types.SimpleNamespace(
    song=lambda: Thing(0, "Song"),
    log_message=lambda text: sys.stderr.write(text + "\n"),
    show_message=lambda text: None,
    request_rebuild_midi_map=lambda: None,
)
bridge = script.create_instance(control_surface)
channel.write(json.dumps({"port": bridge.port}) + "\n")
channel.flush()
tick = float(sys.argv[2])
while True:
    bridge.update_display()
    time.sleep(tick)
