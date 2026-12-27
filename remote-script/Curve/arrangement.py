# Parts of this file are adapted from Producer Pal 2.6.1, Copyright (c) 2025-2026 Adam Murray and
# Producer Pal contributors, MIT License. The full text is in LICENSE.txt in this folder.

"""Clips and automation in the Arrangement.

Live has no direct way to write automation there. It writes it only when a Session clip that has automation
is copied to the Arrangement, and that copy takes the place of the clip under it. So the clip is first copied
to an empty place after the end ("parked"), then the automation is copied in, and then the clip is copied back.
Copying a clip that is in the Arrangement leaves the automation there alone.

Live crashes when a clip from the Arrangement is copied to a place where another clip is. Every function here
therefore empties the place first.
"""

import math
import os

from .envelopes import add_detail, prepare, write
from .errors import Refused
from .objects import children, is_there, numbers
from .text import place_text

SILENCE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "silence.wav")
# Closer than this is the same place.
SAME = 0.001
BAR = 4
# Space between the clips of the user and those that are only there during a split.
WORK_GAP = 100
NO_AUTOMATION = 0


# --- Clips that are only there for a moment ---


class Scratch:
    """An empty Session clip on the track, in the last scene or in a scene that is added for it."""

    def __init__(self, song, track, length):
        self._song, self._slot, self._scene = song, None, None
        if not _last_scene(song).is_empty:
            song.create_scene(-1)
            self._scene = _last_scene(song)
        try:
            self._slot = track.clip_slots[len(song.scenes) - 1]
            self.clip = self._make(track, length)
        except Exception:
            self.remove()
            raise

    def _make(self, track, length):
        if track.has_midi_input:
            self._slot.create_clip(length)
        else:
            # An audio track takes only audio clips, and this one must be warped to have automation.
            self._slot.create_audio_clip(SILENCE)
            self._slot.clip.warping = True
            self._slot.clip.looping = True
            self._slot.clip.loop_end = length
        if not self._slot.has_clip:
            raise Refused("Live made no clip to work with")
        return self._slot.clip

    def remove(self):
        """Returns what is left behind, or None."""
        try:
            if is_there(self._slot) and self._slot.has_clip:
                self._slot.delete_clip()
            if is_there(self._scene):
                self._song.delete_scene(list(self._song.scenes).index(self._scene))
        except Exception as error:
            return "an empty clip or scene that Curve needed is still at the end of the Session (%s); delete it" % error
        return None


def _last_scene(song):
    return song.scenes[len(song.scenes) - 1]


def _last_end(song, track):
    """The end of the last clip on the track, or of the song."""
    clips = [clip for lane in [track] + children(track, "take_lanes") for clip in lane.arrangement_clips]
    return max([song.song_length] + [clip.end_time for clip in clips])


def _copy(track, clip, at):
    if clip.is_arrangement_clip:
        end = at + clip.end_time - clip.start_time
        if any(min(other.end_time, end) - max(other.start_time, at) > SAME for other in track.arrangement_clips):
            # Going on would crash Live.
            raise RuntimeError("another clip is in the way")
    copy = track.duplicate_clip_to_arrangement(clip, at)
    if not is_there(copy):
        raise RuntimeError("Live made no copy")
    return copy


# --- Automation ---


def write_automation(song, track, clip, lines, meter):
    """Write lines over the length of a clip. Yields between its parts, so that Live gets a turn."""
    entry = {"id": str(numbers.of(clip)), "envelopes": 0}
    ready = prepare(track, lines, meter, entry, can_clear=False)
    if not ready:
        return _unchanged(entry)
    start, end = clip.start_time, clip.end_time
    scratch = Scratch(song, track, end - start)
    try:
        if write(scratch.clip, ready, entry) == 0:
            return _unchanged(entry)
        yield
        # The user could have done anything meanwhile.
        if not (is_there(clip) and is_there(scratch.clip) and (clip.start_time, clip.end_time) == (start, end)):
            add_detail(entry, "the clip was changed at the same moment")
            return _unchanged(entry)
        if _stamp(song, track, clip, scratch.clip, entry):
            yield
            _check_lanes(track, ready, entry)
    finally:
        left = scratch.remove()
        if left:
            add_detail(entry, left)
    return entry


def _unchanged(entry):
    entry["envelopes"] = 0
    add_detail(entry, "the clip and its lane are unchanged")
    return entry


