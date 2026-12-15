/* View navigation only: switching tabs never reloads data or planning settings. */
'use strict';
const DashboardTabs = (() => {
  let buttons = [];
  let panels = [];
  const fromHash = () => location.hash.slice(1);
  const valid = (key) => buttons.some((button) => button.dataset.view === key);

  function show(key, focus = false) {
    if (!valid(key)) key = 'overview';
    for (const button of buttons) {
      const selected = button.dataset.view === key;
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex = selected ? 0 : -1;
      if (selected && focus) {
        button.focus();
        button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    }
    for (const panel of panels) panel.hidden = panel.dataset.view !== key;
  }

  function open(key, focus = false) {
    if (!valid(key)) key = 'overview';
    if (fromHash() !== key) location.hash = key;
    show(key, focus);
  }

  function init() {
    buttons = [...document.querySelectorAll('#view-tabs [role="tab"]')];
    panels = [...document.querySelectorAll('[role="tabpanel"]')];
    buttons.forEach((button, index) => {
      button.addEventListener('click', () => open(button.dataset.view));
      button.addEventListener('keydown', (event) => {
        let target;
        if (event.key === 'ArrowRight') target = (index + 1) % buttons.length;
        if (event.key === 'ArrowLeft') target = (index + buttons.length - 1) % buttons.length;
        if (event.key === 'Home') target = 0;
        if (event.key === 'End') target = buttons.length - 1;
        if (target === undefined) return;
        event.preventDefault();
        open(buttons[target].dataset.view, true);
      });
    });
    window.addEventListener('hashchange', () => show(fromHash()));
    show(fromHash());
  }

  function defaultView(hasData) {
    if (location.hash) return;
    const key = hasData ? 'overview' : 'imports';
    history.replaceState(null, '', location.pathname + location.search + '#' + key);
    show(key);
  }

  return { init, open, defaultView };
})();
