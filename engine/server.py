"""Serves the dashboard to this computer only: http://127.0.0.1:4747"""
import hashlib
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import report
import store

HERE = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(os.path.dirname(HERE), "web")
FILES = {"/": ("index.html", "text/html"), "/app.css": ("app.css", "text/css"), "/app.js": ("app.js", "text/javascript"),
         "/icon.svg": ("icon.svg", "image/svg+xml")}
PORTS = range(4747, 4757)
SYNC_EVERY = 20
QUIT_AFTER = 12 * 3600


def build_id():
    """Changes when the code does, so an updated mod replaces the server an older one left running."""
    seen = hashlib.sha256()
    for folder in (HERE, WEB):
        for name in sorted(os.listdir(folder)):
            path = os.path.join(folder, name)
            if os.path.isfile(path):
                with open(path, "rb") as fh:
                    seen.update(fh.read())
    return seen.hexdigest()[:16]


class Board:
    """Keeps the database fresh while someone is looking, and the last answer ready."""

    def __init__(self):
        self.asked = time.time()
        self.synced = 0
        self.syncing = threading.Lock()
        self.building = threading.Lock()
        self.ready = (None, b"")

    def refresh(self):
        """Reads new history behind the page's back. True while that is under way."""
        if self.syncing.locked():
            return True
        if time.time() - self.synced < SYNC_EVERY or not self.syncing.acquire(blocking=False):
            return False
        threading.Thread(target=self.sync, daemon=True).start()
        return True

    def sync(self):
        try:
            with store.only_one() as mine:
                if mine:
                    db = store.connect()
                    try:
                        store.sync(db)
                    finally:
                        db.close()
            self.build()
        finally:
            self.synced = time.time()
            self.syncing.release()

    def build(self):
        with self.building:
            db = store.connect()
            try:
                # The hour is part of the tag so that a passing reset or midnight redraws the page.
                tag = f'"{store.meta(db, "revision", 0)}-{int(time.time() // 3600)}"'
                if tag != self.ready[0]:
                    self.ready = (tag, json.dumps(report.export(db), separators=(",", ":")).encode())
            finally:
                db.close()

    def data(self, busy):
        """The last answer, at once. Only the first page after a start, or a first read of the history, waits for one."""
        if self.ready[0] is None or (busy and self.first_read()):
            self.build()
        elif not busy:
            threading.Thread(target=self.build, daemon=True).start()
        return self.ready

    @staticmethod
    def first_read():
        db = store.connect()
        try:
            return float(store.meta(db, "progress", 1)) < 1
        finally:
            db.close()


def handler(board, build):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *args):
            pass

        def handle(self):
            try:
                super().handle()
            except ConnectionError:
                pass  # The page was closed or reloaded before its answer arrived.

        def answer(self, status, body=b"", kind="text/plain", **headers):
            self.send_response(status)
            self.send_header("Content-Type", f"{kind}; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-cache")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Cross-Origin-Resource-Policy", "same-origin")
            self.send_header("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; "
                             "img-src 'self' blob: data:; frame-ancestors 'none'")
            for name, value in headers.items():
                self.send_header(name, value)
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            # A website that points its own name at 127.0.0.1 still sends that name here.
            port = self.server.server_address[1]
            if self.headers.get("Host") not in (f"127.0.0.1:{port}", f"localhost:{port}"):
                return self.answer(403, b"This page is only for this computer.")
            path = self.path.partition("?")[0]
            if path == "/health":
                return self.answer(200, json.dumps({"app": "usage-stats", "build": build, "pid": os.getpid()}).encode(),
                                   "application/json")
            board.asked = time.time()
            if path == "/api/data":
                busy = board.refresh()
                tag, body = board.data(busy)
                more = {"ETag": tag, "X-Busy": "1" if busy else "0", "X-Build": build}
                if tag == self.headers.get("If-None-Match"):
                    return self.answer(304, **more)
                return self.answer(200, body, "application/json", **more)
            if path in FILES:
                name, kind = FILES[path]
                with open(os.path.join(WEB, name), "rb") as fh:
                    return self.answer(200, fh.read(), kind)
            return self.answer(404, b"Not found")

    return Handler


def serve():
    store.connect().close()
    board = Board()
    for port in PORTS:
        try:
            server = ThreadingHTTPServer(("127.0.0.1", port), handler(board, build_id()))
            break
        except OSError:
            continue
    else:
        raise SystemExit("Ports 4747 to 4756 are all in use.")
    server.daemon_threads = True
    with open(os.path.join(store.home(), "server.json"), "w") as fh:
        json.dump({"port": port}, fh)
    board.refresh()

    def rest():
        while time.time() - board.asked < QUIT_AFTER:
            time.sleep(60)
        server.shutdown()

    threading.Thread(target=rest, daemon=True).start()
    server.serve_forever()
