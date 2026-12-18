/* UTKGrantDashboard front-end. Vanilla JS, no external dependencies.
   All rendering is DOM-built (no innerHTML with data) so names from the
   CSVs can never inject markup. */
'use strict';

let DATA = null;   // payload from /api/data
let CFG = null;    // { people:[], assignments:[], overrides:{} }
// Which PI folder this page shows (?pi=Holmes → data/Holmes); '' is the data
// folder itself. Every API call carries it, so a tab per PI just works.
const PI = new URLSearchParams(location.search).get('pi') || '';
function api(path, params, pi) {
  const q = new URLSearchParams(params || {});
  const folder = pi === undefined ? PI : pi;
  if (folder) q.set('pi', folder);
  const str = q.toString();
  return path + (str ? '?' + str : '');
}
function folderLabel(pi) {
  // 'data/Holmes' — how a folder is referred to in the page's prose
  const root = (DATA && DATA.profile && DATA.profile.root.name) || 'data';
  const name = pi === undefined ? PI : pi;
  return root + '/' + (name ? name : '');
}
let saveTimer = null;
let personColors = new Map();  // stable person key -> chart color
const personKey = (p) => PayrollIdentity.key(p);
const detectedPerson = (p) => PayrollIdentity.match(p, DATA.people);
let cardModel = null;          // per-award projection model, built by renderSummary

/* ---------- tiny DOM + format helpers ---------- */

const $ = (sel) => document.querySelector(sel);

function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') node.className = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined) continue;
    node.append(c.nodeType ? c : document.createTextNode(c));
  }
  return node;
}

const fmtUSD = new Intl.NumberFormat('en-US',
  { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const fmt$ = (v) => fmtUSD.format(Math.round(v));
const fmtK = (v) => {
  const a = Math.abs(v), sign = v < 0 ? '-' : '';
  if (a >= 1e6) return sign + '$' + (a / 1e6).toFixed(1) + 'M';
  if (a >= 1000) return sign + '$' + Math.round(a / 1000) + 'k';
  return sign + '$' + Math.round(a);
};
const fmtPct = (v) => (v * 100).toFixed(0) + '%';
const fmtCents = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
// rounded on the page, exact to the cent on hover
const money = (v, suffix) => el('span', { class: 'money', title: fmtCents.format(v) }, fmt$(v) + (suffix || ''));
const moneyK = (v) => el('span', { class: 'money', title: fmtCents.format(v) }, fmtK(v));
const fmtBytes = (n) => (n >= 1e6 ? (n / 1e6).toFixed(0) + ' MB'
  : n >= 1e3 ? (n / 1e3).toFixed(0) + ' kB' : n + ' B');

const MONTH_NAMES = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
function fmtMonth(m) {  // '2026-07' -> 'Jul 2026'
  if (!m) return '—';
  return MONTH_NAMES[+m.slice(5, 7) - 1] + ' ' + m.slice(0, 4);
}
function monthAdd(m, n) {
  let y = +m.slice(0, 4), mo = +m.slice(5, 7) - 1 + n;
  y += Math.floor(mo / 12); mo = ((mo % 12) + 12) % 12;
  return `${y}-${String(mo + 1).padStart(2, '0')}`;
}
function monthDiff(a, b) {  // whole months from a to b
  return (+b.slice(0, 4) - +a.slice(0, 4)) * 12 + (+b.slice(5, 7) - +a.slice(5, 7));
}
function monthRange(a, b) {
  const out = [];
  for (let m = a; m <= b; m = monthAdd(m, 1)) out.push(m);
  return out;
}
const uid = () => 'id' + Math.random().toString(36).slice(2, 9);

/* ---------- tooltip ---------- */

const tooltip = () => $('#tooltip');
function showTip(text, x, y) {
  const t = tooltip();
  t.textContent = text;
  t.hidden = false;
  const pad = 12;
  t.style.left = Math.min(x + pad, window.innerWidth - t.offsetWidth - 8) + 'px';
  t.style.top = (y - t.offsetHeight - pad < 0 ? y + pad : y - t.offsetHeight - pad) + 'px';
}
function hideTip() { tooltip().hidden = true; }

/* ---------- amount entries ---------- */
/* Money boxes are plain text inputs run through evalAmount, so a pasted
   "$12,500" reads as 12500 instead of silently becoming zero, and quick
   what-ifs like "5200/2" or "2600*1.03" work in place. */

// Returns a number, null for an empty box, or NaN for text that can't be
// read — thousands commas, $ and spaces are ignored; + - * / and parens
// are evaluated (no exponentiation, no names, nothing else).
function evalAmount(text) {
  const s = String(text ?? '').replace(/[$,\s_]/g, '');
  if (s === '') return null;
  if (!/^[0-9.+\-*/()]+$/.test(s)) return NaN;
  let i = 0;
  const bad = () => { i = -1; return NaN; };
  const number = () => {
    const m = /^(\d+\.?\d*|\.\d+)/.exec(s.slice(i));
    if (!m) return bad();
    i += m[0].length;
    return parseFloat(m[0]);
  };
  const factor = () => {
    if (i < 0) return NaN;
    if (s[i] === '-') { i++; return -factor(); }
    if (s[i] === '+') { i++; return factor(); }
    if (s[i] === '(') {
      i++;
      const v = expr();
      if (i < 0 || s[i] !== ')') return bad();
      i++;
      return v;
    }
    return number();
  };
  const term = () => {
    let v = factor();
    while (i >= 0 && (s[i] === '*' || s[i] === '/')) {
      const op = s[i++];
      const r = factor();
      v = op === '*' ? v * r : v / r;
    }
    return v;
  };
  const expr = () => {
    let v = term();
    while (i >= 0 && (s[i] === '+' || s[i] === '-')) {
      const op = s[i++];
      const r = term();
      v = op === '+' ? v + r : v - r;
    }
    return v;
  };
  const v = expr();
  return i === s.length && Number.isFinite(v) ? v : NaN;
}

// A text box for a money/percent figure. onSet(v) gets the parsed number
// (null when the box is emptied) on every valid keystroke; unreadable text
// turns the box red and leaves the stored value alone. Leaving the box
// replaces an expression with its result. Arrow keys step like a number
// input used to.
function amountInput(opts) {
  const { value, onSet, onBlur, step = 1, decimals = 2 } = opts;
  const show = (v) => (v === null || v === undefined || v === ''
    ? '' : String(Math.round(v * 10 ** decimals) / 10 ** decimals));
  const inp = el('input', {
    type: 'text', inputmode: 'decimal', autocomplete: 'off', spellcheck: 'false',
    class: 'amount' + (opts.class ? ' ' + opts.class : ''),
    placeholder: opts.placeholder, title: opts.title,
    value: show(value),
  });
  const baseTitle = opts.title || '';
  const check = () => {
    const v = evalAmount(inp.value);
    const invalid = Number.isNaN(v);
    inp.classList.toggle('invalid', invalid);
    inp.title = invalid
      ? `Can't read “${inp.value}” — use digits, and + - * / ( ) for quick math`
      : baseTitle;
    return v;
  };
  inp.addEventListener('input', () => {
    const v = check();
    if (!Number.isNaN(v)) onSet(v);
  });
  inp.addEventListener('blur', () => {
    const v = check();
    if (!Number.isNaN(v)) inp.value = show(v);  // "5200/2" -> "2600"
    if (onBlur) onBlur();
  });
  inp.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    const v = evalAmount(inp.value);
    if (Number.isNaN(v)) return;
    e.preventDefault();
    const next = (v || 0) + (e.key === 'ArrowUp' ? step : -step);
    inp.value = show(next);
    check();
    onSet(next);
  });
  return inp;
}

/* ---------- data loading & config ---------- */

let loading = false;

async function load() {
  // one reload at a time: a second click while a big detail export is being
  // parsed would only queue up behind it on the server
  if (loading) return;
  loading = true;
  const btn = $('#reload-btn');
  btn.disabled = true;
  btn.textContent = 'Reloading…';
  const stopWatching = watchProgress();
  let received = false;
  try {
    const res = await fetch(api('/api/data'));
    const payload = await res.json();
    if (payload.error) throw new Error(payload.error);
    DATA = payload;
    received = true;
    $('#error-panel').hidden = true;
    initConfig();
    renderAll();
    MonthlyReview.refresh();
  } catch (err) {
    const panel = $('#error-panel');
    panel.hidden = false;
    const message = received ? 'Data loaded, but the dashboard could not finish displaying it. '
      : 'Could not load data: ';
    panel.replaceChildren(el('b', {}, message), String(err.message || err));
    if (PI) {
      panel.append(' ', el('a', { href: location.pathname }, 'Back to the data folder'));
    }
    $('#data-status').textContent = received ? 'Display incomplete' : 'Not loaded';
  } finally {
    stopWatching();
    loading = false;
    btn.disabled = false;
    btn.textContent = 'Reread local files';
  }
}

function watchProgress() {
  // While /api/data is in flight, ask the server what it is doing and say so
  // in the header: which file it is reading and how far along it is. A
  // reload with nothing new to parse returns before the first poll fires.
  const status = $('#data-status');
  const started = Date.now();
  let stopped = false;
  const tick = async () => {
    if (stopped) return;
    let p = null;
    try { p = await (await fetch('/api/progress')).json(); } catch { /* server busy */ }
    if (stopped) return;
    if (p && p.active && p.stage === 'reading' && p.file) {
      const pct = p.fileSize ? Math.min(100, Math.round(100 * p.fileBytes / p.fileSize)) : 0;
      status.textContent = `Reading ${p.file} — ${pct}% of ${fmtBytes(p.fileSize)}`
        + (p.fileCount > 1 ? ` (file ${p.fileIndex} of ${p.fileCount})` : '');
    } else if (p && p.active) {
      status.textContent = 'Reading exports… analyzing';
    } else if (Date.now() - started > 1500) {
      status.textContent = 'Reading the data folder…';
    }
  };
  const timer = setInterval(tick, 700);
  setTimeout(tick, 250);
  return () => { stopped = true; clearInterval(timer); };
}

function initConfig() {
  CFG = DATA.config && typeof DATA.config === 'object' ? DATA.config : {};
  CFG.people = Array.isArray(CFG.people) ? CFG.people : [];
  CFG.assignments = Array.isArray(CFG.assignments) ? CFG.assignments : [];
  CFG.overrides = CFG.overrides && typeof CFG.overrides === 'object' ? CFG.overrides : {};
  CFG.ui = CFG.ui && typeof CFG.ui === 'object' ? CFG.ui : {};
  CFG.escalation = CFG.escalation && typeof CFG.escalation === 'object'
    ? CFG.escalation : { ut: 0.03, gra: 0.05, fees: 0.02 };
  $('#show-notes').checked = !!CFG.ui.showNotes;
  const migrated = PayrollIdentity.migrate(CFG, DATA.people);
  const known = new Set(CFG.people.filter((p) => p.personKey).map(personKey).concat(CFG.hiddenPeople));
  let added = false;
  for (const det of DATA.people) {
    if (known.has(personKey(det))) continue;
    CFG.people.push({
      id: uid(), personKey: personKey(det), name: det.name,
      monthlySalary: det.monthlySalary || 0,
      fringeRate: det.fringeRate ?? 0, annualFees: det.annualFees || 0,
      source: 'payroll',
    });
    added = true;
  }
  if (added) PayrollIdentity.migrate(CFG, DATA.people);
  if (migrated || added) save();
}

let lastSave = Promise.resolve(true);

function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 600);
}

function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  const body = JSON.stringify(CFG);
  // Preserve edit order, including a final save just before a restart.
  lastSave = lastSave.then(async () => {
    const ind = $('#save-indicator');
    let ok = false;
    try {
      ok = (await fetch(api('/api/config'), { method: 'POST', body })).ok;
    } catch { /* Show the failure and retain the unsaved state. */ }
    ind.textContent = ok ? 'Saved ✓' : 'Save failed';
    ind.hidden = false;
    if (ok) setTimeout(() => { if (ind.textContent === 'Saved ✓') ind.hidden = true; }, 1500);
    return ok;
  });
}

async function prepareUpdate() {
  if (BudgetPlans.pending()) throw new Error('Finish or cancel your budget plan edits before updating.');
  if (MonthlyReview.pending()) throw new Error('Save your Ledger Reconciliation edits before updating.');
  if (loading || detailUploadBusy || summaryBusy || inboxImports) {
    throw new Error('Wait for the current load or import to finish, then try again.');
  }
  if (summaryTimer || inboxTimer) {
    if (!window.confirm('An Oracle download is pending. Stop watching for it and continue?')) return false;
    clearTimeout(summaryTimer);
    clearInterval(inboxTimer);
    summaryTimer = inboxTimer = watchingSince = watchingKind = null;
  }
  if (saveTimer !== null || !await lastSave) saveNow();
  if (!await lastSave) throw new Error('Could not save your edits. Update paused. Try again.');
  return true;
}

/* ---------- rendering ---------- */

let sectionsWired = false;

function setupSections() {
  // every section header toggles its body; state persists in the config
  if (!sectionsWired) {
    sectionsWired = true;
    document.querySelectorAll('section.collapsible > h2').forEach((h) => {
      h.addEventListener('click', () => {
        const sec = h.parentElement;
        sec.classList.toggle('collapsed');
        CFG.ui.collapsed = CFG.ui.collapsed || {};
        CFG.ui.collapsed[sec.dataset.key] = sec.classList.contains('collapsed');
        save();
      });
    });
  }
  const collapsed = CFG.ui.collapsed || {};
  // Get fresh data is wide open on a first run with no exports yet, and
  // tucked away once there is data to look at (the header button re-opens
  // it). Only a click on its header is remembered, so the default can
  // change as exports arrive.
  const hasData = DATA.projects.some((p) => p.inDashboard);
  document.querySelectorAll('section.collapsible').forEach((sec) => {
    const key = sec.dataset.key;
    const state = collapsed[key] !== undefined ? collapsed[key] : (key === 'getdata' && hasData);
    sec.classList.toggle('collapsed', !!state);
  });
}

function renderAll() {
  setupSections();
  renderProfiles();
  renderStatus();
  renderSummary();
  renderPortfolio();
  renderPeople();
  renderPayrollReconciliation();
  renderCharges();
  renderGetData();
  renderFreshness();
  DashboardTabs.defaultView(DATA.projects.some((p) => p.inDashboard));
}

function renderStatus() {
  const recognized = DATA.files.filter((f) => !['unrecognized', 'rpt3'].includes(f.type)
    && (!DATA.rpt3?.selected || f.type !== 'pi_dashboard'));
  // Raw CSVs are not automatically read. With a validated summary selected,
  // their presence is informational; freshness belongs to the active data.
  const skipped = DATA.files.filter((f) => f.reason && !(f.type === 'rpt3' && DATA.rpt3?.selected));
  const parts = DATA.rpt3?.selected
    ? `RPT3 summary · ${DATA.rpt3.projectCount} projects · ${DATA.rpt3.rowCount} categories`
      + (recognized.length ? ` · ${recognized.length} detail exports` : '')
    : recognized.length
    ? `${recognized.length} file${recognized.length === 1 ? '' : 's'} · ` +
      recognized.map((f) => f.name).join(', ')
    : `No exports read from ${folderLabel()} yet`;
  const where = PI ? `${folderLabel()} · ` : '';
  const note = skipped.length
    ? ` · ${skipped.length} file${skipped.length === 1 ? '' : 's'} need review (see below)` : '';
  // a top-up that landed shows up here first: the history now runs later
  const cov = DATA.coverage
    ? ` · detail history through ${DATA.coverage.to}`
      + (Object.keys(DATA.coverage.gaps || {}).length ? ' (with holes — see Get fresh data)' : '')
    : '';
  const reportDate = DATA.rpt3?.selected
    ? `Report date: ${DATA.rpt3.runDate || 'unavailable'}` : 'Report date: see source export';
  const imported = DATA.rpt3?.selected && DATA.rpt3.importedAt
    ? ` · Imported: ${new Date(DATA.rpt3.importedAt).toLocaleString()}` : '';
  const detailStatus = DATA.files.some((f) => f.type === 'detail')
    ? ' · Transactions loaded; date coverage unavailable' : ' · Transactions: not loaded';
  $('#data-status').textContent = `${where}${parts} · ${reportDate}${imported}${cov || detailStatus}${note}`;
  $('#data-status').title = `Local analysis generated: ${DATA.generated}`;

  // files that are there but not read — say so, and why, rather than
  // letting "reload did nothing" be the only clue
  const panel = $('#notice-panel');
  panel.replaceChildren();
  const prof = DATA.profile;
  if (skipped.length) {
    panel.append(el('div', { class: 'notice-head' },
      `In ${folderLabel()} but not imported:`));
    for (const f of skipped) {
      panel.append(el('div', { class: 'notice-row' },
        el('b', {}, f.name), ' — ' + f.reason));
    }
  }
  if (PI && prof && prof.root.files) {
    panel.append(el('div', { class: 'notice-row' },
      `This page reads ${folderLabel()}. There ${prof.root.files === 1 ? 'is' : 'are'} `
      + `${prof.root.files} export${prof.root.files === 1 ? '' : 's'} in ${prof.root.name}/ itself — `
      + `move them into ${folderLabel()}, or pick "My grants" in the Workspace menu.`));
  }
  panel.hidden = !panel.childElementCount;
}

/* ---------- PI folders ---------- */

function renderProfiles() {
  // The root is the personal workspace; each additional PI has a separate folder.
  const prof = DATA.profile || { current: '', root: { name: 'data', files: 0 }, profiles: [] };
  const wrap = $('#pi-switch');
  const sel = $('#pi-select');
  const chip = $('#pi-name');
  document.title = (prof.current ? prof.current + ' · ' : '') + 'Grant Dashboard++';
  chip.hidden = !prof.current;
  chip.textContent = prof.current;
  wrap.hidden = false;
  sel.replaceChildren();
  const opt = (value, label) => el('option', { value }, label);
  sel.append(opt('', 'My grants'));
  for (const p of prof.profiles) {
    sel.append(opt(p.name, 'Other PI: ' + p.name));
  }
  sel.append(opt('__new__', 'Other PI'));
  sel.value = prof.current;
  sel.onchange = () => {
    if (sel.value === '__new__') { sel.value = prof.current; newProfile(); }
    else switchProfile(sel.value);
  };
}

function switchProfile(name) {
  const target = location.pathname + (name ? '?pi=' + encodeURIComponent(name) : '') + location.hash;
  location.assign(target);
}

async function newProfile() {
  const name = window.prompt(
    'Name the other PI workspace. It will keep its own reports and planning settings. '
    + 'Your My grants workspace stays unchanged.');
  if (name === null || !name.trim()) return;
  try {
    const res = await fetch(api('/api/profiles', null, ''), {
      method: 'POST', body: JSON.stringify({ name: name.trim() }),
    });
    const result = await res.json();
    if (result.error) throw new Error(result.error);
    switchProfile(result.name);
  } catch (err) {
    window.alert('Could not create the folder: ' + (err.message || err));
  }
}

function severityLabel(s) {
  return { critical: 'Critical', serious: 'Serious', warning: 'Warning', info: 'Note' }[s] || s;
}

