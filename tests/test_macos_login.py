"""Test login startup without touching the host's services or user files."""

import io
from pathlib import Path
import plistlib
import sys
import tempfile
import unittest
from unittest import mock

import dashboard
import macos_login as login


class LoginService(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix="Test & space ")
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        (self.root / "dashboard.py").touch()
        self.plist = self.root / "LaunchAgents" / (login.LABEL + ".plist")
        self.target = "gui/123/" + login.LABEL
        self.info = None
        self.calls = []

        def launchctl(action, *args):
            if action == "print":
                self.assertEqual(args, (self.target,))
                return self.info
            self.calls.append(action)
            if action == "bootstrap":
                self.assertEqual(args, ("gui/123", str(self.plist)))
                self.assertTrue(self.plist.is_file())
                self.info = f" path = {self.plist}\n state = running"
            elif action == "bootout":
                self.assertEqual(args, (self.target,))
                self.info = None
            else:
                self.fail(action)

        for patch in (mock.patch.multiple(login, ROOT=self.root, PLIST=self.plist,
                                          launchctl=launchctl),
                      mock.patch.object(login.os, "getuid", return_value=123, create=True),
                      mock.patch.object(login.socket, "socket"),
                      mock.patch.object(login, "responding", return_value=True),
                      mock.patch.object(sys, "stdout", io.StringIO())):
            patch.start()
            self.addCleanup(patch.stop)

    def test_enable_status_restart_disable(self):
        login.manage("enable")
        job = plistlib.loads(self.plist.read_bytes())
        self.assertEqual(job["ProgramArguments"], [
            sys.executable, str(self.root / "dashboard.py"), "--no-browser",
            "--port", "8787", "--strict-port"])
        self.assertEqual(job["WorkingDirectory"], str(self.root))
        self.assertTrue(job["RunAtLoad"])
        self.assertEqual(job["KeepAlive"], {"SuccessfulExit": False})
        login.manage("status")
        self.assertEqual(self.calls, ["bootstrap"])
        login.manage("enable")
        login.manage("disable")
        login.manage("disable")
        self.assertEqual(self.calls, ["bootstrap", "bootout", "bootstrap", "bootout"])
        self.assertFalse(self.plist.exists())
        self.assertTrue((self.root / "dashboard.py").is_file())

    def test_busy_port_leaves_manual_server_alone(self):
        login.socket.socket.return_value.__enter__.return_value.bind.side_effect = OSError("busy")
        with self.assertRaisesRegex(RuntimeError, "8787"):
            login.manage("enable")
        self.assertFalse(self.plist.exists())
        self.assertEqual(self.calls, [])

    def test_failed_restart_restores_existing_service(self):
        original = login.configuration()
        original["ProgramArguments"].pop()  # earlier installation without --strict-port
        saved = plistlib.dumps(original)
        login.write_plist(saved)
        self.info = f"path = {self.plist}"
        with mock.patch.object(login.time, "sleep"), mock.patch.object(login, "responding", return_value=False):
            with self.assertRaisesRegex(RuntimeError, "did not start"):
                login.manage("enable")
        self.assertEqual(self.plist.read_bytes(), saved)
        self.assertEqual(self.calls, ["bootout", "bootstrap", "bootout", "bootstrap"])

    def test_another_copy_is_protected(self):
        other = login.configuration()
        other["ProgramArguments"][1] = "/another/dashboard.py"
        saved = plistlib.dumps(other)
        login.write_plist(saved)
        for action in ("enable", "disable"):
            with self.assertRaisesRegex(RuntimeError, "Another installation"):
                login.manage(action)
        self.assertEqual(self.plist.read_bytes(), saved)
        self.assertEqual(self.calls, [])

    def test_unrelated_loaded_job_is_protected(self):
        self.info = "path = /other.plist"
        with self.assertRaisesRegex(RuntimeError, "different service"):
            login.manage("disable")
        self.assertEqual(self.calls, [])


class DashboardPort(unittest.TestCase):
    def test_strict_port_fails_while_manual_start_tries_next_port(self):
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(
                dashboard, "ThreadingHTTPServer") as server:
            args = ["dashboard.py", "--data", folder, "--no-browser", "--no-inbox"]
            server.side_effect = OSError("busy")
            with mock.patch.object(sys, "argv", args + ["--strict-port"]):
                with self.assertRaisesRegex(SystemExit, "8787"):
                    dashboard.main()
            self.assertEqual(server.call_count, 1)
            server.side_effect = [OSError("busy"), mock.Mock()]
            with mock.patch.object(sys, "argv", args), mock.patch.object(sys, "stdout", io.StringIO()):
                dashboard.main()
            self.assertEqual(server.call_args.args[0], ("127.0.0.1", 8788))
