"""Optional, project-scoped budget baselines. No spreadsheet code is executed."""
from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from io import BytesIO
import hashlib
import json
import os
from pathlib import Path
import posixpath
import re
import tempfile
import threading
import xml.etree.ElementTree as ET
from zipfile import ZipFile, BadZipFile

import payroll
import spn_reports

FILE = '.budget-plans.json'
MAX_BYTES = 8 * 1024 * 1024
_LOCK = threading.Lock()
SALARY, FRINGE, OTHER, INDIRECT = 'Salaries & Wages', 'Fringe Benefits', 'Other Direct Costs', 'Indirect Costs'
LINES = {38: SALARY, 62: FRINGE, 71: 'Equipment', 75: 'Travel',
         77: 'Participant Support Costs', 80: 'Materials & Supplies', 95: OTHER, 102: INDIRECT}
DETAIL = {'graSalary': 30, 'insurance': 61, 'tuition': 91, 'fees': 93}
CENT = Decimal('.01')


def category(label):
    return re.sub(r'^\d+\.\s*', '', label.strip()) or 'Uncategorized'


def periods(start, end, annual=True):
    if not annual or not start or not end:
        return [(start, end)]
    first, last = date.fromisoformat(start), date.fromisoformat(end)
    if last < first or last.year - first.year > 100:
        raise ValueError('Check the project dates.')
    result = []
    current = first
    while current <= last:
        year = first.year + len(result) + 1
        try:
            following = first.replace(year=year)
        except ValueError:  # February 29
            following = date(year, 3, 1)
        finish = min(last, following - timedelta(days=1))
        result.append((current.isoformat(), finish.isoformat()))
        current = following
    return result


def _number(value, name, digits=2):
    try:
        n = Decimal(str(value))
        if not n.is_finite() or abs(n) >= 10**12 or n != n.quantize(Decimal(1).scaleb(-digits)):
            raise ValueError
        return n
    except (ValueError, InvalidOperation):
        raise ValueError(f'Check {name}. Enter a finite number with up to {digits} decimal places.') from None


def _sheet(raw):
    if not 0 < len(raw) <= MAX_BYTES:
        raise ValueError('Choose an Excel workbook up to 8 MB.')
    with ZipFile(BytesIO(raw)) as book:
        def xml(name):
            with book.open(name) as stream:
                data = stream.read(MAX_BYTES + 1)
            if len(data) > MAX_BYTES or b'<!DOCTYPE' in data.upper() or b'\0' in data:
                raise ValueError('Unsupported or oversized workbook XML.')
            return ET.fromstring(data)

        workbook = xml('xl/workbook.xml')
        props = workbook.find('{*}workbookPr')
        if props is not None and props.get('date1904') in ('1', 'true'):
            raise ValueError('This template requires standard Excel 1900 dates.')
        sheet = next((s for s in workbook.iterfind('.//{*}sheet') if s.get('name', '').strip() == 'UTK Budget'), None)
        if sheet is None:
            raise ValueError('Expected a UTK Budget worksheet. You can enter this plan manually.')
        rid = sheet.get('{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id')
        targets = [r.get('Target', '') for r in xml('xl/_rels/workbook.xml.rels')
                   if rid and r.get('Id') == rid and r.get('TargetMode') != 'External']
        if len(targets) != 1:
            raise ValueError('Cannot locate the UTK Budget worksheet.')
        name = posixpath.normpath(posixpath.join('xl', targets[0])).lstrip('/')
        if not re.fullmatch(r'xl/worksheets/[^/]+\.xml', name):
            raise ValueError('Unsupported worksheet location.')
        strings = []
        if 'xl/sharedStrings.xml' in book.namelist():
            strings = [''.join(t.text or '' for t in item.iterfind('.//{*}t'))
                       for item in xml('xl/sharedStrings.xml')]
        values = {}
        for cell in xml(name).iterfind('.//{*}c'):
            key = cell.get('r')
            value = cell.findtext('{*}v')
            if cell.get('t') == 's':
                value = strings[int(value)]
            elif cell.get('t') == 'inlineStr':
                value = ''.join(t.text or '' for t in cell.iterfind('.//{*}t'))
            if value is not None:
                values[key] = value
            elif cell.find('{*}f') is not None:
                values[key] = None
        return values