function renderFlags() {
  const box = $('#flags');
  box.replaceChildren();
  const health = GrantHealth.freshness(DATA);
  const items = [];
  const add = (severity, title, detail, view) => items.push({ severity, title, detail, view });
  if (health.summary.status !== 'Recent') add('warning', health.summary.name + ': ' + health.summary.status,
    'Report date: ' + (health.summary.runDate || 'unknown') + '. Refresh the summary or review its source date.', 'imports');
  for (const d of health.details) {
    if (d.status !== 'Recent') add('warning', d.name + ': transactions ' + d.status.toLowerCase(),
      'A dated export covering through ' + health.through + ' is needed. Local file dates and the latest posted charge do not establish freshness.', 'imports');
  }
  for (const p of DATA.projects.filter(p => p.inDashboard)) {
    const days = GrantHealth.age(DATA.today, p.end);
    if (days !== null && days <= 90) add(days < 0 ? 'serious' : 'warning',
      p.shortName + (days < 0 ? ': reported end date has passed' : ': ends within 90 days'),
      'Reported end: ' + p.end + '. ' + ((CFG.overrides[p.id] || {}).expectedEnd
        ? 'Planning end: ' + effectiveEnd(p) + '; confirm the extension separately.' : 'Review remaining costs and the planned funding split.'), 'grants');
  }
  for (const report of DATA.payrollReconciliation || []) {
    const differences = Object.entries(report.comparisons).filter(([, c]) => c.status === 'difference');
    const unavailable = Object.values(report.comparisons).some(c => c.status === 'unavailable');
    if (differences.length) add('serious', report.name + ': payroll totals differ',
      differences.map(([k, c]) => k + ': ' + fmtCents.format(c.difference)).join(' · ')
        + '. Compare report periods before interpreting the difference.', 'reconciliation');
    else if (unavailable) add('warning', report.name + ': payroll reconciliation incomplete',
      'A summary category or transaction detail is missing.', 'reconciliation');
    const unresolved = (report.people || []).filter(p => p.identityStatus !== 'employee_id');
    if (unresolved.length) {
      const project = DATA.projects.find(p => p.id === report.project);
      const recentFrom = monthAdd(DATA.today.slice(0, 7), -12) + '-01';
      const historical = !project?.unattributedRecentSalaryRows
        && unresolved.every(p => p.lastDate && p.lastDate < recentFrom);
      const totalsMatch = ['salary', 'fringe'].every(k => report.comparisons[k]?.status === 'match');
      add('warning', report.name + (historical ? ': historical employee-attribution gaps' : ': employee-attribution gaps'),
        unresolved.reduce((n, p) => n + (p.salaryRows || 0) + (p.fringeRows || 0), 0)
          + ' records lack verified employee IDs. These charges already count toward grant spending. '
          + (totalsMatch ? 'Salary and fringe totals match. ' : '')
          + (historical ? 'Historical payroll evidence is needed to identify the recipients.'
            : 'Payroll evidence is needed to identify the recipients; matching amounts alone cannot resolve this.'), 'reconciliation');
    }
  }
  const selection = grantFilter();
  if (selection.selected.length) {
    if (!cardModel) add('warning', 'Forecast on hold',
      'Selected grants do not pass the transaction-history and payroll checks. Open Forecast for the missing evidence.', 'forecast');
    for (const entry of forecastMembership(selection.selectedSet).filter(e => !e.eligible)) {
      add('warning', entry.person.name + ': excluded from forecast', entry.reason, 'people');
    }
  }
  for (const f of Object.values(cardModel?.forecast?.byProject || {})) {
    if (f.firstGap) {
      const p = DATA.projects.find(p => p.id === f.id);
      add('serious', p.shortName + ': funding gap in ' + fmtMonth(f.firstGap),
        f.firstGapReason + '. ' + fmtCents.format(f.shortfall) + ' unfunded through the modeled horizon. Other grants do not cover this automatically.', 'forecast');
    }
  }
  for (const f of DATA.flags || []) {
    if (['past_end', 'ending_soon'].includes(f.kind)) continue;
    add(f.severity, f.title, f.detail, 'grants');
  }
  const order = { critical: 0, serious: 1, warning: 2, info: 3 };
  items.sort((a, b) => (order[a.severity] ?? 4) - (order[b.severity] ?? 4));
  const shown = items.filter(f => $('#show-notes').checked || f.severity !== 'info');
  $('#attention-count').textContent = '· ' + shown.length;
  if (!shown.length) box.append(el('p', { class: 'flag-empty' },
    'No attention items in the loaded reports and current plan. This does not establish completeness or spending authorization.'));
  for (const f of shown) box.append(el('div', { class: 'flag attention-item' },
    el('span', { class: 'sev sev-' + f.severity }, severityLabel(f.severity)),
    el('div', {}, el('b', {}, f.title), el('p', { class: 'hint' }, f.detail)),
    el('button', { class: 'btn', onclick: () => DashboardTabs.open(f.view, true) },
      ({ imports: 'Review data', grants: 'Review grant', people: 'Review person', forecast: 'Review forecast', reconciliation: 'View details' })[f.view])));
  if (items.length > shown.length) box.append(el('p', { class: 'hint' },
    (items.length - shown.length) + ' note-level items hidden.'));
}

