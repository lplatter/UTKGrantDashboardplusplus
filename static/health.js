/* Export recency and accounting coverage are independent of posting activity. */
'use strict';
const GrantHealth = (() => {
  const MAX_AGE_DAYS = 30;
  const day = value => {
    const date = String(value || '').slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) ? date : null;
  };
  const age = (value, today) => day(value) && day(today)
    ? Math.round((Date.parse(day(today)) - Date.parse(day(value))) / 86400000) : null;
  function recency(value, today) {
    const days = age(value, today);
    return { age: days, status: days === null ? 'Date unknown' : days < 0 ? 'Check report date'
      : days > MAX_AGE_DAYS ? 'Refresh needed' : 'Recent' };
  }
  function freshness(data) {
    const projects = data.projects.filter(p => p.inDashboard);
    const [year, month] = data.today.slice(0, 7).split('-').map(Number);
    const through = new Date(Date.UTC(year, month - 1, 0)).toISOString().slice(0, 10);
    const summary = { name: data.rpt3?.selected ? 'RPT3 summary' : 'FDI summary',
      runDate: data.rpt3?.selected ? data.rpt3.runDate : null,
      importedAt: data.rpt3?.selected ? data.rpt3.importedAt : null };
    Object.assign(summary, recency(summary.runDate, data.today));
    if (!projects.length) summary.status = 'Not loaded';
    const details = projects.map(p => {
      const sources = p.detailSources || [];
      const covering = sources.filter(s => (s.windows || []).some(([a, b]) => a <= through && b >= through));
      const valid = covering.filter(s => day(s.runDate) && age(s.runDate, data.today) >= 0)
        .sort((a, b) => b.runDate.localeCompare(a.runDate));
      const source = valid[0];
      const runDates = sources.map(s => s.runDate).filter(Boolean).sort();
      const modified = sources.map(s => s.modified).filter(Boolean).sort().at(-1) || null;
      const record = { project: p.id, name: p.shortName, ...recency(source?.runDate, data.today),
        runDate: source?.runDate || null, latestExport: runDates.at(-1) || null,
        modified, window: p.detailWindow, latestCharge: p.latestCharge, sources };
      if (!p.hasDetail) record.status = 'Not loaded';
      else if (!p.detailWindow || p.detailWindow[1] < through || (sources.length && !covering.length)) record.status = 'Coverage behind';
      else if (source && day(source.runDate) < through) record.status = 'Coverage behind';
      else if ((p.detailGaps || []).length) record.status = 'Coverage gaps';
      else if (covering.some(s => age(s.runDate, data.today) < 0)) record.status = 'Check report date';
      return record;
    });
    return { summary, details, through, maxAgeDays: MAX_AGE_DAYS };
  }
  return { freshness, age, recency };
})();
if (typeof module !== 'undefined') module.exports = GrantHealth;
