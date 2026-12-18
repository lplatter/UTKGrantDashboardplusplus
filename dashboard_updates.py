"""Detect local application changes and coordinate a user-requested restart."""

import hashlib
import os
from pathlib import Path
import secrets
import subprocess
import sys
import threading


ROOT = Path(__file__).resolve().parent
PYTHON_FILES = ("budget_plans.py", "dashboard.py", "dashboard_updates.py", "detail_import.py",
                "monthly_review.py", "payroll.py", "rpt3.py", "spn_reports.py")


def fingerprint(paths):
    digest = hashlib.sha256()
    for path in paths:
        digest.update(path.name.encode("utf-8") + b"\0")
        digest.update(hashlib.sha256(path.read_bytes()).digest())
    return digest.hexdigest()


class LocalUpdates:
    def __init__(self, root=ROOT):
        self.python = [root / name for name in PYTHON_FILES]
        self.static = root / "static"
        self.running = fingerprint(self.python)
        self.instance = secrets.token_hex(16)
        self.lock = threading.Lock()
        self.writers = 0
        self.restarting = False

    def page_version(self):
        assets = sorted(p for p in self.static.iterdir() if p.suffix in (".js", ".css", ".html"))
        return self.instance + "-" + fingerprint(assets)

    def status(self):
        return {"instance": self.instance, "page": self.page_version(),
                "restartRequired": self.running != fingerprint(self.python)}

    def begin_write(self):
        with self.lock:
            if self.restarting:
                return False
            self.writers += 1
            return True

    def end_write(self):
        with self.lock:
            self.writers -= 1

    def request_restart(self):
        with self.lock:
            if self.restarting or self.writers:
                raise RuntimeError("A restart, save or import is in progress. Try again shortly.")
            if self.running == fingerprint(self.python):
                raise RuntimeError("No server update is pending. Check for updates again.")
            # Refuse an incomplete checkout before releasing the working server.
            for path in self.python:
                compile(path.read_bytes(), str(path), "exec")
            self.restarting = True


def restart(args, port):
    # Reuse the actual bound port, even if manual startup skipped a busy port.
    # All arguments come from startup, never from an HTTP request.
    command = [sys.executable, str(ROOT / "dashboard.py"), "--no-browser",
               "--strict-port", "--port", str(port), "--data", str(args.data),
               "--downloads", str(args.downloads)]
    if args.no_inbox:
        command.append("--no-inbox")
    if os.name == "nt":
        # Keep the Windows launcher's console attached to the replacement.
        raise SystemExit(subprocess.call(command))
    os.execv(sys.executable, command)