function reportDateLabel(value) {
  if (!value) return 'Unknown';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return String(value);
  const hasTime = String(value).includes('T');
  return new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', day: 'numeric',
    timeZone: hasTime ? 'America/New_York' : 'UTC',
    ...(hasTime ? { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' } : {}) }).format(date);
}

function renderFreshness() {
  const health = GrantHealth.freshness(DATA);
  const summary = health.summary;
  const ageText = value => value === null ? 'Age unknown' : value < 0 ? 'Future date' : value + ' days old';
  const badge = status => el('span', { class: 'freshness-badge ' + (status === 'Recent' ? 'recent' : 'review') }, status);
  const overview = $('#freshness-overview');
  const recent = health.details.filter(d => d.status === 'Recent').length;
  overview.replaceChildren(el('p', {}, summary.name + ': ', badge(summary.status),
    ' · Report date: ' + reportDateLabel(summary.runDate) + ' · ' + ageText(summary.age)),
    el('p', {}, 'Transactions: ' + recent + ' of ' + health.details.length + ' grants have recent exports and current coverage.'),
    el('p', { class: 'hint' }, 'Assessed as of ' + DATA.today + '. Recent means a report generated within ' + health.maxAgeDays
      + ' days. Transaction coverage must reach ' + health.through + ', with no known gaps. Recent does not mean complete.'),
    el('button', { class: 'btn', onclick: () => DashboardTabs.open('imports', true) }, 'Review freshness and refresh'));
  const box = $('#data-freshness');
  box.replaceChildren(el('p', { class: 'hint' }, 'Report age and accounting coverage are checked separately. '
    + 'Reloading or copying a file does not refresh its report date. A quiet grant can have an old latest charge and a recent export. '
    + 'Reports older than ' + health.maxAgeDays + ' days need refresh; unknown dates are not treated as recent.'),
    el('p', {}, summary.name + ': ', badge(summary.status), ' · Report run: ' + reportDateLabel(summary.runDate)
      + ' · ' + ageText(summary.age) + ' · Imported locally: ' + (summary.importedAt ? reportDateLabel(summary.importedAt) : 'not recorded')));
  if (!DATA.rpt3?.selected) {
    const files = (DATA.files || []).filter(f => f.type === 'pi_dashboard');
    box.append(el('p', { class: 'hint' }, 'FDI report run dates are not available. Local file modified: '
      + (files.map(f => f.modified).sort().at(-1) || 'unknown') + ' (not proof of export freshness).'));
  }
  const table = el('table', { class: 'cats freshness-table' }, el('tr', {},
    ...['Grant / RPT007', 'Status', 'Report covering last complete month', 'Loaded accounting coverage', 'Latest posted charge', 'Local file modified']
      .map(label => el('th', {}, label))));
  for (const d of health.details) {
    table.append(el('tr', {}, el('td', {}, d.name), el('td', {}, badge(d.status)),
      el('td', {}, reportDateLabel(d.runDate), el('div', { class: 'hint' }, ageText(d.age))),
      el('td', {}, d.window ? d.window.join(' → ') : 'Unknown'),
      el('td', {}, d.latestCharge || 'None dated'), el('td', {}, d.modified || 'Unknown')));
  }
  box.append(el('div', { class: 'payroll-scroll' }, table));
  const sources = el('details', { class: 'freshness-sources' }, el('summary', {}, 'Source files and report dates'));
  for (const d of health.details) sources.append(el('div', {}, el('b', {}, d.name),
    ...(d.sources.length ? d.sources.map(source => el('p', { class: 'hint' }, source.name
      + ' · Report run: ' + (source.runDate ? reportDateLabel(source.runDate) : 'unknown or inconsistent') + ' · Window: '
      + (source.windows || []).map(w => w.join(' → ')).join('; '))) : [el('p', { class: 'hint' }, 'No source dates available.')])));
  box.append(sources);
  const rawSummaries = (DATA.files || []).filter(f => f.type === 'rpt3');
  if (DATA.rpt3?.selected && rawSummaries.length) {
    box.append(el('details', { class: 'freshness-sources' },
      el('summary', {}, 'Other local summary files (' + rawSummaries.length + ')'),
      el('p', { class: 'hint' }, 'The dashboard uses your validated saved summary. These raw CSVs are not read automatically '
        + 'and have not been compared with it. To use a different export, select it with Choose summary CSV below.'),
      ...rawSummaries.map(f => el('p', { class: 'hint' }, f.name))));
  }
}

/* ----- portfolio summary ----- */

function grantFilter() {
  // The selection scopes the scenario and people graying, never grant visibility.
  // isActive honours the per-award "treat as active" override, and
  // effectiveEnd supplies the month its money lasts through
  const all = DATA.projects.filter((p) =>
    p.inDashboard && isActive(p) && effectiveEnd(p));
  const excluded = new Set((CFG.ui && CFG.ui.excluded) || []);
  const selected = all.filter((p) => !excluded.has(p.id));
  return {
    all, selected,
    selectedSet: new Set(selected.map((p) => p.id)),
    filterActive: selected.length < all.length,
  };
}

function postedPersonCost(person, projects, month) {
  return [...projects].reduce((sum, project) =>
    sum + (person?.postedCostsByProject?.[project]?.[month]?.total || 0), 0);
}

function historicalCostsNote() {
  return el('p', { class: 'hint' }, 'Historical person bars use posted salary, fringe, and employee-linked fees only. '
    + 'Indirect costs, unidentified payroll, and other grant charges stay in Other / unassigned grant costs. '
    + 'Net credits appear below zero. Lighter bars are projections using planning assumptions; undated charges are not plotted.');
}

function forecastMembership(selectedSet) {
  const curMonth = DATA.today.slice(0, 7);
  const listed = new Set(CFG.people.map(personKey));
  const hidden = DATA.people.filter((d) => !listed.has(personKey(d))
    && (CFG.hiddenPeople || []).includes(personKey(d)))
    .map((d) => ({ ...d, source: 'payroll', hiddenFromForecast: true }));
  return CFG.people.concat(hidden).map((person) => {
    const original = detectedPerson(person);
    const shares = supportShares(person, original);
    const det = original ? { ...original, support: { ...original.support, shares } }
      : { facultySalary: false, paidMonthNums: [], gra: (person.fringeRate || 0) < .13, support: { shares } };
    let reason = '';
    if (person.hiddenFromForecast) reason = 'Removed from People; restore to include.';
    else if (person.identityReview) reason = person.identityReview;
    else if (original?.identityStatus && original.identityStatus !== 'employee_id') reason = 'Employee ID missing or ambiguous.';
    else if (person.endMonth && person.endMonth < curMonth) reason = 'Expected end date has passed (' + person.endMonth + ').';
    else if (!shares.length) reason = original?.support?.review || 'No grant support split is set.';
    else if (!selectedSet.size) reason = 'No grants selected for this scenario.';
    else if (!shares.some((s) => selectedSet.has(s.project) && s.pct > 0)) reason = 'No positive support share on a selected grant.';
    else if (original && !(original.lastPaid && monthDiff(original.lastPaid, curMonth) <= 2) && !hasSplitOverride(person)) {
      reason = 'Last salary ' + (original.lastPaid || 'unknown') + '; outside the two-month recency window.'
        + (original.facultySalary ? ' Seasonal faculty: review future support and set a planning split if appropriate.' : '');
    }
    const eligible = !reason;
    if (eligible) reason = person.startMonth && person.startMonth > curMonth
      ? 'Scheduled to start ' + person.startMonth + '.'
      : hasSplitOverride(person) ? 'Using your planning support split.'
        : 'Recent payroll; using the latest recorded support split.';
    return { person, det, original, eligible, reason };
  });
}

function forecastMembershipView(entries, ready) {
  const eligible = entries.filter((e) => e.eligible).length;
  const panel = el('details', { class: 'forecast-membership', open: true },
    el('summary', {}, 'Forecast membership · ' + (ready ? eligible + ' included' : 'forecast not running')
      + ' · ' + (entries.length - eligible) + ' excluded'),
    el('p', { class: 'hint' }, 'Membership uses the same rules as the forecast. Recent means paid within two months of '
      + DATA.today.slice(0, 7) + '; a reviewed planning split can include someone without recent pay. '
      + 'These are saved planning assumptions, not verified appointments.'
      + (!ready ? ' Eligible people stay on hold until grants are selected and data checks pass.' : '')));
  if (!entries.length) {
    panel.append(el('p', { class: 'hint' }, 'No payroll or manually entered people to evaluate.'));
    return panel;
  }
  const table = el('table', { class: 'cats' }, el('tr', {},
    ...['Person', 'Forecast', 'Reason', 'Saved assumptions'].map((v) => el('th', {}, v))));
  for (const { person, det, original, eligible, reason } of entries) {
    const split = (det.support?.shares || []).map((s) => {
      const project = DATA.projects.find((p) => p.id === s.project);
      return (project?.shortName || s.project) + ' ' + Math.round(s.pct * 1000) / 10 + '%';
    }).join(' · ');
    const assumptions = [fmtCents.format(person.monthlySalary || 0) + ' salary/mo',
      ((person.fringeRate || 0) * 100).toFixed(1) + '% fringe',
      fmtCents.format(person.annualFees || 0) + ' fees/yr', split || 'No support split',
      original?.lastPaid ? 'Last salary: ' + original.lastPaid : 'No posted salary month'];
    if (det.facultySalary) assumptions.push('Salary months: ' + (det.paidMonthNums || []).map((m) => MONTH_NAMES[m - 1]).join(', '));
    if (person.startMonth) assumptions.push('Start: ' + person.startMonth);
    if (person.endMonth) assumptions.push('Expected end: ' + person.endMonth);
    if (person.payChangeMonth && person.payChangeSalary != null) assumptions.push('Pay change: '
      + person.payChangeMonth + ' → ' + fmtCents.format(person.payChangeSalary) + '/mo');
    table.append(el('tr', { 'data-person-key': personKey(person) },
      el('td', {}, PayrollIdentity.label(original || person)),
      el('td', {}, !eligible ? 'Excluded' : !ready ? 'On hold'
        : person.startMonth && person.startMonth > DATA.today.slice(0, 7) ? 'Scheduled' : 'Included'),
      el('td', {}, reason), el('td', {}, assumptions.map((value) => el('div', {}, value)))));
  }
  panel.append(el('div', { class: 'payroll-scroll' }, table));
  return panel;
}

function renderSummary() {
  renderForecast();
  if (typeof BudgetPlans !== 'undefined') BudgetPlans.render();
  renderFlags();
  renderEmployeeCosts(DATA.projects.filter(p => p.inDashboard));
}

function renderForecast() {
  const box = $('#summary');
  box.replaceChildren();
  cardModel = null;
  personColors = new Map();
  const projects = DATA.projects.filter((p) => p.inDashboard);
  const overview = $('#overview');
  overview.replaceChildren();
  if (projects.length) {
    overview.append(el('div', { class: 'overview' },
      el('h3', {}, `All grants · ${projects.length}`),
      el('p', {}, 'Budget ', money(projects.reduce((sum, p) => sum + p.totals.budget, 0)),
        ' · Spending ', money(projects.reduce((sum, p) => sum + p.totals.spent, 0)),
        ' · Remaining ', money(projects.reduce((sum, p) => sum + p.totals.remaining, 0))),
      DATA.rpt3?.selected ? el('p', { class: 'hint' },
        'RPT3 balances include past-end projects and are not confirmed available funds. '
        + 'Project status must be verified before including a grant in a scenario.') : null));
    const table = el('table', { class: 'cats' }, el('tr', {},
      ...['Grant', 'Budget', 'Spent', 'Remaining', 'Reported end date'].map((label) => el('th', {}, label))));
    for (const p of projects) table.append(el('tr', {},
      el('td', {}, p.shortName), el('td', {}, money(p.totals.budget)),
      el('td', {}, money(p.totals.spent)), el('td', {}, money(p.totals.remaining)), el('td', {}, p.end || 'Unknown')));
    overview.append(el('div', { class: 'overview-scroll' }, table),
      el('div', { class: 'view-links' },
        el('button', { class: 'btn', onclick: () => DashboardTabs.open('grants', true) }, 'View grant details'),
        el('button', { class: 'btn', onclick: () => DashboardTabs.open('forecast', true) }, 'Open forecast')));
  } else {
    overview.append(el('p', {}, 'No grant data loaded in this workspace.'),
      el('button', { class: 'btn', onclick: () => $('#getdata-btn').click() }, 'Import grant data'));
  }
  const curMonth = DATA.today.slice(0, 7);
  const filter = grantFilter();
  const missingNote = missingAwardsNote(filter);
  box.append(el('h3', { id: 'scenario-heading' },
    `Selected scenario · ${filter.selected.length} of ${projects.length} grants`));
  box.append(el('p', { class: 'hint' },
    'Select grants for planning below. Every grant remains available in Grant balances.'));
  if (!filter.all.length) {
    if (missingNote) box.append(missingNote);
    return;
  }

  // Checkbox chips determine scenario membership only,
  // with a one-click all/none toggle
  const allOn = filter.selected.length === filter.all.length;
  box.append(el('div', { class: 'grant-filter' },
    filter.all.map((p) => el('label', { class: 'check' },
      el('input', {
        type: 'checkbox', checked: filter.selectedSet.has(p.id) || null,
        onchange: (e) => {
          const ex = new Set((CFG.ui && CFG.ui.excluded) || []);
          if (e.target.checked) ex.delete(p.id); else ex.add(p.id);
          CFG.ui.excluded = [...ex];
          save(); renderAll();
        },
      }), ` ${p.shortName}`)),
    filter.all.length > 1 ? el('button', {
      class: 'btn btn-x grant-filter-all',
      title: allOn ? 'Untick every award' : 'Tick every award',
      onclick: () => {
        CFG.ui.excluded = allOn ? filter.all.map((p) => p.id) : [];
        save(); renderAll();
      },
    }, allOn ? 'Select none' : 'Select all') : null));
  if (missingNote) box.append(missingNote);

  const active = filter.selected;
  const selectedSet = filter.selectedSet;
  const membership = forecastMembership(selectedSet);
  const freshness = GrantHealth.freshness(DATA);
  const oldInputs = [freshness.summary, ...freshness.details.filter(d => selectedSet.has(d.project))]
    .filter(d => d.status !== 'Recent');
  if (oldInputs.length) box.append(el('p', { class: 'identity-warning' },
    'Input freshness needs review: ' + oldInputs.map(d => d.name + ' — ' + d.status).join('; ') + '. ',
    el('button', { class: 'btn', onclick: () => DashboardTabs.open('imports', true) }, 'Review data freshness')));
  box.append(forecastMembershipView(membership, active.length > 0 && GrantEvidence.assess(active, DATA.today).ready));
  if (!active.length) {
    box.append(el('p', { class: 'hint' }, 'No grants selected for this scenario. Grant balances remain available in the Grants tab.'));
    personColors = new Map();
    return;
  }

  const totBudget = active.reduce((a, p) => a + p.totals.budget, 0);
  const totSpent = active.reduce((a, p) => a + p.totals.spent, 0);
  const available = active.reduce((a, p) => a + p.totals.remaining - p.totals.committed, 0);
  const evidence = GrantEvidence.assess(active, DATA.today);
  if (!evidence.ready) {
    const reasons = [];
    if (evidence.missing.length) reasons.push('Transaction details missing for ' + evidence.missing.map((p) => p.id).join(', ') + '.');
    if (evidence.noHistory.length) reasons.push('No completed-month transaction history for ' + evidence.noHistory.map((p) => p.id).join(', ') + '.');
    if (evidence.stale.length) reasons.push(`Refresh detail coverage through ${evidence.through}.`);
    if (evidence.gaps.length) reasons.push('The recent transaction coverage has gaps.');
    if (evidence.unmatchedPayroll.length) reasons.push('Payroll costs could not be linked to verified employees for '
      + evidence.unmatchedPayroll.map((p) => p.id).join(', ') + '.');
    box.append(el('div', { class: 'sim-card evidence-note', id: 'scenario-evidence' },
      el('h3', {}, evidence.payrollLabel),
      el('p', {}, 'Selected budget ', money(totBudget), ' · Spending ', money(totSpent),
        ' · Reported balance ', money(available)),
      el('p', {}, reasons.join(' ')),
      el('p', { class: 'hint' },
        'People costs and a funded-through date cannot be established from these reports. '
        + 'Manual people entries are saved for planning; they do not establish actual payroll.'),
      evidence.lifetimeAverage !== null ? el('p', {}, 'Rough lifetime spending average: ',
        money(evidence.lifetimeAverage, '/mo'),
        el('span', { class: 'hint' }, ' — all costs over elapsed project time, including payroll; not a 12-month trend or a forecast.')) : null,
      el('button', { class: 'btn', onclick: () => $('#getdata-btn').click() }, 'Load transaction details')));
    return;
  }

  // Per-person cost = salary + fringe, times (1 + their F&A rate), plus
  // fees/tuition (/12, excluded from F&A per MTDC). Costs are scoped to the
  // selected awards via each person's support split: `frac` is the fraction
  // of their support on selected awards (scales fees), `mult` additionally
  // folds in each selected award's F&A rate (scales salary+fringe). With
  // everything selected, frac = 1 and this matches the unfiltered model.
  const faOf = (pid) => {
    const ov = CFG.overrides[pid] || {};
    const proj = DATA.projects.find((p) => p.id === pid);
    return ov.faRate ?? (proj ? proj.faRate : null) ?? 0;
  };
  const shareMults = (det) => {
    let frac = 0, mult = 0;
    const s = det && det.support;
    for (const sh of (s && s.shares) || []) {
      if (!selectedSet.has(sh.project)) continue;
      const pct = Math.max(0, sh.pct || 0);
      frac += pct;
      mult += pct * (1 + faOf(sh.project));
    }
    return { frac, mult };
  };

  // Membership explanations and modeled costs use the same decisions.
  const team = membership.filter((entry) => entry.eligible)
    .map(({ person, det }) => ({ person, det }));
  // escalation: raises compound each August in projected months (UT and
  // GRA salary rates, plus a fees/tuition rate — editable in People).
  // A scheduled pay change resets the escalation reference: its amount is
  // taken at face value for its month and escalates from there.
  const esc = CFG.escalation;
  const augustsBetween = (fromM, toM) => {
    if (toM <= fromM) return 0;
    let n = 0;
    for (let y = +fromM.slice(0, 4); y <= +toM.slice(0, 4); y++) {
      const aug = `${y}-08`;
      if (aug > fromM && aug <= toM) n++;
    }
    return n;
  };
  const escFactor = (rate, fromM, toM) => Math.pow(1 + (rate || 0), augustsBetween(fromM, toM));
  const salaryAt = (person, det, m) => {
    let base = person.monthlySalary || 0;
    let ref = curMonth;
    if (person.payChangeMonth && person.payChangeSalary != null
        && m >= person.payChangeMonth) {
      base = person.payChangeSalary;
      ref = person.payChangeMonth;
    }
    return base * escFactor(det && det.gra ? esc.gra : esc.ut, ref, m);
  };
  const feesAt = (person, m) => (person.annualFees || 0) / 12 * escFactor(esc.fees, curMonth, m);
  // non-personnel spending trend: 12-month average of the "other" component
  // (projects without transaction detail contribute their whole burn here)
  // per-award non-personnel trend: calendar-month average (quiet months
  // count as zero) anchored at the last complete month, with the F&A
  // generated by personnel removed — that travels with each person instead
  const projectOtherTrend = (p) => {
    const parts = p.monthlyParts || {};
    const keys = Object.keys(parts).filter((m) => m < curMonth).sort();
    if (!keys.length) return p.burn.avg12 ?? p.burn.linear ?? 0;
    const fa = faOf(p.id);
    const lastComplete = monthAdd(curMonth, -1);
    const window = [];
    for (let i = 0; i < 12; i++) {
      const m = monthAdd(lastComplete, -i);
      if (m >= keys[0]) window.push(m);
    }
    if (!window.length) return 0;
    const net = window.reduce((a, m) => {
      const pt = parts[m] || {};
      const personnelIdc = ((pt.personnel || 0) + (pt.fac || 0)) * fa;
      return a + Math.max(0, (pt.other || 0) - personnelIdc);
    }, 0);
    return net / window.length;
  };
  let otherTrend = 0;
  const otherBreakdown = [];
  for (const p of active) {
    const v = projectOtherTrend(p);
    otherTrend += v;
    otherBreakdown.push(`${p.shortName}: ${fmt$(v)}/mo`);
  }

  // one person's monthly cost attributable to ONE award — the same rules
  // the summary uses, so card projections agree with the portfolio view
  const personCostParts = (pid, t, m) => {
    const { person, det } = t;
    const share = det.support.shares.find(s => s.project === pid);
    const pct = Math.max(0, share?.pct || 0);
    if (!pct || (person.endMonth && m > person.endMonth) || (person.startMonth && m < person.startMonth))
      return { salary:0, fringe:0, payroll:0, fees:0 };
    const paid = !det.facultySalary || (det.paidMonthNums || []).includes(+m.slice(5, 7));
    const salary = paid ? salaryAt(person, det, m) * pct : 0;
    const fringe = salary * (person.fringeRate || 0);
    const payroll = (salary + fringe) * (1 + faOf(pid));
    return { salary, fringe, payroll, fees: feesAt(person, m) * pct };
  };
  const personCostOn = (pid, t, m) => {
    const { payroll, fees } = personCostParts(pid, t, m);
    return payroll + fees;
  };
  // Each grant pays only its assigned costs. Salary planned beyond an end
  // date remains visible as unfunded; other-spending trends stop at that end.
  const horizon = active.map(effectiveEnd).sort().at(-1);
  const months = monthRange(curMonth, horizon);
  const plans = active.map(p => ({
    id: p.id, start: (p.start || '').slice(0, 7), end: effectiveEnd(p),
    opening: p.totals.remaining - p.totals.committed + ((p.monthly || {})[curMonth] || 0)
      + ((CFG.overrides[p.id] || {}).expectedExtra || 0),
  }));
  const grantOtherCost = (p, m) => m <= effectiveEnd(p) && (!p.start || m >= p.start.slice(0, 7))
    ? projectOtherTrend(p) : 0;
  const forecast = GrantForecast.project(plans, months, (pid, m) => {
    const p = active.find(p => p.id === pid);
    return team.reduce((sum, t) => sum + personCostOn(pid, t, m), 0) + grantOtherCost(p, m);
  });
  cardModel = { team, personCostOn, personCostParts, projectOtherTrend, faOf, selectedSet, forecast };
  const extraTotal = active.reduce((sum, p) => sum + ((CFG.overrides[p.id] || {}).expectedExtra || 0), 0);
  const series = forecast.series;
  const runsOut = forecast.firstGap;
  const unmet = forecast.shortfall;
  const expired = forecast.unusedAtEnd;

  // team cost decomposition: year-round people vs. PI/faculty summer salary
  const loadedOf = (t) => (t.person.monthlySalary || 0) * (1 + (t.person.fringeRate || 0))
    * shareMults(t.det).mult;
  const feesOf = (t) => (t.person.annualFees || 0) / 12 * shareMults(t.det).frac;
  // future hires (start month ahead) count in the projection, not in the
  // "current team" headline
  const startedNow = team.filter((t) => !t.person.startMonth || t.person.startMonth <= curMonth);
  const yearRound = startedNow.filter((t) => !t.det.facultySalary);
  const summerFolk = startedNow.filter((t) => t.det.facultySalary);
  const baseMonthly = yearRound.reduce((a, t) => a + loadedOf(t) + feesOf(t), 0)
    + summerFolk.reduce((a, t) => a + feesOf(t), 0);
  const peakMonthly = baseMonthly + summerFolk.reduce((a, t) => a + loadedOf(t), 0);
  const summerMonths = [...new Set(summerFolk.flatMap((t) => t.det.paidMonthNums || []))]
    .sort((a, b) => a - b).map((n) => MONTH_NAMES[n - 1]).join('/');

  const fundedThrough = runsOut === null ? horizon : monthAdd(runsOut, -1);

  const card = el('div', { class: 'sim-card' });
  const stat = (label, value, note, cls) => el('div', { class: 'stat' },
    el('div', { class: 'stat-label' }, label),
    el('div', { class: 'stat-value' + (cls ? ' ' + cls : '') }, value),
    note ? el('div', { class: 'stat-note' }, note) : null);

  card.append(el('div', { class: 'sim-stats' },
    stat('Grants in scenario', String(active.length),
      [money(totBudget), ' total · ', money(totSpent), ' spent']),
    stat('Reported balance', money(available),
      [(extraTotal > 0 ? ['+ ', money(extraTotal), ' expected (entered manually) · '] : ''),
       (expired > 0
         ? el('span', { class: 'expires-warn' }, money(expired), ' projected unused across grant end dates')
         : 'selected grants; spending availability requires confirmation')]),
    stat('Modeled people cost', team.length ? money(baseMonthly, '/mo') : 'No matched people',
      team.length ? `${yearRound.length} modeled people year-round — salary+fringe+fees+their F&A`
        + (summerFolk.length
          ? ` · ${fmtCents.format(peakMonthly)}/mo in ${summerMonths} (${summerFolk.map((t) => t.person.name).join(', ')} summer salary)`
          : '')
        + (team.some((t) => t.person.endMonth || t.person.payChangeMonth)
          ? ' · scheduled departures/pay changes applied' : '')
        : 'No people matched to this scenario in the loaded records; payroll completeness is unverified.'),
    (() => {
      const s = stat('Other spending estimate', money(otherTrend, '/mo'),
        'Average over available history, up to 12 complete months; personnel F&A is estimated separately.');
      s.title = otherBreakdown.join('\n');
      return s;
    })(),
    stat('Scenario funded through', fmtMonth(fundedThrough),
      runsOut === null
        ? 'Assigned costs covered through the modeled horizon; grants are not pooled.'
        : ['First grant funding gap: ', fmtMonth(runsOut), ' · ', money(unmet), ` unfunded through ${fmtMonth(horizon)}; surpluses on other grants do not offset this.`],
      runsOut === null ? 'ok' : 'bad')));

  card.append(el('p', { class: 'hint' }, 'Each grant pays its assigned salary, fringe, fees, F&A, and other spending. '
    + 'Support splits never move automatically. Planned personnel costs after a grant ends remain unfunded until you revise the plan. '
    + 'The current month is modeled in full, with posted current-month costs added back to the opening balance. '
    + 'End dates are modeled by month, including the final month; expected funding is assumed available immediately and is not confirmed.'),
    el('p', { class: 'hint' }, 'The combined balance chart can stay positive while a grant has a funding gap. Use the grant results below.'));
  const grantTable = el('table', { class: 'cats grant-forecast' }, el('tr', {},
    ...['Grant', 'Planned end', 'First funding gap', 'Balance at planned end', 'Unfunded through ' + fmtMonth(horizon)]
      .map(label => el('th', {}, label))));
  for (const p of active) {
    const f = forecast.byProject[p.id];
    grantTable.append(el('tr', { 'data-project': p.id },
      el('td', {}, p.shortName), el('td', {}, fmtMonth(f.end)),
      el('td', {}, f.firstGap ? fmtMonth(f.firstGap) + ' · ' + f.firstGapReason : 'None in modeled horizon'),
      el('td', { class: f.atEnd < 0 ? 'neg' : '' }, money(f.atEnd)),
      el('td', { class: f.shortfall > 0 ? 'neg' : '' }, money(f.shortfall))));
  }
  card.append(el('div', { class: 'payroll-scroll' }, grantTable));

  // ground the projection with reconstructed history: total available funds
  // over the last ~18 months, rebuilt backwards from today's balances the
  // same way the per-award charts are
  // history stops at the last COMPLETE month; the current (partial) month
  // belongs to the projection
  let histMonths = [];
  const lastComplete = monthAdd(curMonth, -1);
  const detailMonths = [...new Set(active.flatMap((p) =>
    Object.keys(p.monthly || {}).filter((m) => m < curMonth)))].sort();
  if (detailMonths.length && detailMonths[0] <= lastComplete) {
    histMonths = monthRange(detailMonths[0], lastComplete).slice(-18);
  }
  const histTotals = histMonths.map(() => 0);
  for (const p of active) {
    let bal = p.totals.remaining - p.totals.committed;
    const balBy = { [curMonth]: bal };
    let cursor = curMonth;
    if (histMonths.length) {
      for (let m = monthAdd(curMonth, -1); m >= histMonths[0]; m = monthAdd(m, -1)) {
        bal += (p.monthly || {})[cursor] || 0;
        balBy[m] = bal;
        cursor = m;
      }
    }
    // an award contributes nothing before it started — new money shows as a
    // step up in the history, which is exactly what "bringing money in" looks like
    const startMonth = p.start ? p.start.slice(0, 7) : null;
    histMonths.forEach((m, i) => {
      if (!startMonth || m >= startMonth) histTotals[i] += balBy[m];
    });
  }

  const timeline = histMonths.concat(months);
  const actualSeries = timeline.map((m, i) => (i < histMonths.length ? histTotals[i] : null));
  const projSeries = timeline.map((m, i) => {
    if (i < histMonths.length - 1) return null;
    // join at the last complete month's actual balance
    if (i === histMonths.length - 1) return histTotals[histMonths.length - 1];
    return series[i - histMonths.length];
  });

  // stacked monthly-cost bars under the balance line: one color per person
  // (history from payroll, projection from the People table incl. expected
  // ends and pay changes), gray for spending not tied to a person
  const projStart = histMonths.length;
  const cfgByKey = new Map(CFG.people.map((p) => [personKey(p), p]));
  const teamByKey = new Map(team.map((t) => [personKey(t.person), t]));
  const candidates = new Map();  // stable person key -> detected record
  for (const d of DATA.people) {
    if (Object.values(d.postedCostsByProject || {}).some((months) => Object.keys(months).some((m) => m >= (histMonths[0] || curMonth) && m <= curMonth))) {
      candidates.set(personKey(d), d);
    }
  }
  for (const t of team) candidates.set(personKey(t.person), t.det);

  const persons = [...candidates.entries()].map(([name, det]) => {
    const cfg = cfgByKey.get(name);
    const inTeam = teamByKey.get(name);
    const values = timeline.map((m, i) => {
      if (i < projStart) {
        return postedPersonCost(det, selectedSet, m);
      }
      if (!inTeam) return 0;
      const { person, det: d } = inTeam;
      if (person.endMonth && m > person.endMonth) return 0;
      if (person.startMonth && m < person.startMonth) return 0;
      const mm = +m.slice(5, 7);
      const { frac, mult } = shareMults(d);
      const loaded = salaryAt(person, d, m) * (1 + (person.fringeRate || 0)) * mult;
      const fees = feesAt(person, m) * frac;
      return (!d.facultySalary || (d.paidMonthNums || []).includes(mm) ? loaded : 0) + fees;
    });
    return {
      key: name, name: PayrollIdentity.label(det) || cfg?.name || name,
      values,
      total: values.reduce((a, b) => a + b, 0),
      // rank on history only: config edits (pay changes, expected ends)
      // must never reshuffle everyone's colors mid-experiment
      hist: values.slice(0, projStart).reduce((a, b) => a + Math.abs(b), 0),
    };
  }).filter((p) => p.values.some((v) => Math.abs(v) >= .005));
  persons.sort((a, b) => (b.hist - a.hist) || a.key.localeCompare(b.key));

  const PERSON_COLORS = ['var(--series-2)', 'var(--series-3)', 'var(--series-5)',
    'var(--series-6)', 'var(--series-7)', 'var(--series-8)'];
  const barSeries = persons.slice(0, PERSON_COLORS.length)
    .map((p, i) => ({ name: p.name, color: PERSON_COLORS[i], values: p.values }));
  const rest = persons.slice(PERSON_COLORS.length);
  if (rest.length) {
    barSeries.push({
      name: `${rest.length} others`, color: 'var(--series-4)',
      values: timeline.map((_, i) => rest.reduce((a, p) => a + p.values[i], 0)),
    });
  }
  // publish the color assignment so the People table can match it
  personColors = new Map();
  persons.slice(0, PERSON_COLORS.length).forEach((p, i) => personColors.set(p.key, PERSON_COLORS[i]));
  rest.forEach((p) => personColors.set(p.key, 'var(--series-4)'));
  barSeries.push({
    name: 'Other / unassigned grant costs', color: 'var(--muted)',
    values: timeline.map((m, i) => {
      if (i < projStart) {
        const total = active.reduce((a, p) => a + ((p.monthly || {})[m] || 0), 0);
        const ppl = persons.reduce((a, p) => a + p.values[i], 0);
        return total - ppl;
      }
      return active.reduce((sum, p) => sum + grantOtherCost(p, m), 0);
    }),
  });

  //card.append(el('div', { class: 'spark-title', style: 'margin-top:6px' },
  //  'Top: available funds (history, then projection; balances expire as awards end). '
  //  + 'Bottom: monthly costs by person — lighter bars are projected.'));
  card.append(summaryChart(timeline, projStart, [
    { name: 'projected', values: projSeries, dashed: true, endLabel: true },
    { name: 'actual', values: actualSeries },
  ], barSeries));
  const legend = el('div', { class: 'mini-legend', style: 'margin-top:4px' },
    el('span', { class: 'key' }, el('span', { class: 'swatch' }), ' remaining (actual)'),
    el('span', { class: 'key' }, el('span', { class: 'swatch dashed' }), ' combined remaining (projected)'));
  for (const s of barSeries) {
    legend.append(el('span', { class: 'key' },
      el('span', { class: 'dot', style: `background:${s.color}` }), s.name));
  }
  card.append(legend, historicalCostsNote());
  card.append(el('div', { class: 'burn-line' }, 'Awards end: ',
    active.slice().sort((a, b) => (effectiveEnd(a) < effectiveEnd(b) ? -1 : 1))
      .map((p) => `${p.shortName} ${fmtMonth(effectiveEnd(p))}`
        + (effectiveEnd(p) !== (p.end || '').slice(0, 7) ? ' (expected)' : ''))
      .join(' · ')));
  box.append(card);
}

function missingAwardsNote(filter) {
  // why an award someone can see elsewhere (the charge lookup, the export)
  // is absent from the summary — with the one-click fix where there is one
  const shown = new Set(filter.all.map((p) => p.id));
  const missing = DATA.projects.filter((p) => !shown.has(p.id));
  if (!missing.length) return null;
  const curMonth = DATA.today.slice(0, 7);
  const items = missing.map((p) => {
    const row = el('div', { class: 'missing-row' },
      el('b', {}, p.id),
      p.shortName && p.shortName !== p.id ? ` ${p.shortName}` : '', ' — ');
    if (!p.inDashboard) {
      row.append('only in the transaction detail export; without budget rows '
        + 'there are no balances to project. Re-export the PI Dashboard with '
        + 'this project included.');
    } else {
      const why = p.status === 'Unknown'
        ? `RPT3 does not report project status${p.end ? `; reported end ${p.end}` : ''}`
        : p.status.toLowerCase() !== 'active'
        ? `the export marks it “${p.status}”${p.end ? ` (ended ${p.end})` : ''}`
        : (p.end && p.end.slice(0, 7) < curMonth)
          ? `its end date (${p.end}) has passed`
          : 'the export gives it no end date';
      row.append(why + '. ', el('button', {
        class: 'btn btn-x',
        title: 'Include this award everywhere as if it were active — for late '
          + 'year-by-year renewals. The projection extends a year past the '
          + 'recorded end; adjust that with “new end” on its card.',
        onclick: () => setForceActive(p, true),
      }, 'Treat as active'));
    }
    return row;
  });
  return el('details', { class: 'missing-awards' },
    el('summary', {}, `${missing.length} award${missing.length === 1 ? '' : 's'}`
      + ' not in this summary — why?'),
    items);
}

/* ----- portfolio ----- */

function timeFrac(p) {
  if (!p.start || !p.end) return null;
  const s = Date.parse(p.start), e = Date.parse(p.end), t = Date.parse(DATA.today);
  if (e <= s) return null;
  return Math.min(1, Math.max(0, (t - s) / (e - s)));
}

function meter(label, frac, valText, cls) {
  const width = frac === null ? 0 : Math.min(1, Math.max(0, frac)) * 100;
  return el('div', { class: 'meter' },
    el('span', { class: 'lbl' }, label),
    el('div', { class: 'track' },
      el('div', { class: `fill ${cls || ''}${frac > 1 ? ' over' : ''}`, style: `width:${width}%` })),
    el('span', { class: 'val' }, valText));
}

function renderPortfolio() {
  const grid = $('#portfolio');
  grid.replaceChildren();
  const showClosed = $('#show-closed').checked;
  const projects = GrantEvidence.visibleProjects(DATA.projects, showClosed, isActive);
  const selected = grantFilter().selectedSet;

  // shared axes for all sparklines: same month range and same $ scale,
  // so the little plots are comparable across awards
  const monthSet = new Set();
  for (const p of projects) Object.keys(p.monthly || {}).forEach((m) => monthSet.add(m));
  let sparkDomain = [...monthSet].sort();
  if (sparkDomain.length) {
    sparkDomain = monthRange(sparkDomain[0], sparkDomain[sparkDomain.length - 1]).slice(-24);
  }
  let sparkMax = 1;
  for (const p of projects) {
    for (const m of sparkDomain) {
      const parts = (p.monthlyParts || {})[m];
      if (!parts) continue;
      const vals = [parts.fac || 0, parts.personnel || 0, (parts.other || 0) + (parts.fees || 0)];
      const pos = vals.filter((v) => v > 0).reduce((a, b) => a + b, 0);
      const neg = -vals.filter((v) => v < 0).reduce((a, b) => a + b, 0);
      sparkMax = Math.max(sparkMax, pos, neg);
    }
  }

  for (const p of projects) {
    const tf = timeFrac(p);
    const sf = p.totals.budget > 0 ? p.totals.spent / p.totals.budget : null;
    const active = isActive(p);
    const forced = !!(CFG.overrides[p.id] || {}).forceActive;

    const card = el('div', { class: 'card' });
    card.dataset.project = p.id;
    card.append(el('div', { class: 'scenario-membership' },
      selected.has(p.id) ? 'Included in selected scenario' : 'Outside selected scenario'));
    card.append(el('div', { class: 'card-head' },
      el('h3', {}, p.shortName),
      forced
        ? el('span', {
            class: 'status-chip kept',
            title: `The export says “${p.status}”`
              + (p.end && p.end < DATA.today ? `, ended ${p.end}` : '')
              + ' — kept active by you (untick "Treat as active" below to undo)',
          }, 'Kept active')
        : el('span', { class: 'status-chip' + (active ? '' : ' closed') }, p.status)));
    // full-width so it can run under the status chip without wrapping
    card.append(el('div', { class: 'proj-id' },
      `${p.id} · ${p.start ?? '?'} → ${p.end ?? '?'}`,
      p.faRate != null ? ` · F&A ${fmtPct(p.faRate)}${p.faSource === 'inferred' ? ' (est.)' : ''}` : ''));
    if (p.status === 'Unknown') {
      card.append(el('p', { class: 'hint' },
        'Project status not supplied by RPT3. '
        + (p.end && p.end < DATA.today ? 'The reported end date has passed. ' : '')
        + 'The balance is budget less spending; availability is unverified.'));
    }

    if (tf !== null) {
      const daysLeft = Math.max(0, Math.round((Date.parse(p.end) - Date.parse(DATA.today)) / 86400000));
      card.append(meter('Time elapsed', tf, active ? `${fmtPct(tf)} · ${Math.round(daysLeft / 30.44)} mo left` : fmtPct(tf), 'time'));
    }
    if (sf !== null) {
      card.append(meter('Budget spent', sf,
        [`${fmtPct(sf)} · `, money(p.totals.remaining), ' left']));
    }

    // category table
    const tbl = el('table', { class: 'cats' },
      el('tr', {}, el('th', {}, 'Category'), el('th', {}, 'Budget'),
        el('th', {}, 'Spent'), el('th', {}, 'Left'), el('th', {})));
    const CAT_SHORT = {
      'Salaries & Wages': 'Salaries', 'Fringe Benefits': 'Fringe',
      'Materials & Supplies': 'Materials', 'Other Direct Costs': 'Other Direct',
      'Indirect Costs': 'Indirect (F&A)',
    };
    for (const c of p.categories) {
      const frac = c.budget > 0 ? c.spent / c.budget : (c.spent > 0 ? 1.01 : 0);
      tbl.append(el('tr', {},
        el('td', { title: c.category }, CAT_SHORT[c.category] || c.category),
        el('td', {}, money(c.budget)),
        el('td', {}, money(c.spent)),
        el('td', { class: c.remaining < -0.5 ? 'neg' : '' }, money(c.remaining)),
        el('td', { class: 'catbar' },
          el('div', { class: 'track' },
            el('div', {
              class: 'fill' + (frac > 1 ? ' over' : ''),
              style: `width:${Math.min(100, frac * 100)}%`,
            })))));
    }
    tbl.append(el('tr', { class: 'total-row' },
      el('td', {}, 'Total award'),
      el('td', {}, money(p.totals.budget)),
      el('td', {}, money(p.totals.spent)),
      el('td', { class: p.totals.remaining < -0.5 ? 'neg' : '' }, money(p.totals.remaining)),
      el('td', {})));
    card.append(tbl);


    // combined figure: balance line (top) over monthly spend by person
    // (bottom) — same construction as the portfolio summary, shared bar
    // scale across all cards
    const hasMonthly = Object.keys(p.monthly || {}).length > 0;
    const burn = p.burn.avg12 ?? p.burn.recent ?? p.burn.linear;
    const curMonth = DATA.today.slice(0, 7);
    const endMonth = p.end ? p.end.slice(0, 7) : null;
    // an expected extension (NCE / new money) stretches the projection to
    // the new end and adds the funds, mirroring the summary's treatment
    const ov = CFG.overrides[p.id] || (CFG.overrides[p.id] = {});
    const extra = active ? (ov.expectedExtra || 0) : 0;
    const effEnd = active ? effectiveEnd(p) : endMonth;
    const canProject = active && effEnd && effEnd >= curMonth && cardModel?.selectedSet.has(p.id);
    if ((hasMonthly && sparkDomain.length) || canProject) {
      // when projecting, the current (partial) month is modeled rather than
      // shown as actuals; history ends at the last complete month
      const histEnd = canProject ? monthAdd(curMonth, -1) : curMonth;
      const histMonths = sparkDomain.length ? monthRange(sparkDomain[0], histEnd) : [];
      const projMonths = canProject ? monthRange(curMonth, effEnd) : [];
      const timeline = histMonths.concat(projMonths);
      const projStart = histMonths.length;

      // actual balance walked backwards from today
      const balNow = p.totals.remaining - p.totals.committed;
      const balBy = { [curMonth]: balNow };
      let bal = balNow, cursor = curMonth;
      for (const m of histMonths.filter((mm) => mm < curMonth).reverse()) {
        bal += (p.monthly || {})[cursor] || 0;
        balBy[m] = bal; cursor = m;
      }
      const actual = timeline.map((m, i) => (i < projStart ? balBy[m] : null));

      // bars: per-person history on this award, plus each person's projected
      // cost attributable to it — the exact model the summary uses
      const otherT = canProject ? cardModel.projectOtherTrend(p) : 0;
      const cfgByKey = new Map(CFG.people.map((cp) => [personKey(cp), cp]));
      const detByKey = new Map(DATA.people.map((d) => [personKey(d), d]));
      const teamByKey = new Map((cardModel ? cardModel.team : []).map((t) => [personKey(t.person), t]));
      const names = new Set();
      for (const d of DATA.people) {
        if ((d.postedCostsByProject || {})[p.id]) names.add(personKey(d));
      }
      if (canProject) {
        for (const t of cardModel.team) {
          const shares = (t.det.support && t.det.support.shares) || [];
          if (shares.some((s) => s.project === p.id && (s.pct || 0) > 0)) names.add(personKey(t.person));
        }
      }
      const barSeries = [];
      for (const name of names) {
        const d = detByKey.get(name);
        const t = teamByKey.get(name);
        const values = timeline.map((m, i) => {
          if (i < projStart) return postedPersonCost(d, new Set([p.id]), m);
          return (canProject && t) ? cardModel.personCostOn(p.id, t, m) : 0;
        });
        if (values.some((v) => Math.abs(v) >= .005)) {
          barSeries.push({ name: (d && PayrollIdentity.label(d)) || cfgByKey.get(name)?.name || name, color: personColors.get(name) || 'var(--ink-2)', values });
        }
      }
      barSeries.push({
        name: 'Other / unassigned grant costs', color: 'var(--muted)',
        values: timeline.map((m, i) => {
          if (i >= projStart) return otherT;
          const tot = (p.monthly || {})[m] || 0;
          return tot - barSeries.reduce((a, s) => a + s.values[i], 0);
        }),
      });

      // projection line integrates exactly what the bars show, anchored at
      // the last complete month's balance (today's balance plus the current
      // month's partial spend added back — the full month is then modeled);
      // expected additional funding arrives as a step, like the summary
      const balAnchor = balNow + ((p.monthly || {})[curMonth] || 0);
      const trend = timeline.map((m, i) => {
        if (!canProject) return null;
        if (i === projStart - 1) return balAnchor;  // join at last complete month
        if (i < projStart) return null;
        return cardModel.forecast.byProject[p.id].balances[cardModel.forecast.months.indexOf(m)];
      });

      const hasExpected = canProject && (extra > 0 || effEnd !== endMonth);
      const block = el('div', { class: 'spark-block' },
        el('div', { class: 'spark-title' },
          'Balance & monthly spend'
          + (canProject ? ` — projected to ${hasExpected ? 'expected end (incl. new funding)' : 'award end'}` : '')));
      block.append(historicalCostsNote());
      block.append(summaryChart(timeline, projStart, [
        { name: 'projected', values: trend, dashed: true, endLabel: canProject },
        { name: 'balance', values: actual },
      ], barSeries, { W: 340, padL: 46, lineH: 84, barH: 44, gap: 20, barMax: sparkMax, maxTicks: 4 }));
      if (canProject) {
        const f = cardModel.forecast.byProject[p.id];
        block.append(el('p', { class: f.firstGap ? 'identity-warning' : 'hint' },
          f.firstGap ? 'First funding gap: ' + fmtMonth(f.firstGap) + ' · ' + f.firstGapReason
            : 'No funding gap in the modeled horizon.'),
          el('p', { class: 'hint' }, 'Projected balance at planned end: ', money(f.atEnd)));
      }
      card.append(block);
    }

    // burn / runway line
    if (!p.hasDetail) {
      card.append(el('div', { class: 'burn-line' },
        'Payroll data not loaded. ',
        p.burn.linear != null ? ['Rough lifetime spending average: ', money(p.burn.linear, '/mo'),
          ' across all costs; not a forecast.'] : 'Load transaction details to estimate spending rates.'));
    } else if (active && burn && burn > 0) {
      const src = p.burn.avg12 != null ? '12-mo avg'
        : p.burn.recent != null ? `avg of ${p.burn.recentMonths.map(fmtMonth).join(', ')}`
        : 'linear average over the award';
      const runway = p.totals.remaining / burn;
      // months left to the effective end — the recorded end, an expected
      // extension, or "kept active" — matching what the projection uses
      const monthsLeft = effEnd ? monthDiff(curMonth, effEnd) : null;
      let runTxt = `runway ≈ ${runway.toFixed(0)} mo`;
      if (monthsLeft !== null) runTxt += ` (award has ${monthsLeft} mo left)`;
      const extra = (p.burn.avg12 != null && p.burn.recent != null)
        ? ` · last 3 mo ${fmt$(p.burn.recent)}/mo` : '';
      card.append(el('div', { class: 'burn-line' },
        'Burn ≈ ', el('b', {}, money(burn, '/mo')), ` (${src})${extra} · ${runTxt}`));
    } else if (active && !hasMonthly) {
      card.append(el('div', { class: 'burn-line' },
        'No transaction detail loaded for this award — add an expenditure detail export (RPT…) for real burn rates.'));
    }

    
    // who's on this grant (salary lines from the detail export)
    if ((p.personnel || []).length) {
      const curMonth = DATA.today.slice(0, 7);
      const section = el('div', { class: 'spark-block' },
        el('div', { class: 'spark-title' }, 'People with recorded salary charges'));
      const tbl = el('table', { class: 'cats' });
      for (const person of p.personnel) {
        const stale = monthDiff(person.lastPaid, curMonth) > 2;
        tbl.append(el('tr', { class: stale ? 'stale' : '' },
          el('td', {},
            el('span', {
              class: 'dot',
              style: `background:${personColors.get(personKey(person)) || 'var(--muted)'};margin-right:6px`,
              title: personColors.has(personKey(person)) ? 'color matches the summary chart' : '',
            }),
            PayrollIdentity.label(person),
            person.faculty ? el('span', { class: 'badge', style: 'margin-left:6px' }, 'PI summer') : null),
          el('td', {}, stale ? '—' : money(person.monthly, '/mo')),
          el('td', { class: 'muted-cell' }, 'last paid ' + fmtMonth(person.lastPaid))));
      }
      section.append(tbl);
      card.append(section);
    } else if (p.hasDetail) {
      card.append(el('div', { class: 'spark-block' },
        el('div', { class: 'spark-title' }, 'People with recorded salary charges'),
        el('div', { class: 'burn-line' }, 'No named salary records found in the loaded report window.')));
    }

    // late year-by-year renewals: the export can say "closed" (or carry a
    // past end date) while the next increment is simply late — one tick
    // keeps the award in the summary, projections, and defaults
    const looksClosed = p.status.toLowerCase() !== 'active'
      || (p.end && p.end.slice(0, 7) < curMonth);
    if (looksClosed) {
      card.append(el('label', { class: 'check keep-active' },
        el('input', {
          type: 'checkbox', checked: forced || null,
          onchange: (e) => setForceActive(p, e.target.checked),
        }),
        p.status === 'Unknown'
          ? ' I have verified this project is active — include it in projections'
          : ' Treat as active — the export '
            + (p.status.toLowerCase() !== 'active'
              ? `marks this “${p.status}”` : `says it ended ${p.end}`)
            + ', but a late renewal looks exactly like this.'));
    }

    // manually entered future funding (persists in config.json; feeds the
    // portfolio summary's funded-through projection)
    if (active) {
      const endInput = monthInput(ov.expectedEnd,
        (v) => { ov.expectedEnd = v; save(); renderSummary(); });
      // redraw the card chart once the user leaves the field (re-rendering
      // per keystroke would steal focus from these very inputs)
      endInput.addEventListener('blur', () => renderPortfolio());
      card.append(el('div', { class: 'baseline-ctl' },
        'Expected additional funding: $',
        amountInput({
          step: 1000, placeholder: '0', value: ov.expectedExtra,
          onSet: (v) => {
            ov.expectedExtra = v === null || v <= 0 ? null : v;
            save(); renderSummary();
          },
          onBlur: () => renderPortfolio(),
        }),
        el('span', { class: 'sep' }, 'new end'),
        endInput));
    }

    grid.append(card);
  }
}

/* ----- people ----- */

function monthInput(value, onSet, placeholder) {
  // text input that accepts YYYY-MM (placeholder shows the format, which
  // native month inputs can't do in Safari); snaps to the saved value on blur
  let saved = value || '';
  const input = el('input', {
    type: 'text', class: 'month-in', placeholder: placeholder || 'YYYY-MM',
    maxlength: 7, value: saved,
    oninput: (e) => {
      const v = e.target.value.trim();
      if (v === '') { saved = ''; onSet(null); return; }
      const m = v.match(/^(\d{4})-(\d{1,2})$/);
      if (m && +m[2] >= 1 && +m[2] <= 12) {
        saved = `${m[1]}-${String(+m[2]).padStart(2, '0')}`;
        onSet(saved);
      }
    },
    onchange: (e) => { e.target.value = saved; },
  });
  return input;
}

function supportLabel(support) {
  if (support?.review) return support.month + ': planning split needs review';
  // "Jun 2026: DOE DE-SC0023122 50% · Princeton SUB0000919 50%"
  if (!support || !support.shares || !support.shares.length) return '—';
  const parts = support.shares.map((s) => {
    const proj = DATA.projects.find((p) => p.id === s.project);
    const name = proj ? proj.shortName : s.project;
    return support.shares.length > 1 ? `${name} ${Math.round(s.pct * 100)}%` : name;
  });
  return `${fmtMonth(support.month)}: ${parts.join(' · ')}`;
}

// Where a person's cost goes, as [{project, pct}] with pct in 0..1: the
// split entered in the People table (person.plannedSupport, percentages)
// when there is one, else payroll's most recent month from the export.
function hasSplitOverride(person) {
  return (person.plannedSupport || []).some((sh) => sh.project);
}
function supportShares(person, det) {
  if (hasSplitOverride(person)) {
    return person.plannedSupport
      .filter((sh) => sh.project)
      .map((sh) => ({ project: sh.project, pct: Math.max(0, sh.pct || 0) / 100 }));
  }
  return ((det && det.support && det.support.shares) || [])
    .map((sh) => ({ project: sh.project, pct: Math.max(0, sh.pct || 0) }));
}

function supportCell(person, det) {
  // The grants that pay this person, and what share of their salary each
  // carries — one row per grant, with "+ split" to add another. Payroll
  // people start from what the export shows and can be edited into a
  // what-if (move them, 50/50 them); ↺ goes back to payroll. Timing comes
  // from the other columns: start someone later with salary 0 + a Pay
  // change; stop them with Expected end.
  const cell = el('td', { class: 'support-edit' });
  const rerender = () => { save(); renderSummary(); renderPortfolio(); renderPeople(); };
  const overridden = hasSplitOverride(person);

  if (det && !overridden) {
    cell.append(el('div', { class: 'split-row' },
      el('span', { class: 'muted-cell support-cell', title: supportLabel(det.support) },
        supportLabel(det.support)),
      el('button', {
        class: 'btn btn-x', title: 'Change this split for the projection — move '
          + 'them to another grant, or share them between grants',
        onclick: () => {
          person.plannedSupport = ((det.support && det.support.shares) || [])
            .map((sh) => ({ project: sh.project, pct: Math.round((sh.pct || 0) * 1000) / 10 }));
          if (!person.plannedSupport.length) person.plannedSupport = [{ project: '', pct: 100 }];
          rerender();
        },
      }, 'change split')));
    return cell;
  }

  // options: every active award, plus any award the split already names
  // (so a share on a closed award still shows its name)
  const options = grantFilter().all.map((a) => ({ id: a.id, name: a.shortName }));
  const known = new Set(options.map((o) => o.id));
  const shares = person.plannedSupport && person.plannedSupport.length
    ? person.plannedSupport : (person.plannedSupport = [{ project: '', pct: 100 }]);
  for (const sh of shares) {
    if (sh.project && !known.has(sh.project)) {
      const proj = DATA.projects.find((pp) => pp.id === sh.project);
      options.push({ id: sh.project, name: proj ? proj.shortName : sh.project });
      known.add(sh.project);
    }
  }

  const total = el('span', { class: 'split-total' });
  const updateTotal = () => {
    const sum = shares.reduce((a, sh) => a + (sh.project ? Math.max(0, sh.pct || 0) : 0), 0);
    const rounded = Math.round(sum * 10) / 10;
    total.textContent = shares.length > 1 || Math.abs(sum - 100) > 0.05 ? `= ${rounded}%` : '';
    total.classList.toggle('warn', sum > 100.05);
    total.title = sum > 100.05
      ? 'More than 100% of their salary — this counts them more than once'
      : sum < 99.95
        ? `${rounded}% of their salary is charged to your awards; the rest is paid from elsewhere`
        : 'Whole salary charged to your awards';
  };

  const rows = shares.map((sh, idx) => el('div', { class: 'split-row' },
    el('select', {
      title: 'Grant that pays this share',
      onchange: (e) => { sh.project = e.target.value; rerender(); },
    },
      el('option', { value: '' }, '— pick a grant —'),
      options.map((o) => el('option', {
        value: o.id, selected: o.id === sh.project || null,
      }, o.name))),
    amountInput({
      value: sh.pct, step: 5, decimals: 1, class: 'pct-in',
      title: 'share of their salary this grant carries',
      onSet: (v) => {
        sh.pct = v || 0;
        save(); renderSummary(); renderPortfolio(); updateTotal();
      },
    }),
    '%',
    shares.length > 1 ? el('button', {
      class: 'btn btn-x', title: 'Remove this share',
      onclick: () => { shares.splice(idx, 1); rerender(); },
    }, '✕') : null));
  updateTotal();

  cell.append(...rows, el('div', { class: 'split-row split-actions' },
    el('button', {
      class: 'btn btn-x', title: 'Add another grant to this person\'s support',
      onclick: () => { shares.push({ project: '', pct: 0 }); rerender(); },
    }, '+ split'),
    total,
    det ? el('button', {
      class: 'btn btn-x', title: 'Back to the split payroll shows: ' + supportLabel(det.support),
      onclick: () => { delete person.plannedSupport; rerender(); },
    }, '↺ payroll') : null));
  return cell;
}

// Employee estimates are independent of posted indirect charges and ledger totals.
const costAmount = value => value == null ? '—' : fmtCents.format(value);
function costTotals(rows) {
  const totals = {};
  for (const k of ['salary', 'fringe', 'overhead', 'payrollCost', 'tuition', 'fees']) {
    const values = rows.filter(r => r[k] != null);
    const incomplete = values.length < rows.length && ['overhead', 'payrollCost'].includes(k);
    totals[k] = incomplete || !values.length ? null : chargeNet(values.map(r => ({amount:r[k]})));
  }
  return totals;
}

function employeeCostTable(rows, ledger = false, incurred = false) {
  const labels = ['Salary', 'Fringe', 'F&A rate', 'Est. overhead', 'Est. payroll cost', 'Tuition', 'Student fees'];
  const rate = new Intl.NumberFormat('en-US', {style:'percent', maximumFractionDigits:4});
  const headings = ledger ? ['Employee'] : [incurred ? 'Incurred' : 'Posted', 'Grant'];
  const grid = el('table', {}, el('thead', {}, el('tr', {},
    headings.concat(labels).map((label, i) => el('th', {scope:'col', class:i >= headings.length ? 'num' : ''}, label)))));
  const cells = r => [costAmount(r.salary), costAmount(r.fringe), r.rate == null ? '—' : rate.format(r.rate),
    costAmount(r.overhead), costAmount(r.payrollCost), costAmount(r.tuition), costAmount(r.fees)]
    .map((text, i) => el('td', {'data-label':labels[i], class:'num' +
      (i === 4 ? ' cost-loaded' : i === 5 ? ' cost-separate' : '')}, text));
  const body = el('tbody', {});
  for (const r of rows) {
    const grant = DATA.projects.find(p => p.id === r.project);
    const id = ledger ? el('td', {}, r.name, el('small', {}, 'ID ' + r.employeeId)) :
      [el('td', {}, fmtMonth(r.month)), el('td', {}, grant?.shortName || r.project,
        grant?.shortName && grant.shortName !== r.project ? el('small', {}, r.project) : null)];
    body.append(el('tr', {}, id, cells(r)));
    if (r.timing?.length) {
      const notes = r.timing.map(t => chargeNames[t.category] + ' ' + costAmount(t.amount) +
        (t.month ? (incurred ? ' posted in ' : ' incurred in ') + fmtMonth(t.month) :
          (incurred ? ' with unknown posting date' : ' with unknown expenditure date')));
      body.append(el('tr', {class:'cost-note'}, el('td', {colspan:headings.length + labels.length},
        'Included above · ' + notes.join(' · '))));
    }
  }
  grid.append(body);
  if (!ledger) grid.append(el('tfoot', {}, el('tr', {},
    el('th', {scope:'row', colspan:2}, 'Selected charges'), cells(costTotals(rows)))));
  return el('div', {class:'employee-cost-table'}, el('div', {class:'mr-scroll'}, grid),
    el('p', {class:'hint'}, 'Estimated payroll cost includes salary, fringe and overhead at the current sponsor rate on salary plus fringe. '
      + 'Tuition and student fees are separate. Posted indirect costs stay at grant level. '
      + 'A dash means no matching charge or no applicable rate.'));
}

// Keep the three payroll components together. Education charges have their
// own adjacent bars so the height of the payroll stack always excludes them.
function employeeChart(rows) {
  const months = monthRange(rows.at(-1).month, rows[0].month);
  const grouped = new Map();
  for (const r of rows) {
    if (!grouped.has(r.month)) grouped.set(r.month, []);
    grouped.get(r.month).push(r);
  }
  const points = months.map(m => costTotals(grouped.get(m) || []));
  const series = [
    ['salary', 'Salary', 1], ['fringe', 'Fringe', 2], ['overhead', 'Est. overhead', 5],
    ['tuition', 'Tuition', 7], ['fees', 'Student fees', 3],
  ].filter(([k]) => !['tuition','fees'].includes(k) || points.some(p => p[k] != null));
  const panel = el('div', {class:'cost-chart'}, el('div', {class:'cost-chart-head'},
    el('h3', {}, 'Monthly costs'), el('div', {class:'legend'}, series.map(([,name,n]) =>
      el('span', {class:'key'}, el('span', {class:'dot', style:'background:var(--series-' + n + ')'}), name)))));
  const svg = (tag, attrs, text) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, val] of Object.entries(attrs)) node.setAttribute(key, val);
    if (text != null) node.textContent = text;
    return node;
  };
  const width = 760, left = 58, slot = (width - left - 10) / months.length;
  const chart = svg('svg', {viewBox:'0 0 760 182', role:'img',
    'aria-label':'Monthly payroll by component, with separate education charges. Exact amounts are in the table below.'});
  const extent = (p, sign) => series.slice(0,3).reduce((sum,[k]) => sum + Math.max(0, sign * p[k]), 0);
  const limit = sign => Math.max(0, ...points.map(p => Math.max(extent(p,sign), sign * p.fees, sign * p.tuition)));
  const top = Math.max(1, limit(1)), bottom = -limit(-1);
  const y = v => 154 - (v - bottom) / (top - bottom) * 141;
  const step = niceStep((top - bottom) / 4);
  const tickLabel = new Intl.NumberFormat('en-US', {style:'currency', currency:'USD', notation:'compact', maximumFractionDigits:1});
  for (let v = Math.ceil(bottom / step) * step; v <= top; v += step) {
    chart.append(svg('line', {x1:left, x2:width-10, y1:y(v), y2:y(v), class:v ? 'gridline' : 'zeroline'}),
      svg('text', {x:left-7, y:y(v)+4, 'text-anchor':'end'}, tickLabel.format(v || 0)));
  }
  const tick = Math.ceil(months.length / 6);
  const w = Math.min(42, slot * .78 / (1 + .55 * (series.length - 3)));
  points.forEach((p, i) => {
    const center = left + (i + .5) * slot;
    const x = center - w * (1 + .55 * (series.length - 3)) / 2;
    let pos = 0, neg = 0;
    series.forEach(([k, name, n], j) => {
      const v = p[k];
      if (!v) return;
      const base = j >= 3 ? 0 : v > 0 ? pos : neg;
      const rect = svg('rect', {x:j < 3 ? x : x + w * (1.1 + .55 * (j-3)),
        width:j < 3 ? w : w * .45, y:y(Math.max(base, base+v)), height:Math.max(.4, Math.abs(y(base)-y(base+v))),
        fill:'var(--series-' + n + ')', 'data-series':name, 'data-value':v, 'data-month':months[i]});
      rect.addEventListener('mousemove', e => showTip(fmtMonth(months[i]) + ' · ' + name + ' ' + costAmount(v)
        + ' · Est. payroll ' + costAmount(p.payrollCost), e.clientX, e.clientY));
      rect.addEventListener('mouseleave', hideTip);
      chart.append(rect);
      if (j < 3) { if (v > 0) pos += v; else neg += v; }
    });
    const last = i === months.length - 1;
    if (last || (i % tick === 0 && months.length - 1 - i >= tick))
      chart.append(svg('text', {x:last ? Math.min(center + 30, width-10) : center,
        y:174, 'text-anchor':last ? 'end' : 'middle'}, fmtMonth(months[i])));
  });
  panel.append(chart);
  if (rows.some(r => r.overhead == null)) panel.append(el('p', {class:'hint'},
    'Some sponsor rates are missing. Those months show direct charges only.'));
  return panel;
}

