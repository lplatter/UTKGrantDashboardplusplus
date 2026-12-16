"""Regression tests for missing scripts during dashboard startup."""
from contextlib import ExitStack
import http.client
import shutil
import subprocess
import tempfile
import unittest

import dashboard


class PageStartup(unittest.TestCase):
    def test_parallel_page_requests_fit_before_server_accepts(self):
        # Hold off accepting until all the browser's connections have arrived.
        # A short listen queue drops requests here on macOS.
        assets = sorted(p for p in dashboard.STATIC_DIR.iterdir()
                        if p.suffix in (".js", ".css"))
        with ExitStack() as stack:
            data = stack.enter_context(tempfile.TemporaryDirectory())
            server = stack.enter_context(dashboard.DashboardServer(
                ("127.0.0.1", 0), dashboard.make_handler(data)))
            server.timeout = 2
            requests = []
            for path in assets:
                connection = http.client.HTTPConnection(*server.server_address, timeout=3)
                stack.callback(connection.close)
                connection.request("GET", "/static/" + path.name)
                requests.append((connection, path))
            for connection, path in requests:
                server.handle_request()
                with connection.getresponse() as response:
                    self.assertEqual(response.status, 200, path.name)
                    self.assertEqual(response.read(), path.read_bytes(), path.name)

    @unittest.skipUnless(shutil.which("node"), "Node is needed for script loading checks")
    def test_missing_summary_script_retries_before_app_start(self):
        script = r"""
const assert = require('assert'), fs = require('fs'), vm = require('vm');
const root = process.argv[1];
const html = fs.readFileSync(root + '/index.html', 'utf8');
const loader = html.match(/<script>([\s\S]*?)<\/script>/)[1];
async function visit(failures) {
  const panel = {hidden: true, append(button) {this.button = button;}};
  const calls = [];
  const context = vm.createContext({
    document: {
      createElement: () => ({}),
      querySelector: key => key === '#error-panel' ? panel : {},
      head: {append(script) {
        const name = script.src.split('/').pop();
        calls.push(name);
        if (name === 'summary.js' && failures-- > 0) return script.onerror();
        if (name === 'app.js') {
          vm.runInContext('DashboardTabs; GrantEvidence; GrantForecast; GrantHealth; PayrollIdentity;', context);
          assert.equal(typeof context.summaryControls, 'function');
        } else {
          vm.runInContext(fs.readFileSync(root + '/' + name, 'utf8'), context);
        }
        script.onload();
      }}
    }
  });
  await vm.runInContext(loader, context);
  return {panel, calls};
}
(async () => {
  for (const failures of [0, 1, 2]) {
    const {panel, calls} = await visit(failures);
    assert.equal(calls.filter(name => name === 'summary.js').length, failures ? 2 : 1);
    assert.equal(calls.filter(name => name === 'app.js').length, failures === 2 ? 0 : 1);
    assert.equal(panel.hidden, failures < 2);
    if (failures === 2) {
      assert.match(panel.textContent, /summary\.js/);
      assert.equal(panel.button.textContent, 'Reload page');
    }
  }
})().catch(error => {console.error(error); process.exitCode = 1;});
"""
        result = subprocess.run(["node", "-e", script, str(dashboard.STATIC_DIR)],
                                text=True, capture_output=True)
        self.assertEqual(result.returncode, 0, result.stderr)
