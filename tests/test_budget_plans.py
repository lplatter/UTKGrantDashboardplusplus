"""Synthetic UTK budgets and ledger rows, with no private workbooks or exports."""
from datetime import date
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from xml.sax.saxutils import escape
from zipfile import ZipFile

import budget_plans as bp


def workbook(**changes):
    cells = {'B38': 'Total Salaries', 'B62': 'Total Fringe', 'B71': 'Total Equipment',
             'B75': 'Total Travel', 'B77': 'Participant Support', 'B80': 'Supplies',
             'B95': 'Total Other Direct', 'B97': 'Total Direct', 'B102': 'F&A Costs',
             'B103': 'Total Costs', 'B91': 'Tuition', 'B92': 'Differential Tuition',
             'B93': 'Mandatory Fees', 'B30': 'GRA', 'B60': 'GRA Health Insurance',
             'D5': (date(2024, 8, 1) - date(1899, 12, 30)).days,
             'I5': (date(2026, 7, 31) - date(1899, 12, 30)).days,
             'D6': .02, 'D8': .05, 'D9': .03, 'E30': 1, 'F30': 6, 'G30': 8}
    for col, salary in [('L', 200), ('M', 300)]:
        for row, amount in {30: salary, 38: salary, 61: 10, 62: 30, 71: 0, 75: 10,
                            77: 0, 80: 20, 91: 35, 92: 5, 93: 5, 95: 65, 97: salary + 105,
                            101: .1, 102: 25, 103: salary + 130}.items():
            cells[col + str(row)] = amount
    for row in (38, 62, 71, 75, 77, 80, 95, 102, 103):
        cells[f'Q{row}'] = cells[f'L{row}'] + cells[f'M{row}']
    cells.update(changes)
    stream = BytesIO()
    with ZipFile(stream, 'w') as z:
        z.writestr('xl/workbook.xml', '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
                   '<sheets><sheet name="UTK Budget" r:id="r2"/></sheets></workbook>')
        z.writestr('xl/_rels/workbook.xml.rels',
                   '<Relationships><Relationship Id="r2" Target="worksheets/sheet2.xml"/></Relationships>')
        xml = []
        for key, value in cells.items():
            if isinstance(value, str):
                xml.append(f'<c r="{key}" t="inlineStr"><is><t>{escape(value)}</t></is></c>')
            elif value is None:
                xml.append(f'<c r="{key}"><f>SUM(A1:A4)</f></c>')
            else:
                xml.append(f'<c r="{key}"><v>{value}</v></c>')
        z.writestr('xl/worksheets/sheet2.xml', '<worksheet><sheetData>' + ''.join(xml) + '</sheetData></worksheet>')
    return stream.getvalue()


def charge(amount, posted, incurred='2025-07-05', kind='salary', category='01. Salaries & Wages'):
    return dict(project='G', chargeKind=kind, type='GRA' if kind == 'salary' else kind,
                kind='labor' if kind == 'salary' else 'other', amount=amount, category=category,
                accountingDate=posted, date=incurred, personKey='employee:1', identityStatus='employee_id')


