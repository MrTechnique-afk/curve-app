"""What Curve can ask for. The names and answers are the ones live/api.mjs and live/link.mjs use."""

import re

from . import arrangement
from .envelopes import prepare, read_all, write
from .errors import Refused
from .objects import children, is_there, numbers, read, track_of
from .text import beats_from, length_from, lines_from
from .version import VERSION

OLDEST_LIVE = (12, 4)
MAX_UNDO = 50


def _song_meter(song):
    return song.signature_numerator, song.signature_denominator


def _whole_number(value, name, low, high):
    if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
        raise Refused("%s must be a whole number from %d to %d" % (name, low, high))
    return value


def _as_one_step(write):
    """Makes all that `write` changes one step in Live's Undo, apart from what the user did before and after it."""

    def run(script, args):
        script.song.end_undo_step()
        try:
            result = write(script, args)
            if hasattr(result, "send"):
                result = yield from result
            return result
        finally:
            script.song.end_undo_step()

    return run


# --- Finding things ---


def _track_at(song, index):
    if index >= len(song.tracks):
        raise Refused("there is no such track")
    track = song.tracks[index]
    if track.is_foldable:
        raise Refused("a group track has no clips")
    if track.is_frozen:
        raise Refused("the track is frozen")
    return track


def _slot_at(song, path):
    match = re.fullmatch(r"t(\d+)/s(\d+)", str(path))
    if not match:
        raise Refused("this is not the place of a Session clip")
    track_index, scene = int(match[1]), int(match[2])
    if track_index >= len(song.tracks) or scene >= len(song.scenes):
        raise Refused("no clip at path %s" % path)
    slots = children(song.tracks[track_index], "clip_slots")
    if not slots[scene].has_clip:
        raise Refused("no clip at path %s" % path)
    return song.tracks[track_index], slots[scene].clip


# --- Reading ---


def connect(script, args):
    app = script.app
    live = "%d.%d.%d" % (app.get_major_version(), app.get_minor_version(), app.get_bugfix_version())
    return {"scriptVersion": VERSION, "abletonLiveVersion": live, "start": script.start}


def live_api(script, args):
    return read(script.song, args)


def read_clip(script, args):
    track, clip = _slot_at(script.song, args.get("path"))
    answer = {"id": str(numbers.of(clip)), "path": args["path"]}
    if args.get("include") == ["envelopes"]:
        answer["envelopes"] = read_all(track, clip)
        if clip.has_envelopes and not answer["envelopes"]:
            answer["onlyOther"] = True
    elif args.get("include") == ["notes"]:
        answer["notes"] = _notes(clip)
    return answer


def _notes(clip):
    if not clip.is_midi_clip:
        raise Refused("this is an audio clip")
    # Notes can lie outside the part that plays, also before its start.
    found = clip.get_notes_extended(0, 128, -1e6, 2e6)
    return [
        {"time": note.start_time, "pitch": note.pitch, "length": note.duration, "velocity": note.velocity}
        for note in found if not note.mute
    ]


# --- Changing ---


@_as_one_step
def create_clip(script, args):
    song = script.song
    match = re.fullmatch(r"t(\d+)(?:/s(\d+)|\[(.+)\])", str(args.get("path")))
    meter = re.fullmatch(r"(\d+)/(\d+)", str(args.get("timeSignature", "%d/%d" % _song_meter(song))))
    if not match or not meter:
        raise Refused("this place or time signature is not one that Curve knows")
    meter = (int(meter[1]), int(meter[2]))
    length = length_from(args.get("length"), meter)
    track = _track_at(song, int(match[1]))
    if not track.has_midi_input:
        raise Refused("Curve can only make clips on MIDI tracks")
    if match[2] is not None:
        clip = _clip_in_slot(song, track, int(match[2]), length)
    else:
        clip = _clip_in_arrangement(track, beats_from(match[3], _song_meter(song)), length)
    if not is_there(clip):
        raise Refused("Live made no clip")
    clip.signature_numerator, clip.signature_denominator = meter
    clip.name = str(args.get("name", ""))
    clip.looping = bool(args.get("looping", True))
    return {"id": str(numbers.of(clip)), "path": args["path"]}


