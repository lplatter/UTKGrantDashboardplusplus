/* Independent grant balances. A surplus never funds another grant's costs. */
'use strict';
const GrantForecast = (() => {
  function project(grants, months, costOn) {
    const byProject = {};
    for (const grant of grants) {
      let balance = grant.opening;
      let outsideWindow = 0;
      let firstGap = null;
      let firstGapReason = null;
      let atEnd = null;
      const balances = [], costs = [], unmet = [];
      for (const month of months) {
        const cost = costOn(grant.id, month);
        const eligible = (!grant.start || month >= grant.start) && month <= grant.end;
        if (eligible) balance -= cost;
        else outsideWindow += Math.max(0, cost);
        const shortfall = Math.max(0, -balance) + outsideWindow;
        if (firstGap === null && shortfall >= .005) {
          firstGap = month;
          firstGapReason = eligible ? 'Balance exhausted' : month > grant.end
            ? 'Planned costs after grant end' : 'Planned costs before grant start';
        }
        if (month === grant.end) atEnd = balance;
        // Expired surpluses leave the projection; deficits and unfunded
        // commitments persist. Preserve initially negative balances too.
        balances.push((eligible ? balance : Math.min(0, balance)) - outsideWindow);
        costs.push(cost);
        unmet.push(shortfall);
      }
      byProject[grant.id] = { ...grant, balances, costs, unmet, firstGap, firstGapReason,
        atEnd: atEnd ?? balance, shortfall: unmet.at(-1) || 0 };
    }
    const rows = Object.values(byProject);
    const gaps = rows.map(r => r.firstGap).filter(Boolean).sort();
    return { months, byProject, firstGap: gaps[0] || null,
      series: months.map((_, i) => rows.reduce((sum, r) => sum + r.balances[i], 0)),
      shortfall: rows.reduce((sum, r) => sum + r.shortfall, 0),
      unusedAtEnd: rows.reduce((sum, r) => sum + Math.max(0, r.atEnd), 0) };
  }
  return { project };
})();
if (typeof module !== 'undefined') module.exports = GrantForecast;
