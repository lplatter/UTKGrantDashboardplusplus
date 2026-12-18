"""Exercise local update detection, restart coordination and browser recovery."""
import http.client
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest import mock

import dashboard
import dashboard_updates as updates


class UpdateServer(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        for name in updates.PYTHON_FILES:
            (self.root / name).write_text("x = 1")
        self.backend = self.root / "payroll.py"
        self.web = self.root / "static" / "app.js"
        self.web.parent.mkdir()
        self.web.write_text("old")
        self.state = updates.LocalUpdates(self.root)
        handler = dashboard.make_handler(self.root, updates=self.state)
        self.server = dashboard.DashboardServer(("127.0.0.1", 0), handler)
        self.addCleanup(self.server.server_close)
        thread = threading.Thread(target=self.server.serve_forever, args=(0.02,))
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.server.shutdown)
        self.headers = {"Origin": f"http://127.0.0.1:{self.server.server_port}",
                        "X-Dashboard-Instance": self.state.instance}

    def call(self, method="GET", path="/api/version", headers=None):
        client = http.client.HTTPConnection(*self.server.server_address, timeout=3)
        try:
            client.request(method, path, headers=headers or {})
            with client.getresponse() as response:
                return response.status, response.read()
        finally:
            client.close()

    def status(self):
        code, data = self.call()
        self.assertEqual(code, 200)
        return json.loads(data)

    def test_only_local_code_changes_require_action(self):
        initial = self.status()
        self.assertFalse(initial["restartRequired"])
        self.assertIn(initial["page"].encode(), self.call(path="/")[1])
        for name in ("config.json", "expenses.csv", ".rpt3-summary.json", "README.md"):
            (self.root / name).write_text("new")
        self.backend.touch()
        self.assertEqual(self.status(), initial)
        self.web.write_text("new")
        self.assertNotEqual(self.status()["page"], initial["page"])
        self.assertFalse(self.status()["restartRequired"])
        self.backend.write_text("x = 2")
        self.assertTrue(self.status()["restartRequired"])
        self.backend.write_text("x = 1")
        self.assertFalse(self.status()["restartRequired"])

    def test_restart_requires_same_origin_current_instance_and_update(self):
        self.assertEqual(self.call("GET", "/api/restart")[0], 404)
        self.assertEqual(self.call("POST", "/api/restart", self.headers)[0], 409)
        self.backend.write_text("x = 2")
        for headers in ({}, {"Origin": self.headers["Origin"]},
                        {**self.headers, "Origin": "http://localhost:9999"},
                        {**self.headers, "Origin": "https://example.org"},
                        {**self.headers, "X-Dashboard-Instance": "expired"}):
            self.assertEqual(self.call("POST", "/api/restart", headers)[0], 403)
        self.assertFalse(self.state.restarting)
        self.assertEqual(self.call("POST", "/api/restart", self.headers)[0], 202)
        self.assertTrue(self.state.restarting)
        self.assertFalse(self.state.begin_write())

    def test_preserves_server_during_saves_and_invalid_updates(self):
        self.backend.write_text("x = 2")
        self.assertTrue(self.state.begin_write())
        self.assertEqual(self.call("POST", "/api/restart", self.headers)[0], 409)
        self.state.end_write()
        self.backend.write_text("x = (")
        self.assertEqual(self.call("POST", "/api/restart", self.headers)[0], 409)
        self.backend.unlink()
        self.assertEqual(self.call()[0], 503)
        self.assertEqual(self.call("POST", "/api/restart", self.headers)[0], 409)
        self.assertFalse(self.state.restarting)

    def test_restart_reuses_local_arguments_and_actual_port(self):
        args = mock.Mock(data=self.root / "local data", downloads=self.root / "inbox", no_inbox=True)
        with mock.patch.object(updates.os, "execv") as execute, \
                mock.patch.object(updates.subprocess, "call", return_value=0) as call:
            if updates.os.name == "nt":
                with self.assertRaises(SystemExit):
                    updates.restart(args, 8790)
                command = call.call_args.args[0]
            else:
                updates.restart(args, 8790)
                command = execute.call_args.args[1]
        self.assertEqual(command, [sys.executable, str(updates.ROOT / "dashboard.py"),
                                   "--no-browser", "--strict-port", "--port", "8790",
                                   "--data", str(args.data), "--downloads", str(args.downloads),
                                   "--no-inbox"])


@unittest.skipUnless(shutil.which("node"), "Node is needed for browser checks")
class UpdateBrowser(unittest.TestCase):
    def test_polling_save_and_restart(self):
        script = r"""
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const src = name => fs.readFileSync(process.argv[1] + '/' + name + '.js', 'utf8');
const events = {}, elements = {}, requests = [];
let status = {instance:'old',page:'old-a',restartRequired:false};
let reloads = 0, saveOK = false, polls = 0;
const element = key => elements[key] ||= {content:'old-a',addEventListener:(k,f)=>events[k]=f};
const context = vm.createContext({
  location:{search:'?pi=Demo',reload:()=>reloads++}, URLSearchParams, AbortController,
  document:{querySelector:element,querySelectorAll:()=>[],addEventListener:(k,f)=>events[k]=f},
  window:{addEventListener:(k,f)=>events[k]=f},
  setInterval:(f,ms)=>{assert.equal(ms,30000);events.poll=f;},
  setTimeout:(f,ms)=>{if(ms===400)f();return 1;},clearTimeout(){},
  fetch:async (path,opts)=>{
    if(path==='/api/version'){
      if (requests.includes('/api/restart')) {
        if (++polls === 1) throw Error('offline');
        if (polls === 3) status={instance:'new',page:'new-b',restartRequired:false};
      }
      return {ok:true,json:async()=>status};
    }
    requests.push(path);
    if(path==='/api/config?pi=Demo')return {ok:saveOK};
    assert.equal(path,'/api/restart');assert.equal(opts.method,'POST');
    assert.equal(opts.headers['X-Dashboard-Instance'],'old');
    return {ok:true,json:async()=>({restarting:true})};
  }
});
const run = code => vm.runInContext(code,context);
run(src('summary')); run(src('budget')); run(src('monthly-review')); run(src('updates')); run(src('app').split('/* ---------- wiring')[0]);
run('CFG={}; watchDashboardUpdates(prepareUpdate)');
(async()=>{
  await new Promise(setImmediate);
  assert(element('#update-panel').hidden);
  status.page='old-b';
  await events.poll();
  assert.equal(element('#update-action').textContent,'Reload page');
  await events.click();
  assert.equal(reloads,1);
  status.restartRequired=true;
  await events.focus();
  assert.equal(element('#update-action').textContent,'Restart dashboard');
  assert.deepEqual(requests,[]);
  run('detailUploadBusy=true');
  await events.click();
  assert.deepEqual(requests,[]);
  run('detailUploadBusy=false;save()');
  await events.click();
  assert.deepEqual(requests,['/api/config?pi=Demo']);
  assert.match(element('#update-message').textContent,/Could not save/);
  saveOK=true;
  await events.click();
  assert.deepEqual(requests,['/api/config?pi=Demo','/api/config?pi=Demo','/api/restart']);
  assert.equal(polls,3);
  assert.equal(reloads,2);
})().catch(err=>{console.error(err);process.exitCode=1});
"""
        result = subprocess.run(["node", "-e", script, str(dashboard.STATIC_DIR)],
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