function employeeOutlook(key, project) {
  const current = DATA.today.slice(0,7);
  const months = monthRange(current, monthAdd(current, 11));
  const panel = el('div', {class:'cost-outlook'});
  const unavailable = reason => el('div', {class:'cost-outlook'}, el('strong', {}, 'Projected annual payroll unavailable'),
    el('div', {}, reason), el('button', {class:'btn', onclick:() => DashboardTabs.open('forecast', true)}, 'Review forecast'));
  const member = forecastMembership(grantFilter().selectedSet).find(entry => personKey(entry.person) === key);
  if (!member?.eligible) return unavailable(member?.reason || 'No matching payroll plan.');
  if (!cardModel) return unavailable('Forecast is on hold. Check the selected grants and transaction coverage.');
  const entry = cardModel.team.find(t => personKey(t.person) === key);
  if (!entry) return unavailable('This employee is outside the selected scenario.');
  const allShares = entry.det.support.shares.filter(s => s.pct > 0);
  const shares = allShares.filter(s => !project || s.project === project);
  if (!shares.length) return unavailable('No planned support on this grant.');
  const included = shares.filter(s => cardModel.selectedSet.has(s.project));
  if (!included.length) return unavailable('This grant is outside the selected scenario.');
  const sum = allShares.reduce((v,s) => v + s.pct, 0);
  if (sum > 1.00001 || new Set(allShares.map(s => s.project)).size !== allShares.length)
    return unavailable('Review duplicate grants or support shares over 100% in Planning assumptions.');
  let payroll = 0, fees = 0;
  const support = el('div', {class:'cost-coverage'});
  for (const s of included) {
    const g = DATA.projects.find(p => p.id === s.project);
    const plan = cardModel.forecast.byProject[s.project];
    for (const m of months) {
      const part = cardModel.personCostParts(s.project, entry, m);
      payroll += part.payroll;
      fees += part.fees;
    }
    // Use the shared grant trajectory, including everyone and other costs.
    // A gap month isn't fully funded, even if the balance covers part of it.
    const start = entry.person.startMonth > current ? entry.person.startMonth : current;
    const through = [plan.end, entry.person.endMonth, plan.firstGap && monthAdd(plan.firstGap,-1)]
      .filter(Boolean).sort()[0];
    const reason = plan.firstGap && through < plan.end && (!entry.person.endMonth || plan.firstGap <= entry.person.endMonth)
      ? 'grant gap in ' + fmtMonth(plan.firstGap) : through === plan.end ? 'planned grant end' : 'planned appointment end';
    support.append(el('div', {}, el('b', {}, g.shortName + ' · ' + fmtPct(s.pct)), ' · ',
      through < start ? 'No full month covered' : 'Est. coverage through ' + fmtMonth(through), ' (' + reason + ')'));
    if (CFG.overrides[g.id]?.faRate == null && g.faRate == null)
      support.append(el('div', {class:'hint'}, 'Forecast assumes 0% overhead because the grant rate is missing.'));
  }
  panel.append(el('div', {}, 'Projected annual payroll', el('strong', {}, costAmount(payroll)),
    fmtMonth(current) + ' – ' + fmtMonth(months.at(-1))), support);
  const fraction = included.reduce((v,s) => v + s.pct, 0);
  if (fraction < .99999) support.append(el('div', {}, 'Includes ' + fmtPct(fraction) + ' of planned support.'));
  const fringe = new Intl.NumberFormat('en-US', {style:'percent', maximumFractionDigits:2});
  support.append(el('div', {class:'hint'}, 'Plan · ' + costAmount(entry.person.monthlySalary) + '/mo base salary · '
    + fringe.format(entry.person.fringeRate || 0) + ' fringe · ' + costAmount(fees) + ' separate fee allowance.'),
    el('div', {class:'hint'}, 'Annual payroll includes unfunded months. Coverage reflects all planned grant costs.'));
  const health = GrantHealth.freshness(DATA);
  if ([health.summary, ...health.details.filter(d => cardModel.selectedSet.has(d.project))].some(d => d.status !== 'Recent'))
    support.append(el('div', {class:'identity-warning'}, 'Review forecast input dates in Data & imports.'));
  return panel;
}

