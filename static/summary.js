/* RPT3 uses the same loopback server. Raw CSV content is sent only there;
   Oracle downloads remain user-initiated browser navigations using SSO. */
let summaryMessage = '';
let summaryTimer = null;
let summaryBusy = false;
let summaryPrincipal = '';

function summaryNote(message) {
  summaryMessage = message;
  const note = document.querySelector('#summary-import-note');
  if (note) note.textContent = message;
}

async function summaryRequest(path, body) {
  const response = await fetch(api(path), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok || result.error) throw new Error(result.error || 'Summary request failed.');
  return result;
}

function summaryResult(result) {
  return `${result.status === 'unchanged' ? 'Already current' : 'Imported'}: `
    + `${result.rowCount} category rows across ${result.projectCount} projects. `
    + (result.ownership === 'project_pi' ? 'Exact project PI matched.'
      : 'Manually supplied cleaned file; ownership cannot be checked from this CSV.');
}

function summaryControls() {
  const saved = DATA.rpt3;
  const principal = el('input', {
    id: 'summary-principal', type: 'text', value: saved?.pi || summaryPrincipal,
    placeholder: 'Exact project PI name', size: 28, readOnly: saved ? true : null,
    oninput: (event) => { summaryPrincipal = event.target.value; },
  });
  const confirm = el('input', { type: 'checkbox', id: 'summary-cleaned-confirm' });
  const file = el('input', {
    id: 'summary-file', type: 'file', accept: '.csv,.tsv,text/csv',
    onchange: async () => {
      if (!file.files.length || summaryBusy) return;
      summaryBusy = true;
      clearTimeout(summaryTimer); summaryTimer = null;
      try {
        const chosen = file.files[0];
        if (chosen.size > 1500000) throw new Error('Summary CSV is too large for manual import. Use the download watcher.');
        summaryNote('Validating the selected summary…');
        const bytes = new Uint8Array(await chosen.arrayBuffer());
        const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le'
          : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8';
        const csv = new TextDecoder(encoding, { fatal: true }).decode(bytes);
        const result = await summaryRequest('/api/summary-import', {
          principal: principal.value, csv, confirmCleaned: confirm.checked,
          modified: chosen.lastModified / 1000,
        });
        summaryNote(summaryResult(result));
        await load();
        document.querySelector('#getdata-section').classList.remove('collapsed');
      } catch (error) {
        summaryNote('Import failed: ' + error.message + ' Your saved summary is unchanged.');
      } finally {
        summaryBusy = false;
        file.value = '';
      }
    },
  });
  const download = el('button', {
    class: 'btn primary', id: 'summary-download',
    onclick: async () => {
      if (summaryBusy) return;
      if (!principal.value.trim()) { summaryNote('Enter the exact project PI name first.'); principal.focus(); return; }
      summaryBusy = true;
      clearTimeout(summaryTimer); summaryTimer = null;
      // Open synchronously on the click so browser popup protection permits it.
      const tab = window.open('about:blank', '_blank');
      if (tab) tab.opener = null;
      try {
        const result = await summaryRequest('/api/summary-refresh', {
          action: 'start', principal: principal.value,
        });
        if (tab) tab.location = result.url;
        else {
          const fallback = document.querySelector('#summary-download-fallback');
          fallback.replaceChildren(el('a', {
            href: result.url, target: '_blank', rel: 'noopener', class: 'btn',
          }, 'Open summary download ↗'));
        }
        summaryNote(result.watching
          ? 'Waiting for a newly completed RPT3 CSV. Sign in to Oracle in the report tab if needed.'
          : result.message);
        if (result.watching) summaryTimer = setTimeout(() => pollSummary(result.ticket), 3000);
      } catch (error) {
        if (tab) tab.close();
        summaryNote('Download could not start: ' + error.message);
      } finally { summaryBusy = false; }
    },
  }, 'Download summary CSV ↗');
  const box = el('div', { class: 'getdata-step summary-import' },
    el('div', { class: 'step-head' }, el('span', { class: 'step-num' }, '1'),
      'Download summary — budgets and spending'),
    el('p', { class: 'hint' }, 'Confirm the project PI for this folder. Log into Oracle first; '
      + 'the download includes Active and Expired contracts. Raw exports are filtered by project PI before saving.'),
    el('label', {}, 'Project PI ', principal),
    el('div', { class: 'getdata-row' }, download),
    el('div', { id: 'summary-download-fallback' }),
    el('p', { class: 'hint' }, 'Already downloaded, or Downloads access is unavailable? Select the CSV here.'),
    el('label', { class: 'check' }, confirm,
      ' This is an already-cleaned CSV containing only this PI’s projects (manual ownership confirmation)'),
    el('label', { class: 'getdata-row' }, 'Choose summary CSV ', file),
    el('p', { id: 'summary-import-note', class: 'hint', role: 'status', 'aria-live': 'polite' }, summaryMessage));
  if (saved) {
    box.append(el('p', { class: 'have-note' },
      `${saved.selected ? 'Using RPT3' : 'Using FDI fallback'} · ${saved.rowCount} rows · ${saved.projectCount} projects · `
      + (saved.runDate ? `report run ${saved.runDate}` : 'report run date unavailable')
      + (saved.ownership === 'user_supplied_cleaned' ? ' · manually supplied cleaned baseline' : ' · exact project PI matched')));
    box.append(el('button', {
      class: 'btn', id: 'summary-source-toggle', onclick: async () => {
        if (summaryBusy) return;
        summaryBusy = true;
        try {
          clearTimeout(summaryTimer); summaryTimer = null;
          await summaryRequest('/api/summary-source', { source: saved.selected ? 'fdi' : 'rpt3' });
          await load();
        } catch (error) { summaryNote(error.message); }
        finally { summaryBusy = false; }
      },
    }, saved.selected ? 'Use FDI fallback' : 'Use saved RPT3 summary'));
  }
  return box;
}

async function pollSummary(ticket) {
  summaryTimer = null;
  if (summaryBusy) { summaryTimer = setTimeout(() => pollSummary(ticket), 3000); return; }
  summaryBusy = true;
  try {
    const result = await summaryRequest('/api/summary-refresh', { action: 'poll', ticket });
    if (result.status === 'waiting') {
      summaryTimer = setTimeout(() => pollSummary(ticket), 3000);
    } else {
      summaryNote(summaryResult(result));
      await load();
      document.querySelector('#getdata-section').classList.remove('collapsed');
    }
  } catch (error) {
    summaryNote('Refresh stopped: ' + error.message + ' Your saved summary is unchanged.');
  } finally { summaryBusy = false; }
}
