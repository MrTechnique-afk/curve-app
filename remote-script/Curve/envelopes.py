# Parts of this file are adapted from Producer Pal 2.6.1, Copyright (c) 2025-2026 Adam Murray and
# Producer Pal contributors, MIT License. The full text is in LICENSE.txt in this folder.

"""Automation in Session clips.

Only Live's Python API reaches it, and only in Session clips. Values are the parameter's own, from its
`min` to its `max`. Times are beats from the start of the clip.

A curve belongs to the event that it starts from. Live stores it as x1, y1, x2, y2 of a cubic Bezier in
a box from 0 to 1, and 0.5 four times is a straight line.
"""

import re

from .errors import Refused
from .objects import children, numbers, track_of
from .text import points_from

MAX_POINTS = 1000
# Live keeps events after the end of the clip.
END = 1e6
JUST_AFTER = 1e-6
STRAIGHT = (0.5, 0.5, 0.5, 0.5)
# `automation_state` of a control that was moved by hand, so that its automation is off.
OVERRIDDEN = 2


# --- Finding controls ---


def find_control(track, target):
    """The parameter a line names. It must be on the clip's own track."""
    if target.isdigit():
        control = numbers.find(target)
        if control is None or not hasattr(control, "automation_state"):
            raise Refused("no Live object with id %s" % target)
        if track_of(control) != track:
            raise Refused("id %s is not on the clip's track" % target)
        return control
    mixer = track.mixer_device
    if target in ("volume", "pan"):
        return mixer.volume if target == "volume" else mixer.panning
    sends = children(mixer, "sends")
    index = int(re.fullmatch(r"send(\d+)", target)[1])
    if index >= len(sends):
        raise Refused("the track has no such send")
    return sends[index]


def _controls(holder):
    """Every parameter of the mixer and the devices of a track or a chain."""
    mixer = holder.mixer_device
    for name in ("volume", "panning", "sends"):
        for control in children(mixer, name):
            yield control
    for device in children(holder, "devices"):
        for control in children(device, "parameters"):
            yield control
        for name in ("chains", "return_chains"):
            for chain in children(device, name):
                for control in _controls(chain):
                    yield control


# --- Reading ---


def read_all(track, clip):
    """The automation of every control in a clip."""
    if not clip.has_envelopes:
        return []
    found = []
    for control in _controls(track):
        envelope = clip.automation_envelope(control)
        if envelope is not None:
            events = [_event_as_data(event) for event in _events(envelope)]
            found.append({"id": str(numbers.of(control)), "parameter": control.name, "eventCount": len(events), "events": events})
    return found


def _events(envelope):
    """(time, value, curve) of each event. `event.value` has another unit, so the value is asked for by time."""
    events = list(envelope.events_in_range(0, END))
    found = []
    for i, event in enumerate(events):
        # At a jump there are two events at one time, and `value_at_time` gives the first.
        is_second = i > 0 and events[i - 1].time == event.time
        c = event.control_coefficients
        found.append((event.time, envelope.value_at_time(event.time + (JUST_AFTER if is_second else 0)), (c.x1, c.y1, c.x2, c.y2)))
    return found


def _event_as_data(event):
    time, value, curve = event
    data = {"time": time, "value": value}
    if curve != STRAIGHT:
        data["coefficients"] = list(curve)
    return data


# --- Writing ---


def prepare(track, lines, meter, entry, can_clear=True):
    """Check each line before anything is changed. The reason for one that cannot be written goes to `entry`.

    Returns (target, parameter, events) for the others. No events means that the automation is taken away.
    """
    ready = []
    for target, text in lines:
        try:
            control = find_control(track, target)
            if any(control == other for _, other, _ in ready):
                raise Refused("this control is there twice")
            if text == "" and not can_clear:
                raise Refused("not cleared: automation in the Arrangement cannot be cleared")
            ready.append((target, control, _checked_events(control, text, meter) if text else []))
        except Refused as reason:
            _note(entry, target, reason)
    return ready