def from_xlsx(raw, project):
    """Read cached UTK template results, checking the layout and control totals."""
    try:
        cells = _sheet(raw)
    except (ET.ParseError, KeyError, BadZipFile, IndexError, TypeError, RuntimeError, OSError):
        raise ValueError('Cannot read this XLSX. Open the UTK budget in Excel, recalculate and save it.') from None
    for ref, label in {'B38': 'Total Salaries', 'B62': 'Total Fringe', 'B71': 'Total Equipment',
                       'B75': 'Total Travel', 'B77': 'Participant Support', 'B80': 'Supplies',
                       'B95': 'Total Other Direct', 'B97': 'Total Direct', 'B102': 'F&A Costs',
                       'B103': 'Total Costs', 'B91': 'Tuition', 'B92': 'Differential Tuition',
                       'B93': 'Mandatory Fees', 'B30': 'GRA', 'B60': 'GRA Health Insurance'}.items():
        if not (cells.get(ref) or '').strip().lower().startswith(label.lower()):
            raise ValueError(f'Unexpected UTK layout at {ref}. Use manual entry for this template.')

    def num(ref, required=False):
        v = cells.get(ref, None if required else '0')
        if v in (None, ''):
            raise ValueError(f'Missing result at {ref}. Recalculate and save in Excel first.')
        # Excel may serialize a rounded decimal with extra binary precision.
        try:
            return _number(round(float(v), 8), ref, 8)
        except ValueError:
            raise ValueError(f'Invalid result at {ref}. Recalculate and save in Excel first.') from None

    for ref, field in [('D5', 'start'), ('I5', 'end')]:
        serial = num(ref, True)
        if not 1 <= serial < 2900000 or serial != int(serial):
            raise ValueError('Invalid workbook project date.')
        actual = (date(1899, 12, 30) + timedelta(days=int(serial))).isoformat()
        if actual != project[field]:
            raise ValueError(f'Workbook {field} {actual} differs from this grant ({project[field]}). Check the grant or enter manually.')
    spans = periods(project['start'], project['end'])
    if len(spans) > 5:
        raise ValueError('This UTK template supports up to five years. Use manual entry.')
    years = []
    for i, (start, end) in enumerate(spans):
        col, driver = 'LMNOP'[i], 'FGHIJ'[i]
        amounts = {name: num(col + str(row), True) for row, name in LINES.items()}
        amounts[OTHER] -= amounts['Materials & Supplies']  # UTK row 95 includes row 80
        total = sum(amounts.values())
        if total != num(col+'103', True) or total - amounts[INDIRECT] != num(col+'97', True):
            raise ValueError(f'Year {i+1} does not reconcile. Recalculate the workbook before importing.')
        detail = {k: float(num(col+str(row))) for k, row in DETAIL.items()}
        detail['tuition'] = float(num(col+'91') + num(col+'92'))
        detail['graSalary'] = float(sum(num(col+str(row)) for row in range(30, 34)))
        detail['months'] = round(float(sum(num('E'+str(row))*num(driver+str(row)) for row in range(30, 34))), 5)
        detail['fa'] = float(num(col+'101', True))
        years.append(dict(start=start, end=end, amounts={k: float(v) for k,v in amounts.items() if v}, detail=detail))
    for row, label in LINES.items():
        if sum(num(col+str(row)) for col in 'LMNOP'[:len(spans)]) != num('Q'+str(row), True):
            raise ValueError(f'Workbook total for {label} does not match its project years.')
    if sum(num(col+'103') for col in 'LMNOP'[:len(spans)]) != num('Q103', True):
        raise ValueError('The annual budgets do not match the workbook total.')
    rates = {label: float(num(ref, True)) for label, ref in
             [('salary','D6'), ('insurance','D8'), ('tuition','D9')]}
    return validate(dict(source='UTK Budget', years=years, rates=rates), project)