def _clip_in_slot(song, track, scene, length):
    if scene > len(song.scenes):
        raise Refused("there is no such scene")
    if scene < len(song.scenes) and track.clip_slots[scene].has_clip:
        raise Refused("there is a clip already")
    if scene == len(song.scenes):
        song.create_scene(-1)
    slot = track.clip_slots[scene]
    slot.create_clip(length)
    return slot.clip


def _clip_in_arrangement(track, start, length):
    # Curve rounds to a millionth of a beat, so a clip that only just touches is not in the way.
    if any(min(c.end_time, start + length) - max(c.start_time, start) > 1e-5 for c in track.arrangement_clips):
        raise Refused("there is a clip already")
    return track.create_midi_clip(start, length)


@_as_one_step
def update_clip(script, args):
    song = script.song
    clip = numbers.find(args.get("id"))
    if clip is None or not hasattr(clip, "is_midi_clip"):
        raise Refused("this clip is not in Live any more")
    track = track_of(clip)
    if track.is_frozen:
        raise Refused("the track is frozen")
    # A clip in a take lane is not on the track's own line of clips.
    in_arrangement = bool(clip.is_arrangement_clip)
    if in_arrangement and not any(clip == other for other in track.arrangement_clips):
        raise Refused("this clip is in a take lane, where Live has no automation")
    if args.get("arrangementSplit") is not None:
        if not in_arrangement:
            raise Refused("only a clip in the Arrangement can be split")
        meter = _song_meter(song)
        return arrangement.split(song, track, clip, [beats_from(part.strip(), meter) for part in args["arrangementSplit"].split(",")])
    lines = lines_from(args.get("envelopes") or "")
    app = script.app
    if (app.get_major_version(), app.get_minor_version()) < OLDEST_LIVE:
        raise Refused("writing automation needs Live 12.4 or later")
    meter = (clip.signature_numerator, clip.signature_denominator)
    if in_arrangement:
        return arrangement.write_automation(song, track, clip, lines, meter)
    if clip.is_audio_clip and not clip.warping:
        raise Refused("an unwarped audio clip does not play automation")
    entry = {"id": str(numbers.of(clip))}
    write(clip, prepare(track, lines, meter, entry), entry)
    return entry


def manage(script, args):
    song = script.song
    if args.get("action") != "undo":
        raise Refused("Curve can only undo")
    steps = _whole_number(args.get("steps"), "steps", 1, MAX_UNDO)
    undone = 0
    while undone < steps and song.can_undo:
        song.undo()
        undone += 1
    if undone == 0:
        raise Refused("nothing to undo")
    return {"undone": undone, "canUndo": bool(song.can_undo)}


def playback(script, args):
    song = script.song
    action = args.get("action")
    if action == "stop":
        song.stop_playing()
    elif action == "play-scene":
        match = re.fullmatch(r"s(\d+)", str(args.get("path")))
        if not match or int(match[1]) >= len(song.scenes):
            raise Refused("there is no such scene")
        song.scenes[int(match[1])].fire()
    elif action == "play-arrangement":
        if args.get("startTime") is not None:
            song.start_time = beats_from(args["startTime"], _song_meter(song))
        song.back_to_arranger = False
        song.start_playing()
    else:
        raise Refused("Curve cannot do that")
    return {"playing": action != "stop"}


TOOLS = {
    "ppal-connect": connect,
    "ppal-live-api": live_api,
    "ppal-read-clip": read_clip,
    "ppal-create-clip": create_clip,
    "ppal-update-clip": update_clip,
    "ppal-manage": manage,
    "ppal-playback": playback,
}
