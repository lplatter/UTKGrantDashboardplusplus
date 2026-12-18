"""Employee identity and decimal payroll reconciliation for local reports."""
from collections import defaultdict
from decimal import Decimal, ROUND_HALF_UP


def normalize(value):
    return ' '.join((value or '').split()).casefold()


def kind(transaction):
    category = normalize(transaction.get('category'))
    expense_type = normalize(transaction.get('type'))
    if 'fringe' in category:
        return 'fringe'
    if 'salar' in category or 'wages' in category:
        return 'salary'
    # Older exports may lack category labels. Do not treat insurance or
    # retirement as salary merely because it occurs on the labor side.
    if not category:
        if 'fringe' in expense_type:
            return 'fringe'
        if 'salar' in expense_type or 'pay' in expense_type or 'extra service' in expense_type:
            return 'salary'
    return None


def charge_kind(t):
    """Keep the same salary and fringe classification as payroll reconciliation."""
    if t['kind'] == 'labor':
        return kind(t) or 'labor'
    expense = normalize(t.get('type')) or normalize(t.get('category'))
    if 'tuition' in expense:
        return 'tuition'
    if 'student fee' in expense:
        return 'fees'
    return 'expense'


def identify(transactions):
    people, names_to_ids = {}, defaultdict(set)
    for t in transactions:
        employee = (t.get('personId') or '').strip()
        aliases = set(t.get('personAliases', [])) | {t.get('person', '')}
        if employee:
            for name in aliases:
                if normalize(name):
                    names_to_ids[normalize(name)].add(employee)
    result = []
    for original in transactions:
        t = dict(original)
        employee = (t.get('personId') or '').strip()
        name = (t.get('person') or '').strip()
        key = 'employee:' + employee if employee else 'name:' + normalize(name) if name else None
        status = ('employee_id' if employee else 'ambiguous_name'
                  if len(names_to_ids[normalize(name)]) > 1 else 'name_only' if name else 'unidentified')
        t.update(personKey=key, identityStatus=status, chargeKind=charge_kind(t))
        result.append(t)
        if key:
            p = people.setdefault(key, dict(personKey=key, employeeId=employee or None,
                                           identityStatus=status, aliases=set(), latest=('', '')))
            p['aliases'].update(n for n in t.get('personAliases', []) if n)
            if name:
                p['aliases'].add(name)
                p['latest'] = max(p['latest'], (t.get('date') or '', name))
    for p in people.values():
        p['name'] = p.pop('latest')[1] or 'Employee ' + p['employeeId']
        p['aliases'] = sorted(p['aliases'])
        p['sharedName'] = any(len(names_to_ids[normalize(n)]) > 1 for n in p['aliases'])
    return result, people


def money(t):
    return Decimal(t.get('amountExact', str(t['amount'])))


def employee_costs(transactions, identities, rates):
    """Allocate posted cents once, then regroup them by expenditure month."""
    def view():
        return {'rows': [], 'unassigned': 0, 'undated': 0}

    def cents(value):
        return value.quantize(Decimal('.01'), rounding=ROUND_HALF_UP)

    results = {pid: dict(view(), incurred=view()) for pid in rates}
    batches = defaultdict(lambda: defaultdict(lambda: defaultdict(Decimal)))
    for t in transactions:
        pid, category = t['project'], t['chargeKind']
        if pid not in rates or category not in ('salary', 'fringe', 'fees', 'tuition'):
            continue
        result = results[pid]
        if t['identityStatus'] != 'employee_id':
            result['unassigned'] += 1
            result['incurred']['unassigned'] += 1
            continue
        posted = (t.get('accountingDate') or '')[:7]
        incurred = (t.get('date') or '')[:7]
        if not posted:
            result['undated'] += 1
        if not incurred:
            result['incurred']['undated'] += 1
        batches[pid, t['personKey'], posted][incurred][category] += money(t)

    grouped = defaultdict(lambda: defaultdict(Decimal))
    timing = defaultdict(list)
    valid_rates = {pid: r if r is not None and 0 <= r <= 1 else None for pid, r in rates.items()}
    for (pid, key, posted), months in batches.items():
        rate = valid_rates[pid]
        running = defaultdict(Decimal)
        # RPT007 may contain fractional cents. Take differences of rounded
        # cumulative amounts, leaving any residual cent in the current month.
        for incurred in sorted(months, key=lambda m: (m == posted, m)):
            amounts = months[incurred]
            if rate is not None:
                amounts['overhead'] = (amounts.get('salary', 0) + amounts.get('fringe', 0)) * Decimal(str(rate))
            for category, value in amounts.items():
                before = running[category]
                running[category] += value
                amount = cents(running[category]) - cents(before)
                for by_date, month, other in ((False, posted, incurred), (True, incurred, posted)):
                    if not month:
                        continue
                    group = pid, key, by_date, month
                    grouped[group][category] += amount
                    if month != other and amount and category != 'overhead':
                        timing[group].append(dict(category=category, month=other, amount=float(amount)))

    for group, costs in sorted(grouped.items()):
        pid, key, by_date, month = group
        person = identities[key]
        rate = valid_rates[pid]
        base = costs['salary'] + costs['fringe']
        overhead = costs['overhead'] if rate is not None or not base else None
        target = results[pid]['incurred'] if by_date else results[pid]
        target['rows'].append(dict(
            project=pid, personKey=key, name=person['name'], employeeId=person['employeeId'],
            month=month, salary=float(costs['salary']), fringe=float(costs['fringe']),
            timing=sorted(timing[group], key=lambda t: (t['month'], t['category'])),
            rate=rate, overhead=float(overhead) if overhead is not None else None,
            payrollCost=float(base + overhead) if overhead is not None else None,
            tuition=float(costs['tuition']) if 'tuition' in costs else None,
            fees=float(costs['fees']) if 'fees' in costs else None))
    return results