def validate(plan, project):
    if not isinstance(plan, dict) or plan.get('source') not in ('Manual','UTK Budget'):
        raise ValueError('Choose manual entry or a UTK workbook.')
    years = plan.get('years')
    if not isinstance(years, list) or not years:
        raise ValueError('Enter at least one period.')
    imported = plan['source'] == 'UTK Budget'
    expected = periods(project['start'], project['end'], imported or len(years) > 1)
    if len(years) != len(expected):
        raise ValueError('The number of years differs from the project dates.')
    result = dict(source=plan['source'], years=[])
    if imported:
        if not isinstance(plan.get('rates'), dict) or not {'salary','insurance','tuition'} <= plan['rates'].keys():
            raise ValueError('Missing workbook rates.')
        result['rates'] = {k: float(_number(plan['rates'][k], k, 8)) for k in ('salary','insurance','tuition')}
    for period, (start, end) in zip(years, expected):
        if not isinstance(period, dict) or (period.get('start'), period.get('end')) != (start,end):
            raise ValueError('Check the selected grant and dates before saving.')
        amounts = period.get('amounts')
        if not isinstance(amounts, dict) or len(amounts) > 100:
            raise ValueError('Check the budget categories.')
        clean = {}
        for label, value in amounts.items():
            if not isinstance(label, str) or not label.strip() or len(label)>120:
                raise ValueError('Enter a valid budget category.')
            name = category(label)
            if name in clean or name in ('__proto__', 'constructor', 'prototype'):
                raise ValueError('Use distinct budget categories.')
            clean[name] = float(_number(value, name))
        item = dict(start=start, end=end, amounts=clean)
        if imported:
            if not isinstance(period.get('detail'), dict) or not {*DETAIL,'months','fa'} <= period['detail'].keys():
                raise ValueError('Missing workbook detail.')
            item['detail'] = {k: float(_number(period['detail'][k], k, 8)) for k in (*DETAIL,'months','fa')}
        result['years'].append(item)
    if sum(sum(y['amounts'].values()) for y in result['years']) <= 0:
        raise ValueError('The plan total must be positive.')
    return result


def _read(folder):
    path = Path(folder) / FILE
    if not path.exists():
        return {}
    data = json.loads(path.read_text(encoding='utf-8'))
    if not isinstance(data, dict) or data.get('version') != 1 or not isinstance(data.get('plans'), dict):
        raise ValueError('Check the local budget plans file.')
    # Validate the saved dates independently so an Oracle extension leaves
    # the original budget years intact.
    for plan in data['plans'].values():
        years = plan['years']
        validate(plan, dict(start=years[0]['start'], end=years[-1]['end']))
    return data['plans']


def revision(plan):
    return hashlib.sha256(json.dumps(plan, sort_keys=True).encode()).hexdigest() if plan else ''


def save(folder, project, body):
    """Replace only this grant, rejecting stale edits from another tab."""
    with _LOCK:
        plans = _read(folder)
        pid = project['id']
        if body.get('revision') != revision(plans.get(pid)):
            raise ValueError('This plan has changed. Reread local files before editing.')
        if body.get('remove') is True:
            plans.pop(pid, None)
        else:
            plans[pid] = validate(body.get('plan'), project)
        with tempfile.NamedTemporaryFile('w', dir=folder, prefix=FILE, encoding='utf-8', delete=False) as f:
            try:
                json.dump(dict(version=1, plans=plans), f, allow_nan=False)
                f.flush()
                os.fsync(f.fileno())
                f.close()
                os.replace(f.name, Path(folder) / FILE)
            finally:
                Path(f.name).unlink(missing_ok=True)
        return plans.get(pid)


