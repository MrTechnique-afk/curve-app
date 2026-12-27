"""The text forms that Curve uses for places, lengths and automation. engine/notation.mjs writes them."""

import re

from .errors import Refused

SAME_TIME = 1e-9
_TIME = re.compile(r"([1-9]\d*)\|([1-9]\d*(?:\.\d+)?)(?:\+n(\d+(?:\.\d+)?)?/([1-9]\d*))?")
_NUMBER = re.compile(r"[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?")


def beats_from(text, meter):
    """`2|3`, `1|2.5` or `1|1+n/12` as beats, which are quarter notes. `meter` is (4, 4)."""
    match = _TIME.fullmatch(text)
    if not match:
        raise Refused('"%s" is not a time' % text)
    bar, beat, count, part = match.groups()
    numerator, denominator = meter
    position = (int(bar) - 1) * numerator + float(beat) - 1
    if part:
        position += float(count or 1) / int(part) * denominator
    return position * 4.0 / denominator


def length_from(text, meter):
    """`4bar`, or `n6.5/4` for 6.5 quarter notes, as beats."""
    match = re.fullmatch(r"(\d+)bar|n(\d+(?:\.\d+)?)/4", str(text))
    if not match:
        raise Refused('"%s" is not a length' % text)
    beats = int(match[1]) * meter[0] * 4.0 / meter[1] if match[1] else float(match[2])
    if beats <= 0:
        raise Refused("the length must be more than 0")
    return beats


def place_text(beats, meter):
    """A position in the song, for people."""
    position = beats * meter[1] / 4.0
    bar = int(position // meter[0])
    return "%d|%s" % (bar + 1, ("%.3f" % (position - bar * meter[0] + 1)).rstrip("0").rstrip("."))


def lines_from(text):
    """Each `<target>: <automation>` as a pair."""
    lines = []
    for line in str(text).splitlines():
        if not line.strip():
            continue
        target, colon, automation = line.partition(":")
        target = target.strip()
        if not colon or not re.fullmatch(r"\d+|volume|pan|send\d+", target):
            raise Refused("this automation has no control that Curve knows")
        if any(target == other for other, _ in lines):
            raise Refused("one control is there twice")
        lines.append((target, automation.strip()))
    if not lines:
        raise Refused("there is no automation in this request")
    return lines


def points_from(text, meter):
    """Automation such as `1|1 0.2 / 2|1 0.8 ~0.7 3|1 0.3 _ 4|1 1`.

    `/` is a straight line, `_` a jump, and `~0.7` a bend, each on the way to the point after it.
    Returns (time, value, is_jump, bend) for each point.
    """
    words = text.split()
    points = []
    at = 0
    while at < len(words):
        jump, bend = (False, 0.0) if not points else _join(words[at])
        at += 1 if points else 0
        if at + 1 >= len(words):
            raise Refused("the automation stops in the middle of a point")
        time = beats_from(words[at], meter)
        if not _NUMBER.fullmatch(words[at + 1]):
            raise Refused('"%s" is not a value' % words[at + 1])
        if points and time < points[-1][0] - SAME_TIME:
            raise Refused("the points are not in order")
        points.append((time, float(words[at + 1]), jump, bend))
        at += 2
    return points


def _join(word):
    if word in ("/", "_"):
        return word == "_", 0.0
    if re.fullmatch(r"~-?(?:\d+(?:\.\d+)?|\.\d+)", word) and abs(float(word[1:])) <= 1:
        return False, float(word[1:])
    raise Refused('"%s" cannot join two points' % word)