let costPerson = '', costProject = '', costYear = '', costIncurred = false;
function renderEmployeeCosts(grants) {
  const box = $('#employee-costs');
  if (!box) return;
  const costs = g => costIncurred ? g.employeeCosts?.incurred : g.employeeCosts;
  const history = grants.flatMap(p => [...(p.employeeCosts?.rows || []), ...(p.employeeCosts?.incurred?.rows || [])]);
  box.replaceChildren(el('h2', {}, 'Cost by person'));
  if (!history.length) {
    box.append(el('p', {class:'hint'}, 'Import RPT007 charges with employee IDs and dates to see monthly costs.'));
    return;
  }
  const byPerson = new Map(history.map(r => [r.personKey, r.name + ' · ID ' + r.employeeId]));
  const people = [...byPerson].sort((a,b) => a[1].localeCompare(b[1]));
  if (!byPerson.has(costPerson)) costPerson = people[0][0];
  const personal = history.filter(r => r.personKey === costPerson);
  const person = CFG.people.find(p => personKey(p) === costPerson);
  const shares = person ? supportShares(person, detectedPerson(person)) : [];
  const projects = grants.filter(g => personal.some(r => r.project === g.id) || shares.some(s => s.project === g.id));
  if (!projects.some(p => p.id === costProject)) costProject = '';
  const scope = projects.filter(g => !costProject || g.id === costProject);
  // Keep the selected year even if all matching charges move across New Year.
  const years = [...new Set(personal.filter(r => !costProject || r.project === costProject)
    .map(r => r.month.slice(0,4)))].sort().reverse();
  if (!years.includes(costYear)) costYear = '';
  const rows = scope.flatMap(g => costs(g)?.rows || [])
    .filter(r => r.personKey === costPerson && r.month.startsWith(costYear))
    .sort((a,b) => b.month.localeCompare(a.month) || a.project.localeCompare(b.project));
  const picker = (label, options, value, change) => el('label', {}, label,
    el('select', {class:'btn', onchange:event => {
      change(event.target.value);
      renderEmployeeCosts(grants);
      box.querySelector('select[aria-label="' + label + '"]').focus({preventScroll:true});
    }, 'aria-label':label}, options.map(([id,text]) => el('option', {value:id, selected:id === value}, text))));
  const toggle = (text, incurred) => el('button', {class:'btn', 'aria-pressed':String(costIncurred === incurred),
    onclick:() => {
      costIncurred = incurred;
      renderEmployeeCosts(grants);
      box.querySelector('[aria-pressed="true"]').focus({preventScroll:true});
    }}, text);
  box.append(el('div', {class:'cost-pickers'},
    picker('Employee', people, costPerson, v => { costPerson = v; costProject = ''; }),
    picker('Grant', [['','All grants'], ...projects.map(p => [p.id, p.shortName + ' · ' + p.id])],
      costProject, v => { costProject = v; }),
    picker('Year', [['','All years'], ...years.map(y => [y,y])], costYear, v => { costYear = v; }),
    el('div', {class:'cost-basis', role:'group', 'aria-label':'Group costs by month'},
      toggle('Posted', false), toggle('Incurred', true))));
  const totals = costTotals(rows);
  const latest = rows.find(r => r.salary || r.fringe)?.month;
  const recent = costTotals(rows.filter(r => r.month === latest));
  const metric = (label, amount, context) => el('div', {}, label, el('strong', {}, costAmount(amount)), context);
  box.append(el('div', {class:'cost-metrics', 'aria-live':'polite'},
    metric('Latest est. payroll', recent.payrollCost, latest ? fmtMonth(latest) : 'No payroll'),
    metric('Total est. payroll', totals.payrollCost, costYear || 'All years'),
    metric('Tuition', totals.tuition, costYear || 'All years'),
    metric('Student fees', totals.fees, costYear || 'All years')));
  if (rows.length && scope.length > 1) {
    const sources = scope.map(g => {
      const part = rows.filter(r => r.project === g.id);
      return part.length ? g.shortName + ' ' + costAmount(costTotals(part).payrollCost) : null;
    }).filter(Boolean);
    box.append(el('p', {class:'hint'}, 'Estimated payroll by grant · ' + sources.join(' · ')));
  }
  box.append(employeeOutlook(costPerson, costProject),
    el('p', {class:'hint'}, costIncurred ? 'Incurred uses the expenditure date, even when a charge posted later.'
      : 'Posted uses the accounting date, matching Ledger Reconciliation.'));
  if (rows.length) box.append(employeeChart(rows), employeeCostTable(rows, false, costIncurred));
  else box.append(el('p', {}, 'No matching charges for these dates. Check the other date basis or history filter.'));
  const count = k => scope.reduce((n,p) => n + (costs(p)?.[k] || 0), 0);
  const unassigned = count('unassigned'), undated = count('undated');
  const missing = [unassigned && unassigned + ' without an employee ID',
    undated && undated + ' without a usable ' + (costIncurred ? 'expenditure' : 'accounting') + ' date'].filter(Boolean);
  if (missing.length) box.append(el('p', {class:'hint'}, 'Excluded across the selected grants (all people and years) · ' +
    missing.join(' · ')));
}

function renderPeople() {
  const box = $('#people');
  $('#people-editing-help').hidden = !CFG.people.length;
  const grants = DATA.projects.filter((p) => p.inDashboard);
  const evidence = GrantEvidence.assess(grants, DATA.today);
  const status = el('div', { class: 'evidence-note' },
    el('b', {}, evidence.missing.length ? evidence.payrollLabel
      : DATA.people.length ? `${DATA.people.length} people found in loaded reports` : 'No named payroll records found'),
    el('p', { class: 'hint' }, 'Past salary charges link people to projects in the loaded period. '
      + 'They do not establish current appointments or future commitments. Payroll is grouped by employee ID. Names without IDs remain separate and require review; see Payroll Reconciliation for unidentified charges.'),
    evidence.missing.length ? el('button', { class: 'btn', onclick: () => $('#getdata-btn').click() },
      'Load transaction details') : null);
  if (!CFG.people.length && !CFG.hiddenPeople.length) {
    box.replaceChildren(status, el('p', { class: 'hint' },
      'Import payroll details to populate this table, or add a person manually for a planning scenario.'));
    return;
  }
  const columns = ['Name', 'Salary ($/mo)', 'Fringe (%)', 'Fees ($/yr)', 'Expected end', 'Pay change', 'Support (grant · % of salary)'];
  const tbl = el('table', { class: 'people' }, el('tr', {}, columns.map((label,i) =>
    el('th', {scope:'col', class:i > 0 && i < 4 ? 'num' : ''}, label))));

  const filter = grantFilter();
  const onSelected = (person, det) =>
    supportShares(person, det).some((sh) => filter.selectedSet.has(sh.project));

  for (const person of CFG.people) {
    const det = detectedPerson(person);
    const grayedOut = filter.filterActive && !onSelected(person, det);
    const numIn = (key, scale, step) => amountInput({
      step: step || 1,
      value: scale ? person[key] * scale : person[key],
      onSet: (v) => {
        person[key] = v === null ? 0 : (scale ? v / scale : v);
        save(); renderSummary(); renderPortfolio();
      },
    });
    const row = el('tr', {
      class: grayedOut ? 'filtered-out' : '',
      title: grayedOut ? 'not supported by any selected award' : '',
    },
      el('td', { class: 'name-cell' },
        el('input', {
          type: 'text', value: person.name, title: person.name,
          oninput: (e) => { person.name = e.target.value; save(); },
        }),
        det ? el('div', { class: 'hint' }, det.employeeId
          ? 'Employee ID ' + det.employeeId + (det.name !== person.name ? ' · Report name: ' + det.name : '')
          : 'Employee ID missing — identity not verified') : null,
        person.identityReview ? el('div', { class: 'hint identity-warning' }, person.identityReview) : null,
        det?.support?.review ? el('div', { class: 'hint identity-warning' }, det.support.review) : null,
        el('span', {
          class: 'dot',
          style: `background:${personColors.get(personKey(person)) || 'var(--muted)'};margin-left:5px`,
          title: (personColors.has(personKey(person))
            ? 'color matches this person in the summary chart'
            : 'gray: not part of the summary projection (no recent payroll match)')
            + (det && det.facultySalary
              ? ' — faculty summer salary, only charged '
                + (det.paidMonthNums || []).map((n) => MONTH_NAMES[n - 1]).join('/')
              : ''),
        }),
        person.source !== 'payroll' ? el('span', { class: 'badge', style: 'margin-left:5px' }, 'manual') : null,
        el('button', {
          class: 'btn danger btn-x remove-person',
          title: 'Remove ' + (person.name || 'this person') + ' from the table and the projections'
            + (person.source === 'payroll' ? ' (payroll won\'t add them back; a Restore link appears below)' : ''),
          onclick: () => {
            CFG.people = CFG.people.filter((p) => p !== person);
            if (person.source === 'payroll' && !CFG.hiddenPeople.includes(personKey(person))) {
              CFG.hiddenPeople.push(personKey(person));
            }
            save(); renderSummary(); renderPortfolio(); renderPeople();
          },
        }, '✕')),
      el('td', { class: 'num' }, numIn('monthlySalary', 0, 50)),
      el('td', { class: 'num' }, numIn('fringeRate', 100, 0.1)),
      el('td', { class: 'num' }, numIn('annualFees', 0, 100)),
      el('td', {}, (() => {
        const inp = monthInput(person.endMonth,
          (v) => { person.endMonth = v; save(); renderSummary(); renderPortfolio(); });
        inp.title = 'expected graduation / rotation off your funding — the summary projection drops them after this month';
        return inp;
      })()),
      el('td', { class: 'paychange' },
        (() => {
          const inp = monthInput(person.payChangeMonth,
            (v) => { person.payChangeMonth = v; save(); renderSummary(); renderPortfolio(); });
          inp.title = 'month a scheduled pay change takes effect';
          return inp;
        })(),
        ' → $',
        amountInput({
          step: 50, placeholder: 'new /mo', class: 'newpay',
          value: person.payChangeSalary,
          title: 'new monthly salary from that month on',
          onSet: (v) => {
            person.payChangeSalary = v;
            save(); renderSummary(); renderPortfolio();
          },
        })),
      supportCell(person, det));
    Array.from(row.children).forEach((cell,i) => cell.setAttribute('data-label', columns[i]));
    tbl.append(row);
  }
  const esc = CFG.escalation;
  const escIn = (key, title) => amountInput({
    step: 0.5, class: 'esc-in', title, decimals: 1,
    value: esc[key] * 100,
    onSet: (v) => {
      esc[key] = (v || 0) / 100;
      save(); renderSummary(); renderPortfolio();
    },
  });
  const escRow = el('div', { class: 'esc-row' },
    'Escalation each August (projections only): UT salaries ',
    escIn('ut', 'annual raise for faculty, postdocs, and staff'), '% · GRA salaries ',
    escIn('gra', 'annual raise for graduate assistants (detected from payroll type)'), '% · fees/tuition ',
    escIn('fees', 'annual increase applied to fees and tuition'), '%');

  const hidden = DATA.people.filter((d) => CFG.hiddenPeople.includes(personKey(d))).map(PayrollIdentity.label)
    .concat(CFG.hiddenPeople.filter((value) => PayrollIdentity.candidates(value, DATA.people).length > 1)
      .map((value) => value + ' (ambiguous employee match)'));
  const hiddenRow = hidden.length ? el('div', { class: 'hint hidden-people' },
    'Removed, though payroll lists them: ' + hidden.join(', ') + ' ',
    el('button', {
      class: 'btn btn-x', title: 'Put them back in the table, seeded from payroll again',
      onclick: () => {
        CFG.hiddenPeople = [];
        initConfig();
        save(); renderSummary(); renderPortfolio(); renderPeople();
      },
    }, 'Restore')) : null;

  box.replaceChildren(...[status, el('div', { class: 'people-wrap' }, tbl), escRow, hiddenRow].filter(Boolean));
}