def project_for(entry, pid):
    for p in entry['payload']['projects']:
        if p['inDashboard'] and p['id'] == pid:
            return p
    raise ValueError('Select a grant in the current workspace.')


def _actuals(rows, start, end, spans, today):
    """Yearly expenses follow the ledger. Paid student-months follow expenditure dates."""
    end_date = min(end or today, today)
    through = max((min(b, end_date) for a, b in spans if a <= end_date and b >= (start or '')), default=None)
    complete = bool(start and start <= end_date and through and
                    any(a <= start <= through <= b for a, b in spans))
    if end and end < today and through != end:
        complete = False
    values, detail, months = defaultdict(Decimal), defaultdict(Decimal), defaultdict(Decimal)
    undated = unidentified = 0
    for t in rows:
        amount = payroll.money(t)
        gra = t['chargeKind'] == 'salary' and re.search(r'\b(GTA|GA|GRA)\b|graduate assistant',t['type'],re.I)
        incurred, posted = t.get('date'), t.get('accountingDate')
        if gra and incurred and (start or '') <= incurred <= end_date:
            if t['identityStatus'] == 'employee_id':
                months[t['personKey'],incurred[:7]] += amount
            else:
                unidentified += 1
        if not posted:
            undated += 1
            continue
        if not (start or '') <= posted <= end_date:
            continue
        if not through or posted > through:
            complete = False
        values[category(t['category'])] += amount
        if gra:
            detail['graSalary'] += amount
        if t['chargeKind'] in ('fees','tuition'):
            detail[t['chargeKind']] += amount
        elif re.search(r'\b(?:GRA|graduate|student)\b.*\bhealth insurance\b', t['type'], re.I):
            detail['insurance'] += amount
    def rounded(items):
        return {k: float(v.quantize(CENT, rounding=ROUND_HALF_UP)) for k,v in items.items()}
    return dict(through=through, complete=complete and not undated, undated=undated, unidentified=unidentified,
                amounts=rounded(values), detail=rounded(detail), months=sum(v > 0 for v in months.values()))


def comparison(entry, project, plan):
    if not plan:
        return None
    today = entry['payload']['today']
    rows = [t for t in entry['transactions'] if t['project'] == project['id']]
    spans = spn_reports.merge_windows((a, min(b,s['runDate'][:10]))
        for s in project['detailSources'] if s.get('runDate') and s['runDate'][:10] <= today
        for a,b in s['windows'])
    start, end = plan['years'][0]['start'], plan['years'][-1]['end']
    periods_data = [_actuals(rows, year['start'], year['end'], spans, today) for year in plan['years']]
    whole = _actuals(rows, start, end, spans, today)
    # Forecast models the entire current month. Reverse that month's
    # expenditure-dated detail before adding modeled costs, just as Forecast does.
    current, weights = defaultdict(Decimal), defaultdict(Decimal)
    month = today[:7]
    cutoff = str(int(month[:4])-1)+month[4:]
    for t in rows:
        m = (t.get('date') or '')[:7]
        cat = category(t['category'])
        if m == month:
            current[cat] += payroll.money(t)
        if cutoff <= m < month and t['kind'] != 'labor' and cat != INDIRECT and not re.search('fee|tuition',t['type'],re.I):
            weights[cat] += payroll.money(t)
    return dict(plan=plan, revision=revision(plan), actuals=periods_data, whole=whole,
                current={k:float(v) for k,v in current.items()},
                weights={k:float(v) for k,v in weights.items() if v>0})


def view(folder, entry):
    plans = _read(folder)
    return {p['id']:comparison(entry, p, plans[p['id']]) for p in entry['payload']['projects']
            if p['inDashboard'] and p['id'] in plans}
