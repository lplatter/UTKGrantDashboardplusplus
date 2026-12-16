"""Manage the optional per-user macOS login service for this dashboard."""

import argparse
import http.client
import os
from pathlib import Path
import plistlib
import socket
import subprocess
import sys
import tempfile
import time


ROOT = Path(__file__).resolve().parent
LABEL = "local.utkgrantdashboard"
PLIST = Path.home() / "Library" / "LaunchAgents" / (LABEL + ".plist")
PORT = 8787
HOST = "127.0.0.1"


def configuration():
    return {
        "Label": LABEL,
        "ProgramArguments": [sys.executable, str(ROOT / "dashboard.py"),
                             "--no-browser", "--port", str(PORT), "--strict-port"],
        "WorkingDirectory": str(ROOT),
        "ProcessType": "Background",
        "RunAtLoad": True,
        "KeepAlive": {"SuccessfulExit": False},
        "ThrottleInterval": 15,
    }


def launchctl(*args):
    result = subprocess.run(["/bin/launchctl", *args], text=True, capture_output=True)
    if args[0] == "print" and result.returncode == 113:  # service not found
        return None
    if result.returncode:
        raise RuntimeError(f"launchctl {args[0]} failed. {result.stderr.strip()}")
    return result.stdout


def existing_service(target):
    """Avoid replacing a different checkout or unloading an unrelated job."""
    if PLIST.is_symlink():
        raise RuntimeError(f"Refusing to change a symbolic link at {PLIST}.")
    previous = PLIST.read_bytes() if PLIST.exists() else None
    if previous is not None:
        job = plistlib.loads(previous)
        args = job.get("ProgramArguments") if isinstance(job, dict) else None
        expected = configuration()["ProgramArguments"][1:]
        # Also recognize the original service that predates --strict-port.
        if (not isinstance(args, list) or job.get("Label") != LABEL
                or args[1:] not in (expected, expected[:-1])):
            raise RuntimeError(f"Another installation uses {PLIST}. "
                               "Disable it from its original folder first.")
    info = launchctl("print", target)
    if info is not None:
        lines = {line.strip() for line in info.splitlines()}
        if previous is None or f"path = {PLIST}" not in lines:
            raise RuntimeError(f"A different service uses {LABEL}. Check its configuration.")
    return previous, info is not None


def write_plist(contents):
    PLIST.parent.mkdir(parents=True, exist_ok=True)
    tmp = tempfile.NamedTemporaryFile(dir=PLIST.parent, delete=False)
    try:
        with tmp:
            tmp.write(contents)
        os.replace(tmp.name, PLIST)
    finally:
        Path(tmp.name).unlink(missing_ok=True)


def responding(target):
    connection = http.client.HTTPConnection(HOST, PORT, timeout=0.5)
    try:
        connection.request("GET", "/api/progress")
        response = connection.getresponse()
        if response.status != 200 or not response.getheader("Server", "").startswith("UTKGrantDashboard/"):
            return False
        return "state = running" in (launchctl("print", target) or "")
    except (OSError, http.client.HTTPException):
        return False
    finally:
        connection.close()


def enable(domain, target, previous, loaded):
    if not (ROOT / "dashboard.py").is_file():
        raise RuntimeError(f"Missing dashboard.py in {ROOT}.")
    if not loaded:
        with socket.socket() as probe:
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                probe.bind((HOST, PORT))
            except OSError as exc:
                raise RuntimeError(f"Cannot use port {PORT}. Stop any manually started dashboard "
                                   f"with Ctrl-C and try again. {exc}") from exc

    contents = plistlib.dumps(configuration())
    if loaded:
        launchctl("bootout", target)
    started = False
    try:
        write_plist(contents)
        launchctl("bootstrap", domain, str(PLIST))
        started = True
        for _ in range(50):
            if responding(target):
                return
            time.sleep(0.1)
        raise RuntimeError(f"Dashboard did not start on port {PORT}. Check Python and folder permissions.")
    except (OSError, RuntimeError):
        if started:
            launchctl("bootout", target)
        if previous is None:
            PLIST.unlink(missing_ok=True)
        else:
            write_plist(previous)
            if loaded:
                launchctl("bootstrap", domain, str(PLIST))
        raise


def manage(action):
    domain = f"gui/{os.getuid()}"
    target = f"{domain}/{LABEL}"
    previous, loaded = existing_service(target)
    if action == "disable":
        if loaded:
            launchctl("bootout", target)
        PLIST.unlink(missing_ok=True)
        print("Login startup is off. Your dashboard data is unchanged.")
        return
    if action == "enable":
        enable(domain, target, previous, loaded)
    elif previous is None:
        print("Login startup is off.")
        return
    elif not loaded or not responding(target):
        raise RuntimeError("Login startup is configured but the dashboard is unavailable. "
                           "Run enable again and check macOS Login Items.")
    print(f"Dashboard running at http://{HOST}:{PORT}/ and configured to start at login.")
    print("You can close Terminal.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("enable", "disable", "status"))
    args = parser.parse_args()
    if sys.platform != "darwin":
        parser.error("Login startup requires macOS.")
    if sys.version_info < (3, 9):
        parser.error("Install Python 3.9 or newer first.")
    if os.getuid() == 0:
        parser.error("Run this as your own Mac account without sudo.")
    try:
        manage(args.action)
    except (OSError, RuntimeError, ValueError, plistlib.InvalidFileException) as error:
        sys.exit(str(error))
