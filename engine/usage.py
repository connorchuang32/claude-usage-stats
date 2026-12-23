"""The usage dashboard's commands.

  usage.py open [--no-browser]   start the page if it is not running, open it, print its address
  usage.py stop                  stop the page
  usage.py sync                  read new session logs into the database
  usage.py limits                save the plan-limit readings given as JSON on stdin
  usage.py summary [session]     sync, then print the side pane's numbers as JSON
"""
import json
import os
import signal
import subprocess
import sys
import time
import urllib.request
import webbrowser

import report
import server
import store


def running():
    """The page's address, build and process, if one is up."""
    try:
        with open(os.path.join(store.home(), "server.json")) as fh:
            url = f"http://127.0.0.1:{int(json.load(fh)['port'])}"
        with urllib.request.urlopen(url + "/health", timeout=2) as got:
            found = json.load(got)
        return dict(found, url=url) if found.get("app") == "usage-stats" else None
    except (OSError, ValueError, KeyError):
        return None


def stop():
    found = running()
    if found:
        os.kill(found["pid"], signal.SIGTERM)
        for _ in range(50):
            if not running():
                break
            time.sleep(0.1)


def start():
    found = running()
    if found and found["build"] == server.build_id():
        return found["url"]
    stop()
    os.makedirs(store.home(), mode=0o700, exist_ok=True)
    with open(os.path.join(store.home(), "server.log"), "w") as log:
        subprocess.Popen([sys.executable, "-B", os.path.abspath(__file__), "serve"], stdin=subprocess.DEVNULL,
                         stdout=log, stderr=log, start_new_session=True, cwd=store.home())
    for _ in range(100):
        time.sleep(0.1)
        found = running()
        if found:
            return found["url"]
    sys.exit("The page did not start. See server.log in " + store.home())


def sync():
    db = store.connect()
    with store.only_one() as mine:
        got = store.sync(db) if mine else None
    return db, got


def main(argv):
    command = argv[0] if argv else ""
    for name in ("USAGE_STATS_HOME", "USAGE_STATS_LOGS"):
        if os.environ.get(name):  # the page runs from another folder
            os.environ[name] = os.path.abspath(os.environ[name])
    if command == "open":
        url = start()
        if "--no-browser" not in argv:
            webbrowser.open(url)
        print(url)
    elif command == "stop":
        stop()
    elif command == "serve":
        server.serve()
    elif command == "sync":
        print(json.dumps(sync()[1]))
    elif command == "limits":
        store.save_limits(store.connect(), json.load(sys.stdin))
    elif command == "summary":
        print(json.dumps(report.summary(sync()[0], argv[1] if len(argv) > 1 else None)))
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main(sys.argv[1:])
