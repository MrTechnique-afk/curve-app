# Parts of this file are adapted from Producer Pal 2.6.1, Copyright (c) 2025-2026 Adam Murray and
# Producer Pal contributors, MIT License. The full text is in LICENSE.txt in this folder.

"""The control surface: a queue of requests that is worked off on Live's main thread."""

import queue
import threading
import time
import traceback

import Live

from .errors import Refused
from .server import Server
from .tools import TOOLS
from .version import VERSION

# Producer Pal uses 3349 to 3358, and Curve's own window 3360 to 3369. Each open Live takes one.
PORTS = tuple(range(3370, 3379))

# A request that began may take this long, whatever time the caller gave it to start.
FINISH_SECONDS = 45.0
DEFAULT_START_SECONDS = 30.0

# While requests keep coming, one turn goes on for up to this long, so that a row of small
# questions does not wait for Live's next turn each time. Without requests a turn ends at once.
TURN_SECONDS = 0.030
QUIET_CHECKS = 15
SLEEP_SECONDS = 0.001


class CurveScript:
    def __init__(self, c_instance):
        self._c_instance = c_instance
        # Live makes this object again at every start and for every Set that is opened.
        self._made = int(time.time() * 1000)
        self._jobs = queue.Queue()
        self._current = None
        self._server = Server(PORTS, self._answer, self.log)
        self._server.start()

    @property
    def port(self):
        return self._server.port

    @property
    def song(self):
        return self._c_instance.song()

    @property
    def start(self):
        """Another text after each start of Live and in each Set, so that Curve knows when its numbers mean nothing any more."""
        return "%s-%s" % (self._made, self.song._live_ptr)

    @property
    def app(self):
        return Live.Application.get_application()

    def log(self, text):
        self._c_instance.log_message("[Curve] " + str(text))

    # --- On a thread of the server, which must not touch Live ---

    def _answer(self, path, args, timeout_ms):
        if path == "/ping":
            return 200, {"curve": True, "scriptVersion": VERSION}
        tool = path[len("/api/tools/"):] if path.startswith("/api/tools/") else ""
        if tool not in TOOLS:
            return 404, {"error": "This script does not know that request."}
        seconds = DEFAULT_START_SECONDS if timeout_ms is None else timeout_ms / 1000.0
        # A little less, so that the caller is still there when it hears that nothing was done.
        job = Job(TOOLS[tool], self, args, max(0.05, seconds - 0.5))
        self._jobs.put(job)
        return job.wait()

    # --- On Live's main thread ---

    def update_display(self):
        """Live calls this about ten times a second. Nothing else here uses the Live API."""
        start = time.monotonic()
        was_busy, quiet = False, 0
        while True:
            self._work()
            # A job that goes on needs Live to have its turn first.
            if self._current is not None:
                return
            if self._server.busy():
                was_busy, quiet = True, 0
            else:
                quiet += 1
                if not was_busy or quiet >= QUIET_CHECKS:
                    return
            if time.monotonic() - start >= TURN_SECONDS:
                return
            time.sleep(SLEEP_SECONDS)

    def _work(self):
        while True:
            if self._current is None:
                try:
                    self._current = self._jobs.get_nowait()
                except queue.Empty:
                    return
            if not self._current.run():
                return
            self._current = None

    def disconnect(self):
        if self._current is not None:
            self._current.stop()
            self._current = None
        self._server.stop()

    # --- What Live expects of every control surface ---

    def connect_script_instances(self, instances):
        pass

    def can_lock_to_devices(self):
        return False

    def lock_to_device(self, device):
        pass

    def unlock_from_device(self, device):
        pass

    def toggle_lock(self):
        pass

    def set_appointed_device(self, device):
        pass

    def suggest_input_port(self):
        return ""

    def suggest_output_port(self):
        return ""

    def suggest_map_mode(self, cc_no, channel):
        return Live.MidiMap.MapMode.absolute

    def supports_pad_translation(self):
        return False

    def show_message(self, message):
        self._c_instance.show_message(message)

    def request_rebuild_midi_map(self):
        self._c_instance.request_rebuild_midi_map()

    def build_midi_map(self, midi_map_handle):
        pass

    def receive_midi(self, midi_bytes):
        pass

    def handle_sysex(self, midi_bytes):
        pass

    def refresh_state(self):
        pass

    def is_extension(self):
        return False


class Job:
    """One request. A tool returns its answer, or is a generator that yields to give Live a turn."""

    def __init__(self, tool, script, args, start_seconds):
        self._tool, self._script, self._args = tool, script, args
        self._start_seconds = start_seconds
        self._expires = time.monotonic() + start_seconds
        self._steps = None
        self._reply = queue.Queue(1)
        # A job either starts or is given up, never both.
        self._lock = threading.Lock()
        self._started = threading.Event()
        self._given_up = False

    def run(self):
        """Do the next part. Returns whether the job is finished."""
        if self._steps is None:
            with self._lock:
                if self._given_up or time.monotonic() >= self._expires:
                    self._given_up = True
                    return True
                self._started.set()
        try:
            if self._steps is None:
                result = self._tool(self._script, self._args)
                if not hasattr(result, "send"):
                    return self._finish(200, {"result": result, "isError": False, "warnings": []})
                self._steps = result
            try:
                next(self._steps)
                return False
            except StopIteration as end:
                return self._finish(200, {"result": end.value, "isError": False, "warnings": []})
        except Refused as error:
            return self._finish(200, {"result": str(error), "isError": True, "warnings": []})
        except Exception as error:
            self._script.log("a request failed:\n" + traceback.format_exc())
            return self._finish(500, {"error": "%s: %s" % (type(error).__name__, error)})

    def stop(self):
        """The Set is being closed in the middle of this job."""
        if self._steps is not None:
            try:
                self._steps.close()
            except Exception:
                self._script.log("a request could not be ended:\n" + traceback.format_exc())
        self._finish(500, {"error": "the Set was closed"})

    def _finish(self, status, body):
        self._reply.put((status, body))
        return True

    def wait(self):
        """Called on the server's thread."""
        if not self._started.wait(self._start_seconds):
            with self._lock:
                if not self._started.is_set():
                    self._given_up = True
                    return 200, {
                        "result": "Live is busy and did not start this, so nothing changed",
                        "isError": True, "warnings": [],
                    }
        try:
            return self._reply.get(timeout=FINISH_SECONDS)
        except queue.Empty:
            return 504, {"error": "Live started this but did not finish it in time.", "errorCode": "timeout"}
