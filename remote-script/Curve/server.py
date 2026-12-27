# Parts of this file are adapted from Producer Pal 2.6.1, Copyright (c) 2025-2026 Adam Murray and
# Producer Pal contributors, MIT License. The full text is in LICENSE.txt in this folder.

"""The small web server through which Curve reaches this script. It answers this computer only, and no web page."""

import json
import selectors
import socket
import sys
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Lock, Thread
from urllib.parse import parse_qs, urlsplit

LOOPBACK_HOSTS = ("127.0.0.1", "localhost", "::1")
MAX_BODY_BYTES = 8 * 1024 * 1024
MAX_TIMEOUT_MS = 55000


class Server:
    """Takes the first port that is free. `answer(path, args, timeout_ms)` returns the status and the body."""

    def __init__(self, ports, answer, log):
        self._ports, self._answer, self._log = tuple(ports), answer, log
        self._server = self._selector = None
        self.port = None

    def start(self):
        for port in self._ports:
            if _is_taken(port):
                continue
            try:
                self._server = _HTTPServer(("127.0.0.1", port), _Handler)
            except OSError as error:
                self._log("port %s cannot be used: %s" % (port, error))
                continue
            self.port = port
            break
        else:
            self._log("no port is free from %s to %s" % (self._ports[0], self._ports[-1]))
            return
        # select.select fails for file numbers above 1023, and Live has many files open.
        self._selector = selectors.DefaultSelector()
        self._selector.register(self._server.socket, selectors.EVENT_READ)
        self._server.answer, self._server.log = self._answer, self._log
        Thread(target=self._serve, name="Curve", daemon=True).start()
        self._log("listening on 127.0.0.1:%s" % self.port)

    def stop(self):
        if self._server is None:
            return
        self._server.shutdown()
        self._server.server_close()
        self._selector.close()
        self._server = self._selector = None

    def busy(self):
        """Whether a request is being answered or waits to be accepted. Never blocks."""
        if self._server is None:
            return False
        if self._server.in_progress():
            return True
        try:
            return bool(self._selector.select(timeout=0))
        except (OSError, ValueError):
            return False

    def _serve(self):
        try:
            self._server.serve_forever(poll_interval=0.2)
        except Exception:
            self._log("the server stopped:\n" + traceback.format_exc())


class _HTTPServer(ThreadingHTTPServer):
    # On Windows this would let two programs use one port.
    allow_reuse_address = sys.platform != "win32"
    daemon_threads = True
    request_queue_size = 32

    def __init__(self, *args, **kwargs):
        self._active = set()
        self._lock = Lock()
        self._accepting = False
        super().__init__(*args, **kwargs)

    def server_activate(self):
        super().server_activate()
        # So that accept() does not wait for a caller that has gone again.
        self.socket.settimeout(0.5)

    def in_progress(self):
        with self._lock:
            return self._accepting or bool(self._active)

    def get_request(self):
        self._accepting = True
        try:
            request, address = super().get_request()
            with self._lock:
                self._active.add(request)
            return request, address
        finally:
            self._accepting = False

    def shutdown_request(self, request):
        with self._lock:
            self._active.discard(request)
        super().shutdown_request(request)


class _Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 10

    def do_GET(self):
        if self._is_allowed():
            if self._path() == "/ping":
                self._reply("/ping", {}, None)
            else:
                self._send(405, {"error": "This needs POST."})

    def do_POST(self):
        if not self._is_allowed():
            return
        # A web page cannot send this type without asking first, and it is never told yes.
        if (self.headers.get("Content-Type") or "").split(";")[0].strip().lower() != "application/json":
            self._send(415, {"error": "The request must be JSON."})
            return
        length = (self.headers.get("Content-Length") or "").strip()
        if not (length.isascii() and length.isdigit()):
            self._send(411, {"error": "The request does not say how long it is."})
            return
        if int(length) > MAX_BODY_BYTES:
            self._send(413, {"error": "The request is too large."})
            return
        try:
            args = json.loads(self.rfile.read(int(length)).decode("utf-8"))
        except (ValueError, RecursionError):
            args = None
        if not isinstance(args, dict):
            self._send(400, {"error": "The request must be a JSON object."})
            return
        self._reply(self._path(), args, self._timeout_ms())

    def _path(self):
        return urlsplit(self.path).path

    def _timeout_ms(self):
        text = parse_qs(urlsplit(self.path).query).get("timeoutMs", [""])[0]
        return min(int(text), MAX_TIMEOUT_MS) if text.isascii() and text.isdigit() and int(text) > 0 else None

    def _is_allowed(self):
        """Browsers send one of these two headers with nearly every request, and Curve's server neither."""
        if self.headers.get("Origin") is not None or self.headers.get("Sec-Fetch-Site") is not None:
            self._send(403, {"error": "Web pages cannot use this."})
            return False
        # Another name means a web page that points its own name at this computer.
        if _host_name(self.headers.get("Host")) not in LOOPBACK_HOSTS:
            self._send(403, {"error": "This only answers this computer."})
            return False
        return True

    def _reply(self, path, args, timeout_ms):
        try:
            status, body = self.server.answer(path, args, timeout_ms)
        except Exception as error:
            self.server.log("a request failed:\n" + traceback.format_exc())
            status, body = 500, {"error": "%s: %s" % (type(error).__name__, error)}
        self._send(status, body)

    def _send(self, status, body):
        data = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        # A connection that stays open would outlive this script when another Set is opened.
        self.send_header("Connection", "close")
        self.close_connection = True
        self.end_headers()
        self.wfile.write(data)

    def log_request(self, code="-", size="-"):
        pass

    def log_message(self, text, *args):
        self.server.log(text % args)


def _is_taken(port):
    """Binding alone does not show it when another program listens on all addresses."""
    try:
        socket.create_connection(("127.0.0.1", port), timeout=0.25).close()
        return True
    except OSError:
        return False


def _host_name(host):
    try:
        return urlsplit("//" + host).hostname if host else None
    except ValueError:
        return None