def posted_costs(transactions):
    """Posted employee costs only; grant-level indirect/unidentified costs stay separate."""
    result = {}
    for t in transactions:
        if t.get('identityStatus') != 'employee_id' or not t.get('date'):
            continue
        category = kind(t) if t['kind'] == 'labor' else (
            'fees' if 'fee' in normalize(t.get('type')) or 'tuition' in normalize(t.get('type')) else None)
        if category is None:
            continue
        months = result.setdefault(t['personKey'], {}).setdefault(t['project'], {})
        bucket = months.setdefault(t['date'][:7], dict(salary=Decimal(0), fringe=Decimal(0), fees=Decimal(0)))
        bucket[category] += money(t)
    return {person: {project: {month: dict(
        **{k: float(v) for k, v in amounts.items()}, total=float(sum(amounts.values())))
        for month, amounts in months.items()} for project, months in projects.items()}
        for person, projects in result.items()}


def reconcile(transactions, projects, summary_rows, identities, recent_from):
    """Compare loaded history to summary categories; never assert period equivalence."""
    grouped = defaultdict(list)
    for t in transactions:
        if t['kind'] == 'labor':
            grouped[t['project']].append(t)
    out = []
    for project in projects:
        pid = project['id']
        rows = grouped[pid]
        by_person = {}
        totals = {'salary': Decimal(0), 'fringe': Decimal(0)}
        unidentified = dict(totals)
        recent_unidentified = 0
        unknown_category = 0
        for t in rows:
            category = kind(t)
            if category is None:
                unknown_category += 1
                continue
            amount = money(t)
            totals[category] += amount
            verified = t['identityStatus'] == 'employee_id'
            if not verified:
                unidentified[category] += amount
                if category == 'salary' and (not t.get('date') or t['date'] >= recent_from) and amount:
                    recent_unidentified += 1
            key = t.get('personKey')
            p = by_person.setdefault(key, dict(
                **(identities[key] if key else dict(name='Unidentified historical charges',
                   personKey=None, employeeId=None, identityStatus='unidentified', aliases=[], sharedName=False)),
                salary=Decimal(0), fringe=Decimal(0), salaryRows=0, fringeRows=0,
                credits=Decimal(0), dates=set(), sources=set(), monthly={}))
            p[category] += amount
            p[category + 'Rows'] += 1
            if amount < 0:
                p['credits'] += amount
            if t.get('date'):
                p['dates'].add(t['date'])
                month = t['date'][:7]
                m = p['monthly'].setdefault(month, {'salary': Decimal(0), 'fringe': Decimal(0)})
                m[category] += amount
            if t.get('source'):
                p['sources'].add(t['source'])
        comparisons = {}
        for category in totals:
            matching = [r for r in summary_rows.get(pid, [])
                        if kind({'category': r['category']}) == category]
            expected = sum((Decimal(str(r['spent'])) for r in matching), Decimal(0)) if matching else None
            diff = totals[category] - expected if expected is not None and project['hasDetail'] else None
            comparisons[category] = dict(detail=float(totals[category]) if project['hasDetail'] else None,
                summary=float(expected) if expected is not None else None,
                difference=float(diff) if diff is not None else None,
                differenceExact=str(diff) if diff is not None else None,
                status='unavailable' if diff is None else 'match' if abs(diff) < Decimal('.005') else 'difference',
                unidentified=float(unidentified[category]))
        people = []
        for p in by_person.values():
            dates = p.pop('dates')
            p.update(firstDate=min(dates) if dates else None, lastDate=max(dates) if dates else None,
                     sources=sorted(p['sources']))
            for field in ('salary', 'fringe', 'credits'):
                p[field] = float(p[field])
            p['monthly'] = {m: {k: float(v) for k, v in amounts.items()} for m, amounts in sorted(p['monthly'].items())}
            people.append(p)
        project['unattributedRecentSalaryRows'] = recent_unidentified
        out.append(dict(project=pid, name=project['shortName'], hasDetail=project['hasDetail'],
                        window=project['detailWindow'], gaps=project['detailGaps'],
                        latestCharge=project['latestCharge'], comparisons=comparisons,
                        unclassifiedLaborRows=unknown_category,
                        people=sorted(people, key=lambda p: (p['identityStatus'] != 'employee_id', p['name']))))
    return out