def write(clip, ready, entry):
    """Write what `prepare` returned into a Session clip. `entry` gets how many were written."""
    entry["envelopes"] = 0
    for target, control, events in ready:
        # Read first, because it changes when the automation is turned on again.
        was_overridden = int(control.automation_state) == OVERRIDDEN
        try:
            if events:
                _replace(clip, control, events)
            elif clip.automation_envelope(control) is not None:
                clip.clear_envelope(control)
        except Refused as reason:
            _note(entry, target, reason)
            continue
        entry["envelopes"] += 1
        if events and was_overridden:
            _note(entry, target, "re-enabled its automation, which was overridden")
    return entry["envelopes"]


def _note(entry, target, text):
    add_detail(entry, 'envelope "%s": %s' % (target, text))


def add_detail(entry, text):
    entry["detail"] = "%s; %s" % (entry["detail"], text) if entry.get("detail") else text


def _checked_events(control, text, meter):
    if not control.is_enabled:
        raise Refused("parameter is disabled or controlled by a macro")
    points = points_from(text, meter)
    if len(points) > MAX_POINTS:
        raise Refused("too many points")
    for _, value, _, _ in points:
        if not control.min <= value <= control.max:
            raise Refused("value %s is outside %s..%s" % (value, control.min, control.max))
    return _events_from(points)


def _replace(clip, control, events):
    """Put these events in the place of the old automation. If Live refuses, the old automation is put back."""
    old = clip.automation_envelope(control)
    try:
        saved = _events(old) if old is not None else None
    except Exception as error:
        raise Refused("the automation that is there could not be read, so nothing changed (%s)" % error)
    try:
        if old is not None:
            clip.clear_envelope(control)
        _create(clip.create_automation_envelope(control), events)
        control.re_enable_automation()
    except Exception as error:
        raise Refused("Live refused the automation (%s); %s" % (error, _put_back(clip, control, saved)))


def _put_back(clip, control, saved):
    try:
        clip.clear_envelope(control)
    except Exception:
        return "the envelope may be partly written"
    if saved is None:
        return "nothing was written"
    try:
        _create(clip.create_automation_envelope(control), saved)
        return "the old envelope was kept"
    except Exception:
        return "the old automation was lost"


def _create(envelope, events):
    """The last time first, because Live straightens the curve of an event that has none after it yet.

    Events at one time stay in order, because Live adds each after those that are there.
    """
    from Live.Envelope import EnvelopeEvent, EnvelopeEventControlCoefficients

    times = []
    for event in events:
        if times and times[-1][0][0] == event[0]:
            times[-1].append(event)
        else:
            times.append([event])
    for group in reversed(times):
        for time, value, curve in group:
            if curve == STRAIGHT:
                envelope.create_event(EnvelopeEvent(time, value))
            else:
                envelope.create_event(EnvelopeEvent(time, value, EnvelopeEventControlCoefficients(*curve)))


def _events_from(points):
    """Points as Live's events. A jump is two events at one time."""
    events = []

    def add(time, value):
        # Live drops an event that repeats the one before it.
        if not events or events[-1][:2] != (time, value):
            events.append((time, value, STRAIGHT))

    for i, (time, value, is_jump, bend) in enumerate(points):
        if i and is_jump:
            add(time, points[i - 1][1])
        elif i and bend and value != points[i - 1][1]:
            events[-1] = events[-1][:2] + (curve_from(bend, value > points[i - 1][1]),)
        add(time, value)
    return events


def curve_from(bend, is_rising):
    """A bend from -1 to 1 as Live's four numbers. A bend above 0 goes above the straight line."""
    t = abs(bend)
    if (bend > 0) == is_rising:
        curve = (0.25 - 0.25 * t, 0.25 + 0.75 * t, 0.75 - 0.75 * t, 0.75 + 0.25 * t)
    else:
        curve = (0.25 + 0.75 * t, 0.25 - 0.25 * t, 0.75 + 0.25 * t, 0.75 - 0.75 * t)
    return tuple(round(n, 6) for n in curve)
