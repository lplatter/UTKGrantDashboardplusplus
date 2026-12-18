/* Review one accounting month at a time. Approval is a local record only. */
'use strict';
const MonthlyReview = (() => {
  const labels = {
    pending: 'Pending', draft: 'In progress', question: 'Question open',
    reviewed: 'Reviewed', approved: 'Approved in DASH', changed: 'Changed · check again',
  };
  const checklist = {
    balances: 'Compared balances with DASH',
    personnel: 'Reviewed personnel charges',
    other: 'Reviewed non-personnel expenses',
    flags: 'Investigated flagged transactions',
    documents: 'Reviewed supporting documentation',
  };
  const dirty = new Set();
  let current = null, loading = false, saving = false, stale = true;
  const pending = () => saving || dirty.size > 0;
  const usd = n => n == null ? '—' : fmtCents.format(n);
  const stamp = time => new Date(time).toLocaleString();
  const badge = (state, text = labels[state]) => el('span', {class: 'mr-status mr-' + state}, text);
  const btn = (text, onclick, primary = false) =>
    el('button', {type: 'button', class: 'btn' + (primary ? ' primary' : ''), onclick}, text);

  function approvalUrl(value) {
    let url;
    try { url = new URL(value); } catch { return null; }
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        !/(^|\.)(oraclecloud\.com|oraclecloudapps\.com|tennessee\.edu|utk\.edu)$/.test(url.hostname)) return null;
    // Accept a reusable application bookmark, never a sign-in callback.
    if (/(?:[?&#;]|^)(?:code|state|[\w-]*token|session(?:id)?|jsessionid|samlresponse|ticket)=/i.test(url.href)) return null;
    return url.href;
  }

  function initApprovalLink() {
    const root = $('#dash-approval');
    const key = 'ledger-approval:' + PI;
    let href = null;
    try { href = approvalUrl(localStorage.getItem(key)); } catch { /* Storage may be disabled. */ }

    function display() {
      const open = href && el('a', {class:'btn primary', href, target:'_blank',
        rel:'noopener noreferrer', title:'Open Ledger Reconciliation and Approval in a new tab'},
        'Open DASH approval ↗');
      root.replaceChildren(...(open ? [open] : []), btn(href ? 'Edit link' : 'Set DASH approval link', edit));
    }

    function edit() {
      const input = el('input', {class:'btn', type:'url', required:true, value:href || '',
        'aria-label':'DASH approval URL', placeholder:'https://…', autocomplete:'off'});
      const error = el('p', {role:'alert'});
      function store(value) {
        try {
          if (value) localStorage.setItem(key, value);
          else localStorage.removeItem(key);
        } catch {
          error.textContent = 'Allow browser storage to save or remove this link.';
          return;
        }
        href = value;
        display();
        root.firstElementChild.focus();
      }
      root.replaceChildren(el('form', {onsubmit:event => {
        event.preventDefault();
        const url = approvalUrl(input.value);
        if (url) store(url);
        else error.textContent = 'Use the HTTPS address of the Oracle or UT approval page without sign-in codes or tokens.';
      }}, el('p', {}, 'Paste the address of Ledger Reconciliation and Approval in DASH after signing in. The link stays in this browser for this workspace.'),
      input, el('button', {class:'btn primary', type:'submit'}, 'Save link'),
      btn('Cancel', display), href ? btn('Remove link', () => store(null)) : null, error));
      input.focus();
    }
    display();
  }

  function period(m) {
    const number = (+m.slice(5) + 5) % 12 + 1;
    const name = new Date(m + '-01T12:00:00').toLocaleDateString('en-US', {month:'long', year:'numeric'});
    return name + ' · Period ' + String(number).padStart(2, '0');
  }

  function table(head, rows, numericFrom = head.length) {
    const row = (tag, values) => el('tr', {}, values.map((v, i) =>
      el(tag, {class: i >= numericFrom ? 'num' : '', scope: tag === 'th' ? 'col' : null}, v)));
    return el('div', {class:'mr-scroll'}, el('table', {},
      el('thead', {}, row('th', head)), el('tbody', {}, rows.map(r => row('td', r)))));
  }

  function budget(grant, month) {
    const rows = [...grant.categories, grant.total].map(c => [c.category, usd(c.budget), usd(c.opening),
      usd(c.activity), usd(c.closing), usd(c.remaining)]);
    return el('div', {class:'mr-budget'}, el('h3', {}, 'Budget reconciliation'),
      table(['Category', 'Current budget', 'Through ' + fmtMonth(monthAdd(month, -1)),
        fmtMonth(month) + ' activity', 'Through ' + fmtMonth(month), 'Remaining*'], rows, 1),
      el('p', {class:'hint'}, '* Current summary budget less cumulative posted expenses. Historical budgets and commitments are unavailable.'));
  }

  function person(t) {
    const name = t.person || (t.personId ? 'Employee' : '');
    if (t.personId) return name + ' · ID ' + t.personId;
    if (t.kind === 'labor') return name ? name + ' · ID missing' : 'Unattributed payroll';
    return name || t.vendor || 'Other charges';
  }

  function lines(rows) {
    return table(['Posted', 'Incurred', 'Transaction', 'Employee or vendor', 'Expense', 'Amount'],
      rows.map(t => [
        t.accountingDate || (t.accountingConflict ? 'Conflict' : 'Unknown'), t.date || 'Unknown',
        t.trx || '—', person(t),
        el('div', {}, t.type || t.category, el('small', {}, [t.desc, t.source].filter(Boolean).join(' · '))),
        usd(t.amount)
      ]), 5);
  }

  function grouped(rows, totals, byEmployee = false) {
    const groups = new Map();
    for (const t of rows) {
      const key = byEmployee ? t.personKey || 'unknown' : t.category || 'Uncategorized';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(t);
    }
    return [...groups].map(([key, items]) => {
      const amount = totals[key];
      const title = byEmployee ? person(items[0]) : key;
      const details = el('details', {class:'mr-group'},
        el('summary', {}, title + ' · ' + items.length + ' · ' + usd(amount)));
      details.addEventListener('toggle', () => {
        if (details.open && details.childElementCount === 1) details.append(lines(items));
      });
      return details;
    });
  }

  function activity(g, month) {
    const all = g.transactions;
    const late = all.filter(t => t.date && t.date.slice(0, 7) < month);
    const unknown = all.filter(t => !t.date || t.date.slice(0, 7) > month);
    const unidentified = all.filter(t => t.kind === 'labor' && !t.personId);
    const credits = all.filter(t => t.amount < 0);
    const block = el('div', {class:'mr-activity'});
    if (all.length) block.append(chargeSummary(all, {ledger:true}));
    if (late.length || unknown.length || unidentified.length || credits.length || g.undated.length) {
      block.append(el('h3', {}, 'Needs attention'),
        el('p', {class:'hint'}, 'Groups may overlap. Retroactive charges were incurred in earlier months and are included in monthly activity.'));
      if (late.length) block.append(el('div', {class:'mr-flags'},
        el('b', {}, late.length + (late.length === 1 ? ' retroactive posting · ' : ' retroactive postings · ') + usd(g.retro)), grouped(late, g.groups.retro)));
      for (const [label, rows] of [['Missing or later expenditure date', unknown],
        ['Payroll without employee ID', unidentified], ['Credits', credits],
        ['Excluded from all months · accounting date unresolved', g.undated]]) {
        if (rows.length) block.append(el('details', {class:'mr-group'},
          el('summary', {}, label + ' · ' + rows.length), lines(rows)));
      }
    }
    block.append(el('h3', {}, 'Monthly activity · ' + all.length + (all.length === 1 ? ' transaction' : ' transactions')));
    if (all.length) {
      const labor = all.filter(t => t.kind === 'labor');
      block.append(...grouped(all, g.groups.categories));
      if (labor.length) block.append(el('h3', {}, 'Payroll by employee including fringe'), ...grouped(labor, g.groups.employees, true));
    } else block.append(el('p', {class:'hint'}, g.issues.length ?
      'No postings available for this period. Check coverage.' : 'No postings in the loaded period.'));
    return block;
  }

  function editor(g, card) {
    const r = g.record, locked = ['reviewed','approved'].includes(g.status);
    const box = el('fieldset', {class:'mr-editor'}, el('legend', {}, 'Review checklist'));
    const checks = new Map();
    for (const key of current.checks) {
      const input = el('input', {type:'checkbox', disabled:locked,
        checked:g.status !== 'changed' && r.checks?.includes(key)});
      checks.set(key, input);
      box.append(el('label', {}, input, ' ', checklist[key]));
    }
    const notes = el('textarea', {rows:3, maxlength:5000, readonly:locked,
      placeholder:'Record questions for your business manager or explain an adjustment.'});
    notes.value = r.notes || '';
    const question = el('input', {type:'checkbox', checked:r.question, disabled:locked});
    const message = el('div', {role:'status', class:'mr-feedback'});
    const actions = el('div', {class:'mr-actions'});
    const complete = btn('Mark reviewed', () => submit('review'), true);
    const selected = () => [...checks].filter(([,input]) => input.checked).map(([k]) => k);
    function update() {
      complete.disabled = !!g.issues.length || question.checked || selected().length < checks.size;
      message.textContent = g.issues.length ? 'Check coverage before completing this review.'
        : question.checked ? 'Resolve the open question before marking reviewed.'
        : complete.disabled ? 'Complete all five checks to mark reviewed.' : 'Ready to mark reviewed locally.';
      if (dirty.has(g.id)) message.textContent = 'Unsaved changes. ' + message.textContent;
    }
    async function submit(action) {
      if (saving || loading) return;
      if (action === 'approve' && !window.confirm('Have you already approved ' + g.id + ' for ' +
        period(current.month) + ' in DASH? This only updates your local record.')) return;
      if (action === 'reopen' && !window.confirm('Reopen this local review and reset its checklist? Your notes and event history will remain.')) return;
      saving = true;
      box.disabled = true;
      message.textContent = 'Saving…';
      try {
        const result = await request(api('/api/monthly-review'), {
          method:'POST', headers:{'Content-Type':'application/json'},
          body:JSON.stringify({month:current.month, project:g.id, action, token:g.token,
            checks:selected(), notes:notes.value, question:question.checked}),
        });
        dirty.delete(g.id);
        current.grants[current.grants.indexOf(g)] = result;
        (current.history[current.month] ||= {})[g.id] = result.status;
        const replacement = grantCard(result, true);
        card.replaceWith(replacement);
        replacement.querySelector('.mr-feedback').prepend('Saved locally. ');
        historyTable();
      } catch (error) {
        message.textContent = 'Save failed. ' + error.message;
      } finally {
        box.disabled = false;
        saving = false;
      }
    }
    box.append(el('label', {}, 'Local notes', notes),
      el('label', {}, question, ' Open question for business manager'), actions, message);
    if (locked) {
      if (g.status === 'reviewed') actions.append(btn('Record DASH approval', () => submit('approve'), true));
      actions.append(btn('Reopen review', () => submit('reopen')));
      message.textContent = 'Local record only. Approval takes place in DASH.';
    } else {
      actions.append(btn('Save draft', () => submit('draft')), complete);
      box.addEventListener('input', () => { dirty.add(g.id); update(); });
      update();
    }
    if (r.updated) box.append(el('small', {}, 'Last saved ' + stamp(r.updated)));
    if (r.events?.length) {
      const verbs = {review:'Marked reviewed', approve:'Recorded DASH approval', reopen:'Reopened', draft:'Saved new draft'};
      box.append(el('details', {}, el('summary', {}, 'Local activity log'),
        el('ul', {}, r.events.map(e => el('li', {}, stamp(e.time) + ' · ' + verbs[e.action] +
          (e.changed ? ' after data changed' : ''))))));
    }
    return box;
  }

  function grantCard(g, open = false) {
    const month = current.month;
    const run = GrantHealth.recency(g.lastRun, DATA.today);
    const card = el('details', {class:'mr-grant', open});
    const status = g.status === 'changed' && g.record.reviewed ? 'Changed since review' : labels[g.status];
    const stat = (caption, value) => el('span', {}, el('small', {}, caption), el('b', {}, value));
    const partial = g.issues.length > 0;
    card.append(el('summary', {class:'mr-row'},
      el('span', {}, el('b', {}, g.name), el('small', {}, g.id)),
      stat(partial ? 'Partial activity' : 'Monthly expenses', usd(g.total.activity)),
      stat('Retroactive', g.total.activity == null ? '—' : usd(g.retro)),
      el('span', {}, badge(g.status, status), partial ? el('small', {}, 'Check coverage') :
        !g.complete ? el('small', {}, 'Partial history') : null)));
    const content = el('div', {class:'mr-content'});
    if (g.status === 'changed') {
      content.append(el('div', {class:'notice'},
        el('b', {}, 'Data changed since the last save. '),
        g.changedMonths.length ? 'Check postings in ' + g.changedMonths.map(fmtMonth).join(', ') + '. '
          : 'Check report coverage and unresolved dates. ',
        g.changedRefs.length ? 'Added, removed or edited transactions this month · ' + g.changedRefs.join(', ') + '. ' : '',
        'Repeat the checklist before recording another review.'));
    }
    const detail = g.windows.map(([a,b]) => a + ' to ' + b).join(', ') || 'Unknown';
    content.append(el('p', {class:'hint'}, 'RPT007 coverage · ' + detail +
      '   •   Latest export · ' + (g.lastRun || 'Unknown') + ' · ' + run.status));
    if (partial || !g.complete) content.append(el('div', {class:'notice'},
      g.issues.map(issue => el('div', {}, issue)),
      el('div', {}, 'Cumulative figures require continuous detail from the project start through month-end.'),
      btn('Check data & imports', () => DashboardTabs.open('imports', true))));
    content.append(budget(g, month));
    if (g.employeeCosts?.length) content.append(el('h3', {}, 'Cost by person · ' + fmtMonth(month)),
      employeeCostTable(g.employeeCosts, true));
    content.append(el('div', {class:'mr-columns'}, activity(g, month), editor(g, card)));
    card.append(content);
    return card;
  }

  function historyTable() {
    const {grants, history, month} = current;
    const months = [...new Set([month, ...monthRange(monthAdd(DATA.today.slice(0,7), -12),
      monthAdd(DATA.today.slice(0,7), -1)), ...Object.keys(history)])].sort().reverse();
    const rows = months.map(m => [btn(period(m), () => loadMonth(m)), ...grants.map(g => {
      const project = DATA.projects.find(p => p.id === g.id);
      return project?.start?.slice(0,7) > m && !history[m]?.[g.id] ? '—' : badge(history[m]?.[g.id] || 'pending');
    })]);
    const count = Object.values(history).flatMap(row => Object.values(row)).filter(v => v === 'changed').length;
    const alert = $('#review-controls .mr-changes');
    if (alert) alert.remove();
    if (count) {
      const link = btn(count + ' changed · Review history ↓', () => {
        $('#review-history details').open = true;
        $('#review-history').scrollIntoView({block:'center'});
      });
      link.classList.add('mr-changes');
      $('#review-controls').append(link);
    }
    $('#review-history').replaceChildren(el('details', {open:count > 0, class:'mr-history'},
      el('summary', {}, 'Review history' + (count ? ' · ' + count + ' changed' : '')),
      el('p', {class:'hint'}, 'Last 12 completed months and all saved periods. Select a period to open it. Pending means no local review was saved.'),
      table(['Report period', ...grants.map(g => g.name)], rows)));
  }

  function render() {
    const {month, grants} = current;
    const controls = $('#review-controls');
    if (!grants.length) {
      controls.replaceChildren(el('p', {}, 'Import a summary and expenditure detail to review your grants.'),
        btn('Data & imports', () => DashboardTabs.open('imports', true)));
      $('#review-grants').replaceChildren();
      $('#review-history').replaceChildren();
      return;
    }
    const today = DATA.today.slice(0,7);
    const start = [monthAdd(today, -12), month, ...DATA.projects.filter(p => p.inDashboard && p.start)
      .map(p => p.start.slice(0,7)), ...Object.keys(current.history)].sort()[0];
    const select = el('select', {class:'btn', 'aria-label':'Report period'},
      monthRange(start, today).reverse().map(m => el('option', {value:m, selected:m === month}, period(m))));
    select.onchange = () => {
      const choice = select.value;
      select.value = month;
      loadMonth(choice);
    };
    const prev = btn('← Previous', () => loadMonth(monthAdd(month,-1)));
    const next = btn('Next →', () => loadMonth(monthAdd(month,1)));
    prev.disabled = month <= start;
    next.disabled = month >= today;
    controls.replaceChildren(el('label', {}, 'Report period ', select), prev, next,
      btn('Reload review', () => loadMonth(month)));
    $('#review-grants').replaceChildren(...grants.map(g => grantCard(g)));
    historyTable();
  }

  async function request(url, options) {
    const res = await fetch(url, options);
    if (res.status === 404) throw new Error('Restart the dashboard to enable Ledger Reconciliation.');
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || 'Review request failed.');
    return body;
  }

  async function loadMonth(month) {
    if (loading || saving) return;
    if (dirty.size && !window.confirm('Discard unsaved review edits and load this period?')) return;
    loading = true;
    const message = $('#review-message');
    message.textContent = 'Loading Ledger Reconciliation…';
    $('#review-grants').inert = true;
    try {
      const result = await request(api('/api/monthly-review', {month}));
      current = result;
      dirty.clear();
      stale = false;
      render();
      message.textContent = '';
    } catch (error) {
      message.replaceChildren(error.message + ' ', btn('Retry', () => loadMonth(month)));
    } finally {
      loading = false;
      $('#review-grants').inert = false;
    }
  }

  function show() {
    if (!DATA || location.hash !== '#monthly-review' || !stale) return;
    if (pending()) {
      $('#review-message').textContent = 'Data refreshed. Copy unsaved notes before reloading this review.';
    } else loadMonth(current?.month || monthAdd(DATA.today.slice(0,7), -1));
  }

  function init() {
    initApprovalLink();
    window.addEventListener('hashchange', show);
    window.addEventListener('beforeunload', event => {
      if (pending()) { event.preventDefault(); event.returnValue = true; }
    });
  }
  return {init, pending, refresh() { stale = true; show(); }};
})();