function renderPayrollReconciliation() {
  const box = $('#payroll-reconciliation');
  if (!box) return;
  const summaryLabel = DATA.rpt3?.selected ? 'RPT3 summary' : 'FDI summary';
  box.replaceChildren(el('p', { class: 'hint' },
    summaryLabel + ' is Oracle’s reported category total. RPT007 transaction total is the dashboard’s sum of individual transactions, '
    + 'with duplicates removed and credits included. Difference = transaction total minus summary.'),
    el('p', { class: 'hint' }, 'All grants · Matching totals do not establish complete employee attribution or identical report periods.'));
  const reports = DATA.payrollReconciliation || [];
  if (!reports.some((r) => r.hasDetail)) {
    box.append(el('p', {}, 'Load an expenditure detail CSV to reconcile payroll.'));
    return;
  }
  box.append(el('p', { class: 'hint' }, DATA.rpt3?.selected
    ? 'Summary: RPT3 · Report run: ' + (DATA.rpt3.runDate || 'unavailable')
    : 'Summary: FDI · Check the export dates before comparing periods.'));
  for (const report of reports) {
    const matched = ['salary', 'fringe'].every((k) => report.comparisons[k].status === 'match');
    const missing = ['salary', 'fringe'].some((k) => report.comparisons[k].status === 'unavailable');
    const unresolved = report.people.filter((p) => p.identityStatus !== 'employee_id');
    const card = el('article', { class: 'payroll-card', 'data-project': report.project },
      el('h3', {}, report.name + ' · ' + report.project),
      el('p', { class: matched ? 'have-note' : 'identity-warning' },
        missing ? 'Comparison unavailable — summary category or detail missing'
          : matched ? 'Salary and fringe totals match (to the cent)' : 'Totals differ — review report dates and coverage'),
      el('p', { class: 'hint' }, 'Detail window: ' + (report.window ? report.window.join(' → ') : 'unavailable')
        + ' · Latest charge: ' + (report.latestCharge || 'unavailable')
        + (report.gaps.length ? ' · Coverage gaps need review' : '')));
    const totals = el('table', { class: 'cats payroll-totals' },
      el('tr', {}, ...['Category', summaryLabel, 'RPT007 transaction total', 'Difference', 'Without employee ID'].map((v) => el('th', {}, v))));
    const cash = (v) => v === null || v === undefined ? '—' : fmtCents.format(v);
    for (const [key, label] of [['salary', 'Salary'], ['fringe', 'Fringe']]) {
      const c = report.comparisons[key];
      totals.append(el('tr', {}, el('td', {}, label),
        ...[c.summary, c.detail, c.difference, report.hasDetail ? c.unidentified : null]
          .map((v) => el('td', { class: 'num' }, cash(v)))));
    }
    card.append(el('div', { class: 'payroll-scroll' }, totals));
    if (unresolved.length) {
      const count = unresolved.reduce((n, p) => n + p.salaryRows + p.fringeRows, 0);
      card.append(el('p', { class: 'identity-warning' },
        count + ' payroll records lack an employee ID. These amounts remain in grant spending; '
        + 'they are not verified employee matches. Conversion charges require a historical payroll breakdown.'));
    }
    if (report.unclassifiedLaborRows) card.append(el('p', { class: 'identity-warning' },
      report.unclassifiedLaborRows + ' labor records could not be classified as salary or fringe and are excluded from this comparison.'));
    const detail = el('details', { class: 'payroll-people', open: unresolved.length ? true : null },
      el('summary', {}, 'People and unidentified charges (' + report.people.length + ')'));
    const people = el('table', { class: 'cats' }, el('tr', {},
      ...['Person', 'Identity', 'Salary', 'Fringe', 'Credits (included)', 'Dates / source'].map((v) => el('th', {}, v))));
    for (const p of report.people) {
      const state = p.employeeId ? 'Employee ID ' + p.employeeId
        : p.identityStatus === 'ambiguous_name' ? 'Shared name; ID missing'
          : p.identityStatus === 'name_only' ? 'Name only; ID missing' : 'No name or ID';
      people.append(el('tr', { class: p.employeeId ? '' : 'unattributed-row' },
        el('td', {}, p.name, p.aliases.length > 1
          ? el('div', { class: 'hint' }, 'Names in reports: ' + p.aliases.join(' / ')) : null),
        el('td', {}, state), ...[p.salary, p.fringe, p.credits].map((v) => el('td', { class: 'num' }, cash(v))),
        el('td', {}, (p.firstDate || 'undated') + ' → ' + (p.lastDate || 'undated'),
          el('div', { class: 'hint' }, p.sources.join(', ')))));
    }
    detail.append(el('div', { class: 'payroll-scroll' }, people));
    const months = el('details', {}, el('summary', {}, 'Monthly salary and fringe by person'));
    const monthly = el('table', { class: 'cats' }, el('tr', {},
      ...['Month', 'Person', 'Salary', 'Fringe'].map((v) => el('th', {}, v))));
    for (const p of report.people) for (const [month, amounts] of Object.entries(p.monthly)) {
      monthly.append(el('tr', {}, el('td', {}, month), el('td', {}, PayrollIdentity.label(p)),
        el('td', { class: 'num' }, cash(amounts.salary)), el('td', { class: 'num' }, cash(amounts.fringe))));
    }
    months.append(el('div', { class: 'payroll-scroll' }, monthly));
    detail.append(months); card.append(detail); box.append(card);
  }
}

/* ----- portfolio summary figure: balance line over stacked cost bars ----- */