class BudgetPlans(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        self.project = dict(id='G', start='2024-08-01', end='2026-07-31', inDashboard=True,
                            detailSources=[dict(windows=[('2024-08-01','2026-07-31')], runDate='2025-09-20')])
        self.other = dict(self.project, id='H')
        self.entry = dict(payload=dict(projects=[self.project, self.other], today='2025-09-22'), transactions=[])
        self.plan = dict(source='Manual', years=[dict(start='2024-08-01', end='2026-07-31',
                                                    amounts={'Travel': 58.32})])

    def test_template_reconciles_and_separates_supplies(self):
        plan = bp.from_xlsx(workbook(), self.project)
        first, second = plan['years']
        self.assertEqual(first['end'], '2025-07-31')
        self.assertEqual(second['start'], '2025-08-01')
        self.assertEqual(first['amounts']['Other Direct Costs'], 45)
        self.assertEqual(first['amounts']['Materials & Supplies'], 20)
        self.assertEqual([sum(y['amounts'].values()) for y in plan['years']], [330, 430])
        self.assertEqual(second['detail'], dict(graSalary=300, tuition=40, fees=5, insurance=10, months=8, fa=.1))
        self.assertEqual(list(self.folder.iterdir()), [])

    def test_rejects_mismatch_layout_missing_results_and_inconsistent_totals(self):
        for overrides in [dict(D5=40000), dict(B38='Wrong'), dict(L38=None), dict(M103=400),
                          dict(Q95=0), dict(Q103=900), dict(L97=0), dict(M80='#REF!')]:
            with self.subTest(overrides=overrides), self.assertRaises(ValueError):
                bp.from_xlsx(workbook(**overrides), self.project)
        with self.assertRaises(ValueError):
            bp.from_xlsx(b'Not an XLSX', self.project)

    def test_plans_are_optional_scoped_and_protected_against_stale_writes(self):
        self.assertEqual(bp.view(self.folder, self.entry), {})
        self.assertFalse((self.folder / bp.FILE).exists())
        first = bp.save(self.folder, self.project, dict(plan=self.plan, revision=''))
        second = bp.from_xlsx(workbook(), self.other)
        bp.save(self.folder, self.other, dict(plan=second, revision=''))
        self.assertEqual(bp.view(self.folder, self.entry)['H']['plan'], second)
        with self.assertRaisesRegex(ValueError, 'changed'):
            bp.save(self.folder, self.project, dict(remove=True, revision=''))
        with TemporaryDirectory() as other_workspace:
            self.assertEqual(bp.view(other_workspace, self.entry), {})
        self.project['end'] = '2027-07-31'
        self.assertEqual(bp.view(self.folder, self.entry)['G']['plan'], first)
        bp.save(self.folder, self.project, dict(remove=True, revision=bp.revision(first)))
        self.assertEqual(list(bp.view(self.folder, self.entry)), ['H'])
        self.other['inDashboard'] = False
        self.assertEqual(bp.view(self.folder, self.entry), {})
        with self.assertRaises(ValueError):
            bp.project_for(self.entry, 'H')

    def test_bad_edits_preserve_saved_plan(self):
        bp.save(self.folder, self.project, dict(plan=self.plan, revision=''))
        for value in (float('nan'), .001, 0, 'invalid'):
            bad = dict(self.plan, years=[dict(self.plan['years'][0], amounts={'Travel': value})])
            with self.assertRaises(ValueError):
                bp.save(self.folder, self.project, dict(plan=bad, revision=bp.revision(self.plan)))
        self.assertEqual(bp.view(self.folder, self.entry)['G']['plan'], self.plan)

    def test_postings_credits_month_counts_and_separate_tuition(self):
        self.entry['transactions'] = [
            charge(100, '2025-07-31'), charge(-25, '2025-08-01'),
            charge(20, '2025-08-02', kind='tuition', category=bp.OTHER),
            charge(7, '2025-08-02', kind='fees', category=bp.OTHER),
            charge(30, '2025-09-10', incurred='2025-09-03'),
            dict(charge(999, '2025-08-05'), project='H')]
        result = bp.comparison(self.entry, self.project, bp.from_xlsx(workbook(), self.project))
        first, second = result['actuals']
        self.assertEqual(first['amounts'], {bp.SALARY: 100})
        self.assertEqual(second['through'], '2025-09-20')
        self.assertTrue(second['complete'])
        self.assertEqual(second['detail'], dict(graSalary=5, tuition=20, fees=7))
        self.assertEqual(result['current'], {bp.SALARY: 30})
        self.assertEqual(result['whole']['months'], 2)
        self.assertEqual(result['weights'], {})

    def test_incomplete_periods_do_not_imply_zero_spending(self):
        start, end, today = '2024-08-01', '2025-07-31', '2025-10-01'
        for spans, rows in [([], []), ([(start, '2025-07-01')], []),
                            ([(start, '2024-10-01'), ('2024-10-05', end)], []),
                            ([(start, end)], [charge(10, None)])]:
            self.assertFalse(bp._actuals(rows, start, end, spans, today)['complete'])
        self.assertTrue(bp._actuals([], start, end, [(start, end)], today)['complete'])
