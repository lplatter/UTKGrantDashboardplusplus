/* Check only the running local dashboard. Never pull code or restart on a timer. */
'use strict';
function watchDashboardUpdates(prepare) {
  const current = document.querySelector('meta[name="dashboard-version"]').content;
  const panel = document.querySelector('#update-panel');
  const message = document.querySelector('#update-message');
  const button = document.querySelector('#update-action');
  let pending = null;
  let checking = false;
  let applying = false;

  async function status() {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
    try {
      const response = await fetch('/api/version', {cache: 'no-store', signal: controller.signal});
      if (response.status === 404) return null; // server predates update detection
      if (!response.ok) throw new Error('Update check unavailable.');
      return await response.json();
    } finally {
      clearTimeout(timeout);
    }
  }

  async function check() {
    if (document.hidden || checking || applying) return;
    checking = true;
    try {
      const next = await status();
      if (applying) return;
      pending = next;
      panel.hidden = !!next && !next.restartRequired && next.page === current;
      if (panel.hidden) return;
      button.hidden = !next;
      if (!next) {
        message.textContent = 'Restart the dashboard once with your launcher to enable update detection.';
        return;
      }
      message.textContent = next.restartRequired
        ? 'New version available. Restart to apply the local update.'
        : 'The dashboard has changed. Reload this tab to use the new version.';
      button.textContent = next.restartRequired ? 'Restart dashboard' : 'Reload page';
    } catch { /* A transient disconnect is not evidence of an update. */ }
    finally { checking = false; }
  }

  async function restart(instance) {
    const response = await fetch('/api/restart', {
      method: 'POST', headers: {'X-Dashboard-Instance': instance},
    });
    const result = await response.json();
    if (!response.ok || !result.restarting) throw new Error(result.error || 'Restart failed.');
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 400));
      try {
        const next = await status();
        if (next && next.instance !== instance) return;
      } catch { /* The port briefly closes while the process restarts. */ }
    }
    throw new Error('The dashboard did not reconnect. Check your launcher and reload the page.');
  }

  button.addEventListener('click', async () => {
    if (!pending || applying) return;
    applying = true;
    button.disabled = true;
    const controls = document.querySelectorAll('#app, .topbar-actions');
    controls.forEach(node => { node.inert = true; });
    try {
      if (!await prepare()) return;
      if (pending.restartRequired) {
        message.textContent = 'Restarting the dashboard…';
        await restart(pending.instance);
      }
      location.reload();
    } catch (error) {
      message.textContent = error.message;
    } finally {
      controls.forEach(node => { node.inert = false; });
      button.disabled = false;
      applying = false;
    }
  });

  document.addEventListener('visibilitychange', check);
  window.addEventListener('focus', check);
  setInterval(check, 30000);
  check();
}