function summaryChart(timeline, projStart, lineSeries, barSeries, opts) {
  const { W = 960, padL = 56, lineH = 150, barH = 88, gap = 24,
          barMax = 0, maxTicks = 7 } = opts || {};
  const padR = 14, padT = 8, xLabH = 18;
  const H = padT + lineH + gap + barH + xLabH;
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('width', '100%');
  svg.style.display = 'block';

  const slot = (W - padL - padR) / timeline.length;
  const x = (i) => padL + (i + 0.5) * slot;

  const mkLine = (x1, x2, y1, y2, cls) => {
    const l = document.createElementNS(NS, 'line');
    l.setAttribute('x1', x1); l.setAttribute('x2', x2);
    l.setAttribute('y1', y1); l.setAttribute('y2', y2);
    l.setAttribute('class', cls);
    return l;
  };
  const mkText = (tx, ty, anchor, str) => {
    const t = document.createElementNS(NS, 'text');
    t.setAttribute('x', tx); t.setAttribute('y', ty);
    t.setAttribute('text-anchor', anchor);
    t.textContent = str;
    return t;
  };

  // ---- top panel: available funds ----
  const lv = lineSeries.flatMap((s) => s.values).filter((v) => v !== null && isFinite(v));
  const lo = Math.min(0, ...lv), hi = Math.max(0, ...lv);
  const lspan = (hi - lo) || 1;
  const ly = (v) => padT + (hi - v) / lspan * lineH;
  const lstep = niceStep(lspan / 3);
  for (let v = Math.ceil(lo / lstep) * lstep; v <= hi + 1; v += lstep) {
    svg.append(mkLine(padL, W - padR, ly(v), ly(v),
      Math.abs(v) < lstep / 100 ? 'zeroline' : 'gridline'));
    svg.append(mkText(padL - 6, ly(v) + 3.5, 'end', fmtK(v)));
  }
  for (const s of lineSeries) {
    const path = document.createElementNS(NS, 'path');
    let d = '', pen = false;
    s.values.forEach((v, i) => {
      if (v === null || !isFinite(v)) { pen = false; return; }
      d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${ly(v).toFixed(1)}`;
      pen = true;
    });
    path.setAttribute('d', d);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', s.dashed ? 'var(--muted)' : 'var(--series-1)');
    path.setAttribute('stroke-width', '2');
    if (s.dashed) path.setAttribute('stroke-dasharray', '4 4');
    svg.append(path);
    if (s.endLabel) {
      const nonNull = s.values.filter((v) => v !== null && isFinite(v));
      const last = nonNull[nonNull.length - 1];
      if (last === undefined) continue;
      const offset = ly(last) < (padT + lineH) / 2 ? 13 : -7;
      const t = mkText(W - padR, Math.max(padT + 9, Math.min(padT + lineH - 3, ly(last) + offset)),
        'end', fmtK(last) + ' at end');
      t.setAttribute('font-weight', '600');
      t.setAttribute('fill', last < 0 ? 'var(--critical)' : 'var(--good-text)');
      svg.append(t);
    }
  }

  // ---- bottom panel: stacked monthly costs ----
  const barTop = padT + lineH + gap, barBot = barTop + barH;

  // broken y-axis: one vertical axis segment per panel, with a visible gap
  // between them signalling that the scale changes
  svg.append(mkLine(padL, padL, padT, padT + lineH, 'axis'));
  svg.append(mkLine(padL, padL, barTop, barBot, 'axis'));
  const caption = (y, str) => {
    const t = mkText(W - padR, y, 'end', str);
    t.setAttribute('font-size', '10');
    t.setAttribute('font-style', 'italic');
    svg.append(t);
  };
  caption(padT + 9, 'remaining balance');
  caption(barTop - 4, 'monthly net spend');
  const stackTot = timeline.map((_, i) => barSeries.reduce((a, s) => a + (s.values[i] || 0), 0));
  const positive = timeline.map((_, i) => barSeries.reduce((a, s) => a + Math.max(0, s.values[i] || 0), 0));
  const negative = timeline.map((_, i) => barSeries.reduce((a, s) => a + Math.min(0, s.values[i] || 0), 0));
  const bmax = Math.max(1, barMax, ...positive), bmin = Math.min(0, ...negative);
  const by = (v) => barBot - (v - bmin) / (bmax - bmin) * barH;
  const bstep = niceStep((bmax - bmin) / 3);
  for (let v = Math.ceil(bmin / bstep) * bstep; v <= bmax; v += bstep) {
    svg.append(mkLine(padL, W - padR, by(v), by(v), v === 0 ? 'zeroline' : 'gridline'));
    svg.append(mkText(padL - 6, by(v) + 3.5, 'end', fmtK(v)));
  }
  const bw = Math.max(2, slot - 2);
  timeline.forEach((m, i) => {
    let positiveCum = 0, negativeCum = 0;
    for (const s of barSeries) {
      const v = s.values[i] || 0;
      if (Math.abs(v) < .005) continue;
      const cum = v > 0 ? positiveCum : negativeCum;
      const r = document.createElementNS(NS, 'rect');
      r.setAttribute('x', x(i) - bw / 2);
      r.setAttribute('y', by(Math.max(cum, cum + v)));
      r.setAttribute('width', bw);
      r.setAttribute('height', Math.max(0.5, Math.abs(by(cum) - by(cum + v))));
      r.setAttribute('data-series', s.name);
      r.setAttribute('data-month', m);
      r.setAttribute('data-value', v);
      r.setAttribute('data-phase', i >= projStart ? 'projected' : 'posted');
      r.setAttribute('fill', s.color);
      r.setAttribute('fill-opacity', i >= projStart ? '0.45' : '0.9');
      // hovering one segment shows that series alone, not the whole stack
      r.addEventListener('mousemove', (e) => {
        e.stopPropagation();
        cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i));
        cross.setAttribute('visibility', 'visible');
        showTip(`${fmtMonth(m)} — ${s.name}: ${fmtCents.format(v)}; month net ${fmtCents.format(stackTot[i])}`
          + (i >= projStart ? ' (projected)' : ''), e.clientX, e.clientY);
      });
      r.addEventListener('mouseleave', hideTip);
      svg.append(r);
      if (v > 0) positiveCum += v; else negativeCum += v;
    }
  });

  // ---- shared x labels ----
  const every = Math.max(1, Math.ceil(timeline.length / maxTicks));
  timeline.forEach((m, i) => {
    if (i % every !== 0 && i !== timeline.length - 1) return;
    if (i !== timeline.length - 1 && timeline.length - 1 - i < every) return;
    svg.append(mkText(x(i), H - 4, i === timeline.length - 1 ? 'end' : 'middle', fmtMonth(m)));
  });

  // ---- crosshair + tooltip across both panels ----
  const cross = mkLine(0, 0, padT, barBot, 'gridline');
  cross.setAttribute('visibility', 'hidden');
  svg.append(cross);
  svg.addEventListener('mousemove', (e) => {
    const rect = svg.getBoundingClientRect();
    const fx = (e.clientX - rect.left) / rect.width * W;
    const i = Math.floor((fx - padL) / slot);
    if (i < 0 || i >= timeline.length) { cross.setAttribute('visibility', 'hidden'); hideTip(); return; }
    cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i));
    cross.setAttribute('visibility', 'visible');
    const bal = lineSeries.map((s) => s.values[i]).find((v) => v !== null && isFinite(v));
    const parts = barSeries
      .map((s) => ({ name: s.name, v: s.values[i] || 0 }))
      .filter((p) => Math.abs(p.v) >= .005)
      .sort((a, b) => Math.abs(b.v) - Math.abs(a.v));
    const top = parts.slice(0, 3).map((p) => `${p.name} ${fmtK(p.v)}`).join(' · ');
    showTip(`${fmtMonth(timeline[i])} — available ${bal !== undefined ? fmt$(bal) : '—'}`
      + ` · net spend ${fmtCents.format(stackTot[i])}${top ? ` (${top}${parts.length > 3 ? ', …' : ''})` : ''}`,
      e.clientX, e.clientY);
  });
  svg.addEventListener('mouseleave', () => { cross.setAttribute('visibility', 'hidden'); hideTip(); });
  return svg;
}

/* ----- projection line chart (SVG) ----- */

function niceStep(raw) {
  const mag = Math.pow(10, Math.floor(Math.log10(Math.max(1, raw))));
  for (const m of [1, 2, 2.5, 5, 10]) if (raw <= m * mag) return m * mag;
  return 10 * mag;
}

/* ----- charge lookup ----- */
/* Pick an award and a date window; /api/charges returns every transaction
   from the detail exports that posted to it. Rendered two ways: a
   month-by-type grid (a charge you expected but don't see is a visible gap)
   and the full line-by-line list. */

let CHARGES = null;       // last /api/charges response, tagged with its inputs
let chargesText = '';     // client-side text filter (not persisted)
let chargesShowAll = false;
let chargesSeq = 0;       // drop out-of-order fetch responses


function chargesState() {
  const ui = CFG.ui;
  ui.charges = ui.charges && typeof ui.charges === 'object' ? ui.charges : {};
  const st = ui.charges;
  const withDetail = DATA.projects.filter((p) => p.hasDetail);
  // migrate the single-award field this state used to hold
  if (!Array.isArray(st.projects) && typeof st.project === 'string' && st.project) {
    st.projects = [st.project];
  }
  delete st.project;
  if (Array.isArray(st.projects)) {
    st.projects = st.projects.filter((id) => withDetail.some((p) => p.id === id));
  } else {
    // first visit: start with one active award; an emptied selection stays empty
    const first = withDetail.find(isActive) || withDetail[0];
    st.projects = first ? [first.id] : [];
  }
  // "the last few months" is the common question, so that's the default
  if (typeof st.from !== 'string' || !st.from) {
    st.from = monthAdd(DATA.today.slice(0, 7), -3) + '-01';
  }
  if (typeof st.to !== 'string') st.to = '';
  return st;
}

function renderCharges() {
  const box = $('#charges');
  box.replaceChildren();
  const withDetail = DATA.projects.filter((p) => p.hasDetail);
  if (!withDetail.length) {
    box.append(el('p', { class: 'hint' },
      'No transaction detail loaded yet — download the expenditure detail '
      + 'report (under Get fresh data) and every charge becomes searchable here.'));
    return;
  }
  const st = chargesState();
  const card = el('div', { class: 'charges-card' });
  const chips = el('div', { class: 'chips', style: 'margin-top:0' });
  for (const p of withDetail) {
    const on = st.projects.includes(p.id);
    chips.append(el('label', { class: 'chip' + (on ? ' on' : ''), title: p.name },
      el('input', {
        type: 'checkbox', checked: on || null,
        onchange: (e) => {
          st.projects = e.target.checked
            ? st.projects.concat([p.id])
            : st.projects.filter((id) => id !== p.id);
          save(); renderCharges();
        },
      }),
      p.id,
      el('span', { class: 'chip-name' }, p.shortName || ''),
      isActive(p) ? null : el('span', { class: 'chip-closed' }, 'closed')));
  }
  card.append(chips);
  card.append(el('div', { class: 'getdata-row' },
    el('label', { class: 'check' }, 'from ',
      el('input', {
        type: 'date', value: st.from,
        onchange: (e) => { st.from = e.target.value || ''; save(); refreshCharges(); },
      })),
    el('label', { class: 'check' }, 'through ',
      el('input', {
        type: 'date', value: st.to || DATA.today,
        title: 'leave at today to include everything since the from-date',
        onchange: (e) => { st.to = e.target.value || ''; save(); refreshCharges(); },
      })),
    el('label', { class: 'check' }, 'filter ',
      el('input', {
        type: 'search', class: 'charges-filter',
        placeholder: 'salary, person, trx #…', value: chargesText,
        oninput: (e) => { chargesText = e.target.value; chargesShowAll = false; renderChargesResults(); },
      }))));
  card.append(el('div', { id: 'charges-results' }));
  box.append(card);
  refreshCharges();
}

async function refreshCharges() {
  const out = $('#charges-results');
  if (!out) return;
  const st = chargesState();
  if (!st.projects.length) {
    CHARGES = null;
    out.replaceChildren(el('p', { class: 'hint' }, 'Pick at least one award.'));
    return;
  }
  // same awards, window, and underlying data as last time: just re-render
  const wanted = JSON.stringify([st.projects, st.from, st.to, DATA.generated]);
  if (CHARGES && CHARGES.wanted === wanted) { renderChargesResults(); return; }
  const seq = ++chargesSeq;
  chargesShowAll = false;
  const params = new URLSearchParams({ project: st.projects.join(' ') });
  if (st.from) params.set('from', st.from);
  if (st.to) params.set('to', st.to);
  out.replaceChildren(el('p', { class: 'hint' }, 'Loading charges…'));
  try {
    const res = await fetch(api('/api/charges', params));
    const payload = await res.json();
    if (payload.error) throw new Error(payload.error);
    if (seq !== chargesSeq) return;   // a newer request superseded this one
    CHARGES = payload;
    CHARGES.wanted = wanted;
  } catch (err) {
    if (seq !== chargesSeq) return;
    CHARGES = null;
    out.replaceChildren(el('p', { class: 'hint' },
      'Could not load charges: ' + (err.message || err)));
    return;
  }
  renderChargesResults();
}

const chargeNames = {
  salary: 'Salary', fringe: 'Fringe benefits', fees: 'Student fees', tuition: 'Tuition', labor: 'Other payroll',
};

function chargeName(c) {
  return chargeNames[c.chargeKind] || c.category || c.type || 'Uncategorized';
}

// Some fringe amounts have fractional cents. Add the exported decimals first,
// then round once, including when the user filters out individual rows.
function chargeNet(rows) {
  let sum = 0n, scale = 2;
  for (const row of rows) {
    if (row.amount === 0) continue;
    const [digits, exponent = '0'] = String(row.amountExact ?? row.amount).toLowerCase().split('e');
    const places = (digits.split('.')[1] || '').length - Number(exponent);
    if (places > scale) {
      sum *= 10n ** BigInt(places - scale);
      scale = places;
    }
    sum += BigInt(digits.replace('.', '')) * 10n ** BigInt(scale - places);
  }
  const unit = 10n ** BigInt(scale - 2);
  const cents = ((sum < 0n ? -sum : sum) + unit / 2n) / unit;
  return Number(sum < 0n ? -cents : cents) / 100;
}

function chargeSummary(charges, {ledger = false, multi = false} = {}) {
  const groups = new Map();
  for (const c of charges) {
    const purpose = chargeName(c);
    const personal = !!chargeNames[c.chargeKind];
    const identity = personal ? c.personKey : null;
    const undated = !ledger && !c.date;
    const key = JSON.stringify([c.project, c.chargeKind, purpose, identity, undated]);
    if (!groups.has(key)) groups.set(key, {purpose, personal, undated, items: []});
    groups.get(key).items.push(c);
  }
  const purposes = Object.keys(chargeNames);
  const ordered = [...groups.values()].sort((a,b) => {
    const x = a.items[0], y = b.items[0];
    return Number(a.undated) - Number(b.undated) || (x.project || '').localeCompare(y.project || '')
      || Number(b.personal) - Number(a.personal)
      || (a.personal && (x.person || '').localeCompare(y.person || ''))
      || (a.personal && (x.personKey || '').localeCompare(y.personKey || ''))
      || (a.personal && purposes.indexOf(x.chargeKind) - purposes.indexOf(y.chargeKind))
      || a.purpose.localeCompare(b.purpose);
  });
  const block = el('div', {class:'charge-summary'}, el('h3', {}, 'Charges by purpose'),
    el('p', {class:'hint'}, ledger ? 'Net amounts posted this month. Expand a total to see the original charges.'
      : 'Net amounts for the selected expenditure dates and filter. Undated charges appear separately.'));
  for (const {purpose, personal, undated, items} of ordered) {
    const first = items[0];
    const name = personal && items.find(t => t.person)?.person;
    const label = name ? purpose + ' for ' + name : purpose;
    const count = items.length, credits = items.filter(t => t.amount < 0).length;
    const meta = [multi && first.project, undated && 'Undated',
      personal && (first.personId ? 'ID ' + first.personId : name ? 'Unverified name · no ID' : 'Unattributed'),
      count + (count === 1 ? ' line' : ' lines'),
      credits && (credits + (credits === 1 ? ' credit' : ' credits'))].filter(Boolean);
    const group = el('details', {}, el('summary', {},
      el('strong', {}, label), el('span', {}, meta.join(' · ')), el('b', {}, fmtCents.format(chargeNet(items)))));
    group.addEventListener('toggle', () => {
      if (!group.open || group.childElementCount > 1) return;
      group.append(el('div', {class:'mr-scroll'}, el('table', {},
        el('thead', {}, el('tr', {}, (ledger ? ['Posted', 'Incurred'] : ['Incurred'])
          .concat(['Transaction', 'Expense', 'Amount']).map(h => el('th', {scope:'col'}, h)))),
        el('tbody', {}, items.map(t => el('tr', {},
          ledger ? el('td', {}, t.accountingDate) : null, el('td', {}, t.date || 'Undated'),
          el('td', {}, t.trx || '—'), el('td', {}, [t.type, t.person, t.vendor, t.desc].filter(Boolean).join(' · ')),
          el('td', {class:'num'}, fmtCents.format(t.amount))))))));
    });
    block.append(group);
  }
  return block;
}

function chargeMatches(c, q) {
  const hay = `${chargeName(c)}${c.person ? ' for ' + c.person : ''} ${c.project} ${c.date || ''} ${c.category} ${c.type} ${c.person} ${c.personId || ''} `
    + `${c.trx} ${c.desc || ''} ${c.vendor || ''} ${c.amount}`;
  return q.split(/\s+/).every((w) => !w || hay.toLowerCase().includes(w));
}

function renderChargesResults() {
  const out = $('#charges-results');
  if (!out || !CHARGES) return;
  out.replaceChildren();
  const st = chargesState();
  const multi = CHARGES.projects.length > 1;
  const shortOf = new Map(DATA.projects.map((p) => [p.id, p.shortName]));

  // an empty month can mean "nothing charged" or "the export doesn't cover
  // it" — very different answers when checking that everything is there
  const looked = CHARGES.projects.map((id) => DATA.projects.find((p) => p.id === id));
  const uncovered = looked
    .filter((p) => p && p.detailWindow
      && ((st.from && st.from < p.detailWindow[0])
          || (st.to || DATA.today) > p.detailWindow[1]));
  // a hole between two exports (a top-up that started too late) inside
  // the asked-for window
  const holed = looked.filter((p) => p && (p.detailGaps || []).some((g) =>
    (!st.from || g[1] >= st.from) && g[0] <= (st.to || DATA.today)));
  if (holed.length) {
    out.append(el('p', { class: 'charges-coverage' },
      '⚠ No export covers '
      + holed.map((p) => p.detailGaps.map((g) => `${g[0]} → ${g[1]}`).join(', ')
        + (multi ? ` on ${p.id}` : '')).join('; ')
      + ' — those months look empty even if charges exist. Under Get fresh '
      + 'data, "Just what\'s new" starts early enough to fill the hole.'));
  }
  if (uncovered.length) {
    // group awards sharing the same export window into one clause
    const byWin = new Map();
    for (const p of uncovered) {
      const w = `${p.detailWindow[0]} → ${p.detailWindow[1]}`;
      byWin.set(w, (byWin.get(w) || []).concat([p.id]));
    }
    out.append(el('p', { class: 'charges-coverage' },
      '⚠ The loaded detail export covers '
      + [...byWin.entries()].map(([w, ids]) =>
        `${w} for ${multi ? ids.join(', ') : 'this award'}`).join('; ')
      + '. Months outside that window look empty even if charges exist — '
      + 'download a wider export under Get fresh data to see them.'));
  }

  const q = chargesText.trim().toLowerCase();
  const charges = q ? CHARGES.charges.filter((c) => chargeMatches(c, q)) : CHARGES.charges;
  if (!charges.length) {
    out.append(el('p', { class: 'hint' },
      (CHARGES.count ? 'No charges match the filter'
        : `No charges found on ${CHARGES.projects.join(', ')} in this window`)
      + '.'));
    return;
  }

  const total = chargeNet(charges);
  const undatedCount = charges.filter(c => !c.date).length;
  const credits = charges.filter((c) => c.amount < 0);
  out.append(el('div', { class: 'charges-headline' },
    el('b', {}, `${charges.length} charge${charges.length === 1 ? '' : 's'}`),
    ` · net ${fmtCents.format(total)}`,
    q ? ` · filtered from ${CHARGES.count}` : '',
    credits.length
      ? ` · includes ${credits.length} credit${credits.length === 1 ? '' : 's'} `
        + `(${fmtCents.format(chargeNet(credits))})`
      : '',
    undatedCount
      ? ` · ${undatedCount} line${undatedCount === 1 ? '' : 's'} with no date (always shown)`
      : ''));

  out.append(chargeSummary(charges, {multi}));

  // ---- month-by-type grid: rows are category → type (per person for
  // payroll), columns are every month of the window — gaps stay visible ----
  const dated = charges.filter((c) => c.date);
  const present = [...new Set(dated.map((c) => c.date.slice(0, 7)))].sort();
  let cols = [];
  if (present.length) {
    let a = present[0], b = present[present.length - 1];
    if (st.from && st.from.slice(0, 7) < a) a = st.from.slice(0, 7);
    const wantTo = (st.to || DATA.today).slice(0, 7);
    if (wantTo > b) b = wantTo;
    cols = monthRange(a, b);
  }
  const hasUndated = charges.some((c) => !c.date);
  if (hasUndated) cols = cols.concat(['undated']);

  const rows = new Map();  // category \0 type \0 person (\0 project) -> row
  for (const c of charges) {
    const key = `${c.category}\u0000${c.type}\u0000${c.personKey || c.person}`
      + (multi ? ` ${c.project}` : '');
    let r = rows.get(key);
    if (!r) {
      r = { category: c.category, type: c.type, person: c.person + (c.personId ? ' · ID ' + c.personId : ''),
            project: c.project, byMonth: {}, total: 0 };
      rows.set(key, r);
    }
    const m = c.date ? c.date.slice(0, 7) : 'undated';
    r.byMonth[m] = (r.byMonth[m] || 0) + c.amount;
    r.total += c.amount;
  }
  const rowList = [...rows.values()].sort((a, b) =>
    a.category.localeCompare(b.category) || a.type.localeCompare(b.type)
    || a.person.localeCompare(b.person) || a.project.localeCompare(b.project));

  const moLabel = (m) => (m === 'undated' ? 'no date'
    : MONTH_NAMES[+m.slice(5, 7) - 1] + ' ’' + m.slice(2, 4));
  const cell = (v) => (v === undefined
    ? el('td', { class: 'cell-empty' }, '—')
    : el('td', { class: v < -0.005 ? 'neg' : '' }, money(v)));

  if (cols.length && rowList.length) {
    const grid = el('table', { class: 'cats charges-grid' });
    grid.append(el('tr', {},
      el('th', {}, 'Charge'),
      cols.map((m) => el('th', { title: m === 'undated' ? '' : fmtMonth(m) }, moLabel(m))),
      el('th', {}, 'Total')));
    let lastCat = null;
    for (const r of rowList) {
      if (r.category !== lastCat) {
        lastCat = r.category;
        grid.append(el('tr', { class: 'cat-row' },
          el('td', { colspan: cols.length + 2 }, r.category || '(no category)')));
      }
      const award = multi ? (shortOf.get(r.project) || r.project) : '';
      grid.append(el('tr', {},
        el('td', {
          class: 'charge-label',
          title: r.type + (r.person ? ' — ' + r.person : '') + (award ? ` (${r.project})` : ''),
        },
          r.type || '(no type)',
          r.person ? el('span', { class: 'muted-cell' }, ' — ' + r.person) : '',
          award ? el('span', { class: 'muted-cell' }, ' · ' + award) : ''),
        cols.map((m) => cell(r.byMonth[m])),
        el('td', { class: r.total < -0.005 ? 'neg' : '' }, money(r.total))));
    }
    grid.append(el('tr', { class: 'total-row' },
      el('td', {}, 'Total'),
      cols.map((m) => {
        const v = rowList.reduce((a, r) => a + (r.byMonth[m] || 0), 0);
        return el('td', { class: v < -0.005 ? 'neg' : '' },
          rowList.some((r) => r.byMonth[m] !== undefined) ? money(v) : '');
      }),
      el('td', {}, money(total))));
    out.append(el('div', { class: 'spark-title', style: 'margin-top:10px' },
      'What landed each month — a blank cell means nothing posted'));
    out.append(el('div', { class: 'charges-wrap' }, grid));
  }

  // ---- every line, newest first ----
  const CAP = 200;
  const shown = chargesShowAll ? charges : charges.slice(0, CAP);
  const hasDesc = charges.some((c) => c.desc);
  const hasVend = charges.some((c) => c.vendor);
  const tbl = el('table', { class: 'cats charges-lines' },
    el('tr', {},
      el('th', {}, 'Date'),
      multi ? el('th', {}, 'Award') : null,
      el('th', {}, 'Category'), el('th', {}, 'Type'),
      hasDesc ? el('th', {}, 'Description') : null,
      hasVend ? el('th', {}, 'Vendor') : null,
      el('th', {}, 'Person'), el('th', {}, 'Employee ID'), el('th', {}, 'Trx #'), el('th', {}, 'Amount')));
  for (const c of shown) {
    tbl.append(el('tr', {},
      el('td', {}, c.date || el('span', { class: 'muted-cell' }, 'no date')),
      multi ? el('td', { class: 'muted-cell' }, c.project) : null,
      el('td', {}, c.category),
      el('td', {}, c.type),
      hasDesc ? el('td', { class: 'desc-cell', title: c.desc || '' }, c.desc || '') : null,
      hasVend ? el('td', { class: 'desc-cell', title: c.vendor || '' }, c.vendor || '') : null,
      el('td', {}, c.person),
      el('td', { class: 'muted-cell' }, c.personId || '—'),
      el('td', { class: 'muted-cell' }, c.trx),
      el('td', { class: c.amount < -0.005 ? 'neg' : '' }, fmtCents.format(c.amount))));
  }
  out.append(el('div', { class: 'spark-title', style: 'margin-top:14px' }, 'Every charge line'));
  out.append(el('div', { class: 'charges-wrap' }, tbl));
  if (charges.length > shown.length) {
    out.append(el('button', {
      class: 'btn', style: 'margin-top:8px',
      onclick: () => { chargesShowAll = true; renderChargesResults(); },
    }, `Show all ${charges.length} lines`));
  }
}

/* ----- get fresh data ----- */
/* Builds the download link for the detail report (the URL itself comes from
   spn_reports.py via /api/report-links, so there is one source of truth), then
   watches the Downloads folder so the CSV lands in data/ without a trip
   through Finder. */

let LINKS = null;          // last /api/report-links response
let INBOX = null;          // last /api/inbox response
let inboxTimer = null;     // poll handle, live for a minute after a download
let watchingSince = null;  // epoch seconds; files newer than this are "new"
let watchingKind = null;   // which export the watch is for: 'pi_dashboard' | 'detail'
let lastImport = null;     // {names, at, into, kind} — the "imported ✓" note

function fetchState() {
  const ui = CFG.ui;
  ui.fetch = ui.fetch && typeof ui.fetch === 'object' ? ui.fetch : {};
  const st = ui.fetch;
  if (!Array.isArray(st.excluded)) {
    // closed awards start out unchecked; their history is already in hand
    st.excluded = DATA.projects.filter((p) => !isActive(p) && p.status !== 'Unknown').map((p) => p.id);
  }
  if (typeof st.extra !== 'string') st.extra = '';
  if (typeof st.autoImport !== 'boolean') st.autoImport = true;
  if (st.mode !== 'per-project') st.mode = 'combined';
  // which window the download is for: 'topup' adds the newest charges on
  // top of the detail exports in hand (the usual case once there are
  // some), 'all' is the whole history, 'custom' is a typed from-date
  if (!['topup', 'all', 'custom'].includes(st.window)) {
    st.window = DATA.coverage ? 'topup' : 'all';
  }
  if (!st.from) st.from = defaultFrom();
  return st;
}

function windowChoice(st) {
  // a top-up with nothing to top up (a fresh folder, every detail export
  // taken out) is the whole history; the saved choice is left alone so it
  // comes back once a detail export is in
  return st.window === 'topup' && !DATA.coverage ? 'all' : st.window;
}

function windowFrom(st) {
  // the from-date the current window choice stands for
  const choice = windowChoice(st);
  if (choice === 'topup') return topUpFrom() || defaultFrom();
  if (choice === 'all') return defaultFrom();
  return st.from;
}

function selectedProjects() {
  const excluded = new Set(fetchState().excluded);
  return DATA.projects.filter((p) => !excluded.has(p.id));
}

function topUpFrom() {
  // the earliest of the ticked awards' own top-up dates (the server works
  // each one out: the first gap in its coverage, else a few months before
  // the coverage ends, else the award start when it has no history yet),
  // so one download tops up every one of them
  const dates = selectedProjects().map((p) => p.topUpFrom).filter(Boolean).sort();
  return dates[0] || null;
}

function isActive(p) {
  // the per-award "treat as active" override wins: year-by-year grants often
  // look closed in the export while the next increment is late
  if (((CFG && CFG.overrides) || {})[p.id]?.forceActive) return true;
  return p.status.toLowerCase() === 'active'
    && (!p.end || p.end.slice(0, 7) >= DATA.today.slice(0, 7));
}

function effectiveEnd(p) {
  // the month an award's money can be spent through: the report's end date,
  // extended by the "new end" override; an award kept active past its
  // recorded end lasts at least through the current month
  const ov = ((CFG && CFG.overrides) || {})[p.id] || {};
  let end = p.end ? p.end.slice(0, 7) : null;
  if (ov.expectedEnd && (!end || ov.expectedEnd > end)) end = ov.expectedEnd;
  if (ov.forceActive && (!end || end < DATA.today.slice(0, 7))) {
    end = DATA.today.slice(0, 7);
  }
  return end;
}

function setForceActive(p, on) {
  const ov = CFG.overrides[p.id] || (CFG.overrides[p.id] = {});
  ov.forceActive = on || null;
  // a late renewal usually means another year: default the projection end a
  // year past the recorded end — visible and editable as "new end" on the card
  if (on && !ov.expectedEnd && p.end && p.end.slice(0, 7) < DATA.today.slice(0, 7)) {
    ov.expectedEnd = monthAdd(p.end.slice(0, 7), 12);
  }
  save(); renderAll();
}

function defaultFrom() {
  // the widest window worth asking for: back to the oldest award we know of
  const starts = DATA.projects.map((p) => p.start).filter(Boolean).sort();
  return starts[0] || (+DATA.today.slice(0, 4) - 3) + '-01-01';
}

function fetchProjects() {
  // ticked awards plus whatever is typed in the "also include" box, left as
  // typed — the server canonicalizes it (bare numbers, case, duplicates)
  const st = fetchState();
  const excluded = new Set(st.excluded);
  const known = DATA.projects.filter((p) => !excluded.has(p.id)).map((p) => p.id);
  return known.concat(st.extra.trim() ? [st.extra] : []);
}

function renderGetData() {
  const box = $('#getdata');
  const st = fetchState();
  box.replaceChildren();
  box.append(summaryControls());

  // step 1 — the budget export, which has to be driven by hand
  const dash = el('details', { class: 'getdata-step', id: 'fdi-fallback', open: DATA.rpt3?.selected ? null : true },
    el('summary', { class: 'step-head' }, 'Alternative: FDI summary'),
    el('div', { class: 'hint' },
      `Project Summary tab (not Award Summary) → ${PI ? 'the PI\'s name (' + PI + ')' : 'your name'} in `
      + 'Project PI / Manager → export the table as CSV (Export → Data → CSV). This one '
      + 'needs a few clicks in the reporting tool; the link opens it on the right page.'));
  if (DATA.reportSource && DATA.reportSource.piDashboardUrl) {
    dash.append(el('a', {
      class: 'btn', href: DATA.reportSource.piDashboardUrl,
      target: '_blank', rel: 'noopener',
      // exporting by hand takes a few minutes: watch Downloads for a while
      onclick: () => startWatching('pi_dashboard', 10 * 60000),
    }, 'Open PI Dashboard ↗'));
  }
  // the export has to end up in the data folder before step 2 can list
  // its projects — so its import lives right here
  dash.append(el('div', { class: 'inbox-block', id: 'inbox-dash' }));

  // step 2 — the detail export, which is one click
  const projects = fetchProjects();
  const chips = el('div', { class: 'chips' });
  for (const p of DATA.projects) {
    const on = !st.excluded.includes(p.id);
    chips.append(el('label', { class: 'chip' + (on ? ' on' : ''), title: p.name },
      el('input', {
        type: 'checkbox', checked: on || null,
        onchange: (e) => {
          st.excluded = e.target.checked
            ? st.excluded.filter((id) => id !== p.id)
            : st.excluded.concat([p.id]);
          save(); renderGetData();
        },
      }),
      p.id,
      el('span', { class: 'chip-name' }, p.shortName || ''),
      isActive(p) ? null : el('span', { class: 'chip-closed' }, p.status === 'Unknown' ? 'status unknown' : 'closed')));
  }

  const known = DATA.projects.length;
  const allOn = st.excluded.length === 0;
  const detail = el('div', { class: 'getdata-step', id: 'getdata-step-2' },
    el('div', { class: 'step-head' }, el('span', { class: 'step-num' }, '2'),
      'Expenditure detail report — transactions, salaries, F&A'),
    el('div', { class: 'hint' }, known
      ? 'Pick the projects and the window. The first time, wider is better: '
        + 'burn rates and seasonality come from this history. After that, '
        + 'just what\'s new is enough — it goes on top of what is in hand.'
      : 'Type your project numbers — they are the SPN codes on your award '
        + 'notices, and every one of them appears in the PI Dashboard export '
        + 'above. Once that export is in, they show up here as checkboxes.'),
    known ? chips : null,
    el('div', { class: 'getdata-row' },
      known ? el('button', {
        class: 'btn btn-x',
        onclick: () => {
          st.excluded = allOn ? DATA.projects.map((p) => p.id) : [];
          save(); renderGetData();
        },
      }, allOn ? 'Select none' : 'Select all') : null,
      el('label', { class: 'check' }, known ? 'Also include: ' : 'Project numbers: ',
        el('input', {
          type: 'text', class: 'extra-in', placeholder: 'SPN107048 SPN107049',
          value: st.extra, size: known ? 24 : 40,
          oninput: (e) => { st.extra = e.target.value; save(); refreshLinks(); },
        }))),
    windowRow(st),
    el('div', { class: 'hint window-note', id: 'window-note' }, windowNote(st)));

  // no href until the URL is built, which the stylesheet shows as disabled
  const link = el('a', {
    class: 'btn primary', id: 'dl-link', target: '_blank', rel: 'noopener',
    onclick: () => { if (LINKS) startWatching('detail'); },
  }, '⬇ Download detail report CSV');
  const extraLinks = el('div', { class: 'dl-extra', id: 'dl-extra' });
  detail.append(el('div', { class: 'getdata-row dl-row' }, link,
    el('button', {
      class: 'btn',
      onclick: (e) => copyLink(e.target),
    }, 'Copy link'),
    el('span', { class: 'hint dl-status', id: 'dl-status' }, 'Building link…')),
    extraLinks,
    detailFileControls(),
    troubleshooting(st),
    el('div', { class: 'inbox-block', id: 'inbox-detail' }));
  box.append(detail);
  box.append(dash);

  // several PIs' data on one machine: a folder each
  const prof = DATA.profile;
  const named = prof ? prof.profiles.length : 0;
  box.append(el('div', { class: 'hint pi-folders' },
    named
      ? 'Each PI\'s exports live in their own folder inside '
        + (prof.root.name + '/') + ' — switch with the PI menu in the header. '
      : 'Looking after several PIs? Give each one a folder inside '
        + (prof ? prof.root.name : 'data') + '/ — their exports, people and '
        + 'scenarios stay separate, and you switch between them from the header. ',
    el('button', { class: 'btn btn-x', onclick: newProfile }, '+ New PI folder')));

  refreshLinks();
  refreshInbox();
}

let detailUploadBusy = false;
let detailUploadMessage = '';

function detailUploadNote(message) {
  detailUploadMessage = message;
  const note = $('#detail-import-note');
  if (note) note.textContent = message;
}

function detailFileControls() {
  const file = el('input', {
    id: 'detail-file', type: 'file', accept: '.csv,text/csv', disabled: detailUploadBusy || null,
    onchange: async () => {
      if (!file.files.length || detailUploadBusy) return;
      const chosen = file.files[0];
      detailUploadBusy = true;
      file.disabled = true;
      clearInterval(inboxTimer); inboxTimer = null;
      watchingSince = null; watchingKind = null;
      try {
        if (!chosen.size || chosen.size > 256 * 1024 * 1024) {
          throw new Error('Choose a nonempty detail CSV no larger than 256 MB.');
        }
        detailUploadNote('Importing ' + chosen.name + ' — uploading and validating…');
        const response = await fetch(api('/api/detail-import', { name: chosen.name }), {
          method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: chosen,
        });
        const result = await response.json();
        if (!response.ok || result.error) throw new Error(result.error || 'Detail import failed.');
        detailUploadNote((result.status === 'unchanged' ? 'Already imported: ' : 'Imported: ')
          + result.name + ' · ' + result.projectCount + ' projects ✓');
        await load();
        DashboardTabs.open('imports');
        $('#getdata-section').classList.remove('collapsed');
      } catch (error) {
        detailUploadNote('Import failed: ' + error.message);
      } finally {
        detailUploadBusy = false;
        file.value = ''; file.disabled = false;
        const current = $('#detail-file');
        if (current) current.disabled = false;
      }
    },
  });
  return el('div', { class: 'detail-import' },
    el('p', { class: 'hint' }, 'Already downloaded? Select your expenditure detail CSV here. Downloads-folder access is not required.'),
    el('label', { class: 'getdata-row' }, 'Choose detail CSV ', file),
    el('p', { id: 'detail-import-note', class: 'hint', role: 'status', 'aria-live': 'polite' }, detailUploadMessage));
}

function windowRow(st) {
  // three ways to set the window's start: just what's new (a top-up of the
  // exports in hand), everything, or a typed date — then the end
  const choice = (key, label, title) => el('label', { class: 'check', title },
    el('input', {
      type: 'radio', name: 'window', checked: windowChoice(st) === key || null,
      onchange: () => { st.window = key; save(); renderGetData(); },
    }), ' ', label);
  const fromBox = el('input', {
    type: 'date', value: windowFrom(st),
    onchange: (e) => {
      // typing a date is choosing it
      st.window = 'custom';
      st.from = e.target.value || defaultFrom();
      save(); renderGetData();
    },
  });
  return el('div', { class: 'getdata-row window-row' },
    DATA.coverage ? choice('topup', 'Just what\'s new',
      'The newest charges, to go on top of the detail exports already in '
      + folderLabel()) : null,
    choice('all', 'Everything', 'The whole history, back to the oldest award start'),
    el('label', { class: 'check' }, 'From ', fromBox),
    el('label', { class: 'check' }, 'through ',
      el('input', {
        type: 'date', value: st.to || DATA.today,
        onchange: (e) => { st.to = e.target.value || null; save(); refreshLinks(); },
      })));
}

function windowNote(st) {
  // why the window starts where it does — and, for a top-up, what it rests on
  const cov = DATA.coverage;
  const choice = windowChoice(st);
  if (choice !== 'topup') {
    return choice === 'all'
      ? 'The whole history, back to the oldest award start. Wider is better: '
        + 'burn rates and seasonality come from it.'
      : 'A window of your own. Overlap with the exports already in '
        + folderLabel() + ' is fine: a charge in two exports is counted once.';
  }
  const picked = selectedProjects();
  const gaps = picked.filter((p) => p.detailGaps && p.detailGaps.length);
  const fresh = picked.filter((p) => !p.detailWindow);
  const parts = [
    'Adds the newest charges on top of the detail exports in ' + folderLabel()
    + ', which run through ' + cov.to
    + (cov.latestCharge ? ` (latest charge ${cov.latestCharge})` : '')
    + `. The window starts ${cov.overlapMonths} months earlier because charges `
    + 'post late (payroll, expense reports, cost transfers); a charge already '
    + 'in hand is counted once, so the overlap costs nothing.',
  ];
  if (gaps.length) {
    parts.push(gaps.map((p) => `${p.id} has a hole in its history, `
      + p.detailGaps.map((g) => `${g[0]} → ${g[1]}`).join(' and ')
      + ', that no export covers').join('; ')
      + ' — the window starts early enough to fill it.');
  }
  if (fresh.length) {
    parts.push(fresh.map((p) => p.id).join(', ')
      + (fresh.length === 1 ? ' has' : ' have') + ' no detail history yet, so '
      + 'the window starts at ' + (fresh.length === 1 ? 'its' : 'their earliest')
      + ' award start.');
  }
  return parts.join(' ');
}

function troubleshooting(st) {
  const urlBox = el('input', { type: 'text', class: 'url-box', id: 'url-box', readonly: '' });
  const bm = el('a', { class: 'btn bookmarklet', id: 'bm-link', href: '#' },
    '⬇ Download detail report');
  return el('details', { class: 'getdata-more' },
    el('summary', {}, 'Nothing downloaded, or using Safari?'),
    el('p', { class: 'hint' },
      'Large history exports can take several minutes. The dashboard watches Downloads for ten minutes. '
      + 'If Oracle opens a report page instead, use the viewer to run the report and export CSV manually.'),
    el('a', { class: 'btn', id: 'detail-viewer-link', target: '_blank', rel: 'noopener',
      onclick: () => { if (LINKS) startWatching('detail'); },
    }, 'Open report viewer for manual export ↗'),
    el('div', { class: 'hint' },
      'The link only works while you have a live session in the reporting '
      + 'system — open it and log in, then click again. Safari can also '
      + 'withhold the session on a link from another page; in that case paste '
      + 'this URL into the address bar of the logged-in tab:'),
    urlBox,
    el('div', { class: 'hint' },
      'Or install this bookmarklet: drag it onto your Favorites bar '
      + '(View › Show Favorites Bar), then click it from any page of the '
      + 'reporting system. It always pulls through today, so it keeps '
      + 'working next month.'),
    bm,
    el('div', { class: 'getdata-row' },
      el('label', { class: 'check' },
        el('input', {
          type: 'checkbox', checked: st.mode === 'per-project' || null,
          onchange: (e) => {
            st.mode = e.target.checked ? 'per-project' : 'combined';
            save(); renderGetData();
          },
        }), ' One file per project (if the report rejects a multi-project run)'),
      el('label', { class: 'check' }, 'Report layout name: ',
        el('input', {
          type: 'text', class: 'tpl-in', size: 8,
          value: st.template || (DATA.reportSource || {}).template || '',
          title: 'The label on the report’s output tab. If the link opens the '
            + 'report viewer instead of downloading a file, this is the value '
            + 'to correct.',
          onchange: (e) => { st.template = e.target.value.trim() || null; save(); refreshLinks(); },
        }))));
}

async function refreshLinks() {
  const st = fetchState();
  const status = $('#dl-status');
  if (!status) return;
  const projects = fetchProjects();
  if (!projects.length) {
    LINKS = null;
    status.textContent = 'Pick at least one project.';
    $('#dl-link').removeAttribute('href');
    $('#detail-viewer-link').removeAttribute('href');
    $('#dl-extra').replaceChildren();
    return;
  }
  const params = new URLSearchParams({
    projects: projects.join(' '), from: windowFrom(st), mode: st.mode });
  if (st.to) params.set('to', st.to);
  if (st.template) params.set('template', st.template);
  try {
    const res = await fetch(api('/api/report-links', params));
    const payload = await res.json();
    if (payload.error) throw new Error(payload.error);
    LINKS = payload;
  } catch (err) {
    LINKS = null;
    $('#dl-link').removeAttribute('href');
    $('#detail-viewer-link').removeAttribute('href');
    $('#dl-extra').replaceChildren();
    status.textContent = 'Could not build the link: ' + (err.message || err);
    return;
  }
  const first = LINKS.links[0];
  $('#dl-link').setAttribute('href', first.url);
  $('#detail-viewer-link').setAttribute('href', first.viewerUrl);
  $('#url-box').value = first.url;
  $('#bm-link').setAttribute('href', LINKS.bookmarklet);
  status.textContent = `${LINKS.projects.length} project`
    + `${LINKS.projects.length === 1 ? '' : 's'} · ${LINKS.from} → ${LINKS.to}`
    + (LINKS.links.length > 1 ? ` · ${LINKS.links.length} files` : '');
  // per-project mode: the rest of the downloads, one link each
  const extra = $('#dl-extra');
  extra.replaceChildren();
  if (LINKS.links.length > 1) {
    extra.append(el('div', { class: 'hint' },
      'One file per project — the button starts the first, then use these:'));
    for (const l of LINKS.links.slice(1)) {
      extra.append(el('a', {
        class: 'btn btn-x', href: l.url, target: '_blank', rel: 'noopener',
        onclick: () => startWatching('detail'),
      }, l.label));
    }
  }
}

function copyLink(btn) {
  if (!LINKS) return;
  const url = LINKS.links[0].url;
  const done = () => {
    const was = btn.textContent;
    btn.textContent = 'Copied ✓';
    setTimeout(() => { btn.textContent = was; }, 1500);
  };
  if (navigator.clipboard) {
    navigator.clipboard.writeText(url).then(done, () => selectUrlBox());
  } else {
    selectUrlBox();
  }
}

function selectUrlBox() {
  // clipboard blocked: open the details and select the URL so ⌘C works
  const box = $('#url-box');
  box.closest('details').open = true;
  box.focus();
  box.select();
}

/* ----- the Downloads folder ----- */

function startWatching(kind, ms) {
  // a download was just started (or the PI Dashboard just opened for an
  // export by hand); watch Downloads for the file for a while
  watchingSince = Date.now() / 1000 - 5;
  watchingKind = kind;
  clearInterval(inboxTimer);
  const until = Date.now() + (ms || 10 * 60000);
  inboxTimer = setInterval(() => {
    if (Date.now() > until) {
      clearInterval(inboxTimer); inboxTimer = null;
      watchingSince = null; watchingKind = null;
      renderInbox(); return;
    }
    refreshInbox();
  }, 2000);
  refreshInbox();
}

function isNewFile(f) {
  return watchingSince !== null && f.mtime >= watchingSince && !f.imported;
}

function belongsElsewhere(f) {
  // an export whose PI name or projects match another PI's folder and not
  // this one — never imported here without being asked
  const m = f.matches || [];
  return m.length > 0 && !m.includes(PI);
}

function isReady(f) {
  // a big export may still be streaming into the folder; wait for it
  return f.settled !== false;
}

async function refreshInbox() {
  if (!$('#inbox-detail')) return;
  try {
    const res = await fetch(api('/api/inbox'));
    INBOX = await res.json();
  } catch {
    INBOX = { error: 'Could not check downloads. Check that the local dashboard is running.' };
  }
  const fresh = (INBOX && INBOX.files || [])
    .filter((f) => f.type === watchingKind && isNewFile(f) && isReady(f) && !belongsElsewhere(f));
  if (fresh.length && fetchState().autoImport) {
    await importFiles(fresh.map((f) => f.name));
    return;
  }
  renderInbox();
}

function renderInbox() {
  // Each step gets its own import list: PI Dashboard exports under step 1
  // (step 2's project checkboxes come from that file), detail reports
  // under step 2. Each also confirms what the data folder already holds.
  const boxes = { pi_dashboard: $('#inbox-dash'), detail: $('#inbox-detail') };
  if (!boxes.pi_dashboard || !boxes.detail) return;
  for (const kind of Object.keys(boxes)) {
    const box = boxes[kind];
    box.replaceChildren();
    const have = DATA.files.filter((f) => f.type === kind);
    if (have.length) {
      box.append(el('div', { class: 'have-note' }, '✓ In ' + folderLabel() + ': '
        + have.map((f) => `${f.name} (${f.modified})`).join(', ')
        + (kind === 'detail' && DATA.coverage
          ? ' — ' + coverageText(have.length > 1 ? 'together they cover' : 'it covers') : '')));
    }
  }
  if (lastImport && Date.now() - lastImport.at < 60000) {
    boxes[lastImport.kind || 'detail'].append(el('div', { class: 'imported-note' },
      'Imported ' + lastImport.names.join(', ') + ' into ' + lastImport.into + ' ✓'));
  }
  if (!INBOX || INBOX.error || !INBOX.dir) {
    const message = INBOX && INBOX.error
      ? 'Download discovery unavailable: ' + INBOX.error
      : 'Not watching a downloads folder.';
    for (const box of Object.values(boxes)) {
      box.append(el('div', { class: 'hint', role: 'status' }, message),
        el('div', { class: 'hint' }, 'Use Choose detail CSV above to import the downloaded expenditure report. For RPT3, use Choose summary CSV.'),
        el('button', { class: 'btn btn-x', onclick: refreshInbox }, 'Check again'));
    }
    return;
  }
  const files = INBOX.files || [];
  inboxBlock(boxes.pi_dashboard, 'pi_dashboard',
    files.filter((f) => f.type === 'pi_dashboard'), INBOX.unrecognized || []);
  inboxBlock(boxes.detail, 'detail', files.filter((f) => f.type === 'detail'), []);
}

function coverageText(lead) {
  // the detail history in hand, as one clause: span, newest charge, holes
  const cov = DATA.coverage;
  if (!cov) return '';
  const holes = Object.entries(cov.gaps || {});
  return `${lead} ${cov.from} → ${cov.to}`
    + (cov.latestCharge ? `, latest charge ${cov.latestCharge}` : '')
    + (holes.length
      ? '; not covered: ' + holes.map(([id, gaps]) =>
        `${gaps.map((g) => `${g[0]} → ${g[1]}`).join(', ')} on ${id}`).join('; ')
      : '');
}

function inboxBlock(box, kind, files, unrecognized) {
  const st = fetchState();
  const pending = files.filter((f) => !f.imported);
  const watching = inboxTimer && watchingKind === kind;
  const have = DATA.files.some((f) => f.type === kind);
  const what = kind === 'detail' ? 'detail report' : 'PI Dashboard export';
  let lead;
  if (watching) {
    lead = 'Watching ' + INBOX.dir + ' for the download…';
  } else if (pending.length) {
    lead = `${what.charAt(0).toUpperCase() + what.slice(1)}${pending.length === 1 ? '' : 's'} in `
      + INBOX.dir + ' — import into ' + folderLabel() + ':';
  } else if (kind === 'pi_dashboard' && !have) {
    lead = 'Then import the export: it appears here when it lands in ' + INBOX.dir
      + ', and step 2 lists its projects.';
  } else {
    lead = 'No new ' + what + ' in ' + INBOX.dir + '.';
  }
  box.append(el('div', { class: 'hint' }, lead));
  const manyFolders = DATA.profile && DATA.profile.profiles.length > 0;
  for (const f of pending) {
    const elsewhere = belongsElsewhere(f);
    const others = (f.importedTo || []).filter((n) => n !== PI);
    const row = el('div', { class: 'inbox-row' + (isNewFile(f) ? ' fresh' : '') },
      el('span', { class: 'inbox-name' }, f.name),
      el('span', { class: 'muted-cell' }, f.modified + ' · ' + fmtBytes(f.size)));
    if (manyFolders && f.pi) {
      row.append(el('span', { class: 'badge' }, 'PI: ' + f.pi));
    }
    if (elsewhere) {
      row.append(el('span', { class: 'badge warn', title: 'Its PI name or project '
        + 'numbers match the exports already in that folder' },
      'looks like ' + (f.matches[0] || folderLabel('')) + '\u2019s'));
    }
    if (others.length) {
      row.append(el('span', { class: 'muted-cell' },
        'already in ' + others.map((n) => folderLabel(n)).join(', ')));
    }
    if (!isReady(f)) {
      row.append(el('span', { class: 'muted-cell' }, 'still downloading…'));
    } else if (elsewhere) {
      row.append(
        el('button', { class: 'btn btn-x', onclick: () => importFiles([f.name], f.matches[0]) },
          'Import into ' + folderLabel(f.matches[0])),
        el('button', { class: 'btn btn-x', onclick: () => importFiles([f.name]) },
          'Import here anyway'));
    } else {
      row.append(el('button', { class: 'btn btn-x', onclick: () => importFiles([f.name]) },
        manyFolders ? 'Import into ' + folderLabel() : 'Import'));
    }
    box.append(row);
  }
  // recent downloads that are not an export: name them, with the reason,
  // so "nothing to import" never hides the file someone just saved
  for (const f of unrecognized) {
    box.append(el('div', { class: 'inbox-row unrecognized' },
      el('span', { class: 'inbox-name' }, f.name),
      el('span', { class: 'badge warn' }, 'not an export'),
      el('span', { class: 'muted-cell' }, f.modified),
      el('span', { class: 'inbox-reason' }, f.reason)));
  }
  const ready = pending.filter((f) => isReady(f) && !belongsElsewhere(f));
  const row = el('div', { class: 'getdata-row' });
  if (ready.length > 1) {
    row.append(el('button', {
      class: 'btn', onclick: () => importFiles(ready.map((f) => f.name)),
    }, 'Import all ' + ready.length));
  }
  row.append(el('button', { class: 'btn btn-x', onclick: refreshInbox }, 'Check again'));
  if (kind === 'detail') {
    row.append(el('label', { class: 'check' },
      el('input', {
        type: 'checkbox', checked: st.autoImport || null,
        onchange: (e) => { st.autoImport = e.target.checked; save(); },
      }), ' Import new exports automatically'));
  }
  box.append(row);
}

let inboxImports = 0;
async function importFiles(names, target) {
  // target: another PI folder to import into (default: this page's)
  const first = (INBOX && INBOX.files || []).find((f) => names.includes(f.name));
  const kind = first ? first.type : 'detail';
  const box = $(kind === 'pi_dashboard' ? '#inbox-dash' : '#inbox-detail');
  const into = target === undefined ? PI : target;
  const note = el('div', { class: 'hint' },
    'Copying ' + names.join(', ') + ' into ' + folderLabel(into) + '…');
  if (box) box.prepend(note);
  inboxImports++;
  try {
    const res = await fetch(api('/api/import', null, into), {
      method: 'POST', body: JSON.stringify({ names }),
    });
    const result = await res.json();
    if (result.error) throw new Error(result.error);
    if (result.imported.length) {
      clearInterval(inboxTimer);
      inboxTimer = null;
      watchingSince = null;
      lastImport = { names: result.imported, at: Date.now(), into: folderLabel(into), kind };
      await load();   // re-parse and redraw everything, including this section
      if (kind === 'pi_dashboard' && into === PI) {
        // the projects it named are now step 2's checkboxes: move on to it
        // (the section would otherwise tuck itself away now that data exists)
        DashboardTabs.open('imports');
        $('#getdata-section').classList.remove('collapsed');
        const step = $('#getdata-step-2');
        if (step) {
          // a beat later, once the sections above have settled their height
          setTimeout(() => step.scrollIntoView({ behavior: 'smooth', block: 'start' }), 300);
          step.classList.add('just-now');
          setTimeout(() => step.classList.remove('just-now'), 2500);
        }
      }
      return;
    }
  } catch (err) {
    note.remove();
    if (box) {
      box.prepend(el('div', { class: 'hint' }, 'Import failed: ' + (err.message || err)));
    }
  } finally {
    inboxImports--;
  }
  refreshInbox();
}

/* ---------- wiring ---------- */

DashboardTabs.init();
MonthlyReview.init();
watchDashboardUpdates(prepareUpdate);
$('#getdata-btn').addEventListener('click', () => DashboardTabs.open('imports', true));
$('#reload-btn').addEventListener('click', load);
$('#show-closed').addEventListener('change', renderPortfolio);
$('#show-notes').addEventListener('change', () => {
  CFG.ui.showNotes = $('#show-notes').checked;
  save();
  renderFlags();
});
$('#add-person').addEventListener('click', () => {
  CFG.people.push({ id: uid(), name: '', monthlySalary: 0, fringeRate: 0.1, annualFees: 0, source: 'manual' });
  save(); renderPeople();
});

load();
