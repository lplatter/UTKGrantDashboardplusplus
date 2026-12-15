/* Shared by the interface and Node-based tests; no browser or data side effects. */
const GrantEvidence = (() => {
  function assess(projects, today) {
    const current = today.slice(0, 7);
    const [year, month] = current.split('-').map(Number);
    const through = new Date(Date.UTC(year, month - 1, 0)).toISOString().slice(0, 10);
    const from = new Date(Date.UTC(year, month - 13, 1)).toISOString().slice(0, 10);
    const missing = projects.filter((p) => !p.hasDetail);
    const noHistory = projects.filter((p) => p.hasDetail
      && !Object.keys(p.monthlyParts || {}).some((m) => m < current));
    const stale = projects.filter((p) => p.hasDetail
      && (!p.detailWindow || p.detailWindow[1] < through));
    const gaps = projects.filter((p) => (p.detailGaps || [])
      .some(([start, end]) => start <= through && end >= from));
    const unmatchedPayroll = projects.filter((p) => p.unattributedRecentSalaryRows > 0
      || (!(p.personnel || []).length && Object.values(p.monthlyParts || {}).some((parts) =>
        Math.abs(parts.personnel || 0) > 1 || Math.abs(parts.fac || 0) > 1)));
    const ready = projects.length > 0 && !missing.length && !noHistory.length
      && !stale.length && !gaps.length && !unmatchedPayroll.length;
    const averages = projects.map((p) => p.burn?.linear);
    const lifetimeAverage = averages.length && averages.every((v) => Number.isFinite(v))
      ? averages.reduce((sum, value) => sum + value, 0) : null;
    return { ready, missing, noHistory, stale, gaps, unmatchedPayroll, through, lifetimeAverage,
      payrollLabel: missing.length === projects.length ? 'Payroll data not loaded'
        : missing.length ? 'Payroll coverage incomplete'
        : stale.length || gaps.length || unmatchedPayroll.length ? 'Payroll coverage needs review'
        : 'Payroll history loaded' };
  }

  function visibleProjects(projects, showClosed, active) {
    // Scenario membership must never determine whether a grant can be inspected.
    return projects.filter((p) => p.inDashboard
      && (showClosed || active(p) || p.status === 'Unknown'));
  }

  return { assess, visibleProjects };
})();

if (typeof module !== 'undefined') module.exports = GrantEvidence;
