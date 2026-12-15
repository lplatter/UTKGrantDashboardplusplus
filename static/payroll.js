/* Stable identity helpers. Scenario IDs remain separate from employee IDs. */
const PayrollIdentity = (() => {
  const normalized = (name) => String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
  const key = (person) => person.personKey || (person.id ? 'manual:' + person.id : 'name:' + normalized(person.name));
  const candidates = (name, detected) => detected.filter((p) =>
    [p.name, ...(p.aliases || [])].some((n) => normalized(n) === normalized(name)));
  function match(person, detected) {
    if (person.personKey) return detected.find((p) => key(p) === person.personKey);
    if (person.identityReview || person.source === 'manual') return undefined;
    const found = candidates(person.name, detected);
    return found.length === 1 ? found[0] : undefined;
  }
  function migrate(config, detected) {
    const before = JSON.stringify(config);
    config.hiddenPeople = Array.isArray(config.hiddenPeople) ? config.hiddenPeople : [];
    config.people = Array.isArray(config.people) ? config.people : [];
    config.hiddenPeople = config.hiddenPeople.map((value) => {
      if (detected.some((p) => key(p) === value)) return value;
      const found = candidates(value, detected);
      return found.length === 1 ? key(found[0]) : value;
    });
    const used = new Set(config.people.filter((p) => p.personKey).map(key));
    for (const p of config.people) {
      if (p.personKey || p.source === 'manual') continue;
      const found = candidates(p.name, detected);
      if (found.length === 1 && !used.has(key(found[0]))) {
        p.personKey = key(found[0]);
        used.add(p.personKey);
        delete p.identityReview;
      } else if (p.source === 'payroll' || found.length) {
        p.identityReview = 'Saved settings could not be matched to one payroll identity. Review before using them in a forecast.';
      }
    }
    for (const p of config.people) {
      if (p.personKey && !detected.some((d) => key(d) === p.personKey)) {
        p.identityReview = 'This saved payroll identity is not present in the loaded reports.';
      } else if (p.personKey) delete p.identityReview;
      if (p.personKey && config.hiddenPeople.some((value) => {
        const found = candidates(value, detected);
        return found.length > 1 && found.some((d) => key(d) === p.personKey);
      })) {
        p.identityReview = 'A previously hidden name matches multiple employee IDs. Restore hidden people to review these identities.';
      }
    }
    return before !== JSON.stringify(config);
  }
  function label(person) {
    return person.sharedName && person.employeeId
      ? person.name + ' · ID ' + person.employeeId : person.name;
  }
  return { key, match, migrate, label, candidates };
})();
if (typeof module !== 'undefined') module.exports = PayrollIdentity;