def _stamp(song, track, clip, source, entry):
    """Copy the automation of `source` over the clip, and put the clip back. Returns whether it was copied."""
    start = clip.start_time
    try:
        parked = _copy(track, clip, (math.ceil(_last_end(song, track) / BAR) + 1) * BAR)
    except Exception as error:
        entry["envelopes"] = 0
        add_detail(entry, "not written: the clip could not be copied (%s); the clip and its lane are unchanged" % error)
        return False
    # From here on, the parked copy may be the only one that has the clip's content.
    try:
        stamped = _copy(track, source, start)
    except Exception as error:
        if is_there(clip):
            entry["envelopes"] = 0
            add_detail(entry, "not written: Live did not copy the automation (%s); the clip is unchanged" % error)
            _delete_parked(song, track, parked, entry)
            return False
        stamped = None
    try:
        if stamped is not None:
            track.delete_clip(stamped)
        back = _copy(track, parked, start)
    except Exception as error:
        entry["id"] = str(numbers.of(parked))
        add_detail(entry, "couldn't put the clip back (%s); it is at %s now, so move it to %s" % (
            error, _place(song, parked.start_time), _place(song, start)))
        return True
    entry["id"] = str(numbers.of(back))
    _delete_parked(song, track, parked, entry)
    return True


def _delete_parked(song, track, parked, entry):
    try:
        track.delete_clip(parked)
    except Exception as error:
        add_detail(entry, "left a copy of the clip parked at %s (%s); delete it" % (_place(song, parked.start_time), error))


def _place(song, beats):
    return place_text(beats, (song.signature_numerator, song.signature_denominator))


def _check_lanes(track, ready, entry):
    """With Options > Lock Envelopes on, Live copies the clip without its automation and says nothing.

    That shows only on a control that had no automation before, and only while the track plays the Arrangement.
    """
    if track.playing_slot_index != -1:
        return
    if any(int(control.automation_state) == NO_AUTOMATION for _, control, _ in ready if is_there(control)):
        entry["envelopes"] = 0
        add_detail(entry, "not written to the lane: Live copied no automation, as it does while Options > Lock Envelopes is on")


# --- Splitting ---


def split(song, track, clip, positions):
    """Cut a clip at these positions. Returns the clips that are in its place then."""
    start, end = clip.start_time, clip.end_time
    cuts = sorted({at for at in positions if start + SAME < at < end - SAME})
    if not cuts:
        raise Refused("no cut is inside the clip, so nothing changed")
    length = end - start
    edges = [start] + cuts + [end]
    work = _last_end(song, track) + WORK_GAP
    try:
        whole = _copy(track, clip, work)
    except RuntimeError as error:
        raise Refused("the clip could not be copied, so nothing changed (%s)" % error)
    # The first part stays where it is. Everything after it is now empty.
    _erase(song, track, cuts[0], end)
    # Each middle part is cut out of a copy of its own. What cannot be done stays with the last part.
    last = 1
    problem = None
    for last in range(1, len(cuts)):
        part = None
        try:
            at = work + last * (length + BAR)
            part = _copy(track, whole, at)
            _erase(song, track, at, at + edges[last] - start)
            _erase(song, track, at + edges[last + 1] - start, at + length)
            part = _clips_in(track, at, at + length)[0]
            _copy(track, part, edges[last])
            track.delete_clip(part)
        except Exception as error:
            problem = "the clip was cut at %d of %d places (%s)" % (last, len(cuts), error)
            if is_there(part):
                track.delete_clip(part)
            break
    else:
        last = len(cuts)
    _erase(song, track, work, work + edges[last] - start)
    rest = _clips_in(track, work, work + length)[0]
    _copy(track, rest, edges[last])
    track.delete_clip(rest)
    pieces = [{"id": str(numbers.of(piece))} for piece in _clips_in(track, start, end)]
    if problem:
        pieces[0]["detail"] = problem
    return pieces


def _clips_in(track, start, end):
    return [clip for clip in track.arrangement_clips if clip.start_time > start - SAME and clip.end_time < end + SAME]


def _erase(song, track, start, end):
    """Empty a part of the track, without moving anything. A new clip shortens those it covers."""
    if end - start <= SAME:
        return
    if track.has_midi_input:
        track.delete_clip(track.create_midi_clip(start, end - start))
        return
    scratch = Scratch(song, track, end - start)
    try:
        track.delete_clip(_copy(track, scratch.clip, start))
    finally:
        scratch.remove()
