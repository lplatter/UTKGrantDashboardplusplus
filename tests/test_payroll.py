"""Identity collisions, migration, and independent salary/fringe comparisons."""
import csv
import io
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from decimal import Decimal

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import dashboard
import payroll


def transaction(employee='001', name='Alex Doe', amount='100', category='Salaries & Wages', **updates):
    result = dict(project='SPN900001', kind='labor', personId=employee, person=name,
                  category=category, type='Faculty Salaries' if category == 'Salaries & Wages' else 'Dental',
                  amount=float(amount), amountExact=amount, date='2026-11-30', source='Payroll')
    result.update(updates)
    return result


def project():
    return dict(id='SPN900001', shortName='Demo grant', hasDetail=True,
                detailWindow=['2024-01-01', '2026-12-15'], detailGaps=[], latestCharge='2026-11-30')


class Payroll(unittest.TestCase):
    def test_same_name_different_ids_stay_separate_and_renames_stay_together(self):
        rows, identities = payroll.identify([
            transaction(name='Alex Old', date='2026-10-31'), transaction(),
            transaction(employee='002'), transaction(employee='', amount='20'),
            transaction(employee='', name='', amount='10')])
        self.assertEqual(len(identities), 3)
        self.assertEqual(identities['employee:001']['aliases'], ['Alex Doe', 'Alex Old'])
        self.assertEqual(identities['employee:001']['name'], 'Alex Doe')
        self.assertTrue(identities['employee:002']['sharedName'])
        self.assertEqual(rows[3]['identityStatus'], 'ambiguous_name')
        self.assertIsNone(rows[4]['personKey'])
        self.assertEqual(rows[4]['identityStatus'], 'unidentified')

    def test_id_without_name_is_still_identified_and_leading_zeros_survive(self):
        rows, identities = payroll.identify([transaction(name='')])
        self.assertEqual(rows[0]['personKey'], 'employee:001')
        self.assertEqual(identities['employee:001']['name'], 'Employee 001')

    def test_matching_totals_keep_conversion_charges_visible(self):
        rows, identities = payroll.identify([
            transaction(amount='100'), transaction(amount='-20'),
            transaction(employee='', name='', amount='50', source='UT Conversion Costs', date='2024-01-01'),
            transaction(amount='12.34567', category='Fringe Benefits'),
            transaction(employee='', name='', amount='3.65433', category='Fringe Benefits')])
        p = project()
        result = payroll.reconcile(rows, [p], {'SPN900001': [
            dict(category='Salaries & Wages', spent=Decimal('130')),
            dict(category='Fringe Benefits', spent=Decimal('16'))]}, identities, '2025-12-01')[0]
        self.assertEqual(result['comparisons']['salary']['status'], 'match')
        self.assertEqual(result['comparisons']['fringe']['differenceExact'], '0.00000')
        self.assertEqual(result['comparisons']['salary']['unidentified'], 50)
        unknown = next(x for x in result['people'] if x['personKey'] is None)
        self.assertEqual(unknown['salaryRows'], 1)
        self.assertIn('UT Conversion Costs', unknown['sources'])
        known = next(x for x in result['people'] if x['employeeId'])
        self.assertEqual(known['credits'], -20)
        self.assertEqual(known['monthly']['2026-11']['salary'], 80)
        self.assertEqual(p['unattributedRecentSalaryRows'], 0)

    def test_mismatch_missing_category_and_missing_detail_are_distinct(self):
        rows, identities = payroll.identify([transaction()])
        p = project()
        result = payroll.reconcile(rows, [p], {'SPN900001': [
            dict(category='Salaries & Wages', spent=80)]}, identities, '2025-12-01')[0]
        self.assertEqual(result['comparisons']['salary']['difference'], 20)
        self.assertEqual(result['comparisons']['salary']['status'], 'difference')
        self.assertIsNone(result['comparisons']['fringe']['summary'])
        p['hasDetail'] = False
        result = payroll.reconcile([], [p], {}, {}, '2025-12-01')[0]
        self.assertIsNone(result['comparisons']['salary']['detail'])
        self.assertEqual(result['comparisons']['salary']['status'], 'unavailable')

    def test_recent_unverified_salary_is_flagged_even_when_net_zero(self):
        rows, identities = payroll.identify([transaction(employee='', amount='10'), transaction(employee='', amount='-10')])
        p = project()
        payroll.reconcile(rows, [p], {}, identities, '2025-12-01')
        self.assertEqual(p['unattributedRecentSalaryRows'], 2)

    def test_fringe_category_takes_priority_over_expense_type(self):
        self.assertEqual(payroll.kind(transaction(category='Fringe Benefits', type='Dental')), 'fringe')
        self.assertIsNone(payroll.kind(transaction(category='', type='Retirement Contribution')))

    def test_charge_categories_distinguish_payroll_from_unrelated_fees(self):
        rows, _ = payroll.identify([
            transaction(), transaction(category='Fringe Benefits'),
            transaction(category='Unknown', type='Adjustment'),
            transaction(kind='nonlabor', type='Student Fees', category='Other Direct Costs'),
            transaction(kind='nonlabor', type='Conference Fee', category='Travel')])
        self.assertEqual([t['chargeKind'] for t in rows],
                         ['salary', 'fringe', 'labor', 'fees', 'expense'])

    def test_timing_preserves_cents_across_years_and_nets_reversals(self):
        rows, ids = payroll.identify([
            transaction(amount='40.01', date='2025-12-01', accountingDate='2026-02-03'),
            transaction(amount='40.01', date='2026-02-01', accountingDate='2026-02-03'),
            transaction(amount='10', date='2026-01-01', accountingDate='2026-02-02'),
            transaction(amount='-10', date='2026-01-01', accountingDate='2026-02-02'),
            transaction(amount='-0.015', category='Fringe Benefits', accountingDate='2026-02-03',
                        date='2025-12-31'),
        ])
        result = payroll.employee_costs(rows, ids, {'SPN900001': .53})['SPN900001']
        posted, = result['rows']
        dec, jan, feb = result['incurred']['rows']
        self.assertEqual([r['month'] for r in (dec, jan, feb)], ['2025-12','2026-01','2026-02'])
        self.assertEqual(posted['month'], '2026-02')
        self.assertEqual({t['month'] for t in posted['timing']}, {'2025-12'})
        self.assertEqual(dec['timing'][1], dict(category='salary', month='2026-02', amount=40.01))
        self.assertEqual(jan['timing'], [])
        self.assertEqual(jan['payrollCost'], 0)
        self.assertEqual(posted['fringe'], -.02)
        for field in ['salary', 'fringe', 'overhead', 'payrollCost']:
            self.assertAlmostEqual(posted[field], sum(r[field] for r in (dec, jan, feb)))

    def test_unavailable_dates_exclude_only_the_affected_basis(self):
        rows, ids = payroll.identify([
            transaction(amount='40', date=None, accountingDate='2026-01-21'),
            transaction(amount='20', accountingDate=None),
            transaction(amount='9', employee='', accountingDate=None),
        ])
        result = payroll.employee_costs(rows, ids, {'SPN900001': None})['SPN900001']
        for view, salary in [(result, 40), (result['incurred'], 20)]:
            self.assertEqual((view['undated'], view['unassigned']), (1, 1))
            row, = view['rows']
            self.assertEqual(row['salary'], salary)
            self.assertEqual(row['timing'][0]['month'], '')
            self.assertIsNone(row['payrollCost'])

    def test_employee_costs_use_accounting_month_id_and_grant_rate(self):
        rows, ids = payroll.identify([
            transaction(amount='100'), transaction(amount='-10', name='Alex Old'),
            transaction(amount='10.005', category='Fringe Benefits'),
            transaction(amount='60', kind='nonlabor', category='Other Direct Costs', type='Tuition'),
            transaction(amount='75', kind='nonlabor', category='Other Direct Costs', type='Student Fees'),
            transaction(amount='350', kind='nonlabor', category='Indirect Costs', type='Indirect Cost'),
            transaction(employee='002', amount='20'),
            transaction(employee='', amount='80'),
            transaction(amount='1000', project='SPN900002'),
            transaction(amount='5', project='SPN900003'),
            transaction(amount='90', project='SPN900004'),
            transaction(amount='100', accountingDate=None),
        ])
        for row in rows:
            row.setdefault('accountingDate', '2026-12-01')
        result = payroll.employee_costs(rows, ids, {'SPN900001': .53, 'SPN900002': 0, 'SPN900003': None})
        a = result['SPN900001']
        self.assertEqual((a['unassigned'], a['undated']), (1, 1))
        first, second = a['rows']
        self.assertEqual(first['month'], '2026-12')
        self.assertEqual((first['salary'], first['fringe']), (90, 10.01))
        self.assertEqual((first['overhead'], first['payrollCost']), (53, 153.01))
        self.assertEqual((first['tuition'], first['fees']), (60, 75))
        self.assertEqual(second['payrollCost'], 30.60)
        self.assertIsNone(second['tuition'])
        self.assertEqual(result['SPN900002']['rows'][0]['payrollCost'], 1000)
        self.assertIsNone(result['SPN900003']['rows'][0]['overhead'])
        self.assertIsNone(result['SPN900003']['rows'][0]['payrollCost'])
        self.assertNotIn('SPN900004', result)

    def test_posted_costs_use_exact_employee_charges_not_rates_or_names(self):
        rows, _ = payroll.identify([
            transaction(amount='100.50'), transaction(amount='-20'),
            transaction(amount='12.34567', category='Fringe Benefits'),
            transaction(amount='7.50', kind='nonlabor', type='Tuition'),
            transaction(amount='53', kind='nonlabor', category='Indirect Costs', type='Indirect Cost'),
            transaction(employee='', name='Alex Doe', amount='999'),
            transaction(amount='555', date=None),
            transaction(amount='0.50', project='SPN900002')])
        actual = payroll.posted_costs(rows)['employee:001']
        self.assertEqual(actual['SPN900001']['2026-11'],
                         dict(salary=80.5, fringe=12.34567, fees=7.5, total=100.34567))
        self.assertEqual(actual['SPN900002']['2026-11']['total'], .5)
        self.assertEqual(set(payroll.posted_costs(rows)), {'employee:001'})

    def test_credit_or_transfer_does_not_create_negative_planning_shares(self):
        result = dashboard.current_support({'SPN900001': {'employee:001': {'2026-11': -100}},
                                            'SPN900002': {'employee:001': {'2026-11': 200}}})
        self.assertEqual(result['employee:001']['shares'], [])
        self.assertIn('review', result['employee:001'])

    def test_csv_to_payload_preserves_id_keys_across_overlapping_exports(self):
        fields = 'P_PROJECT PROJ_NUMBER PROJ_NAME PFROMDATE PTODATE L_TRX_NUM L_LAB_TRX L_EXP_DATE L_EXP_CAT L_EXP_TYPE L_EXP_COST L_PER_NUM L_PER_NAME NL_EXP_COST'.split()
        def row(trx, employee, name, amount='100', category='Salaries & Wages'):
            return dict(zip(fields, ['SPN900001', 'SPN900001', 'Demo grant', '01/01/2024', '12/15/2026',
                                    trx, trx, '11/30/2026', category, 'Faculty Salaries' if category.startswith('Salaries') else 'Dental', amount, employee, name, '']))
        rows = [row('1', '001', 'Alex Old'), row('2', '001', 'Alex Doe'), row('3', '002', 'Alex Doe'),
                row('4', '', 'Alex Doe'), row('5', '', ''), row('6', '001', 'Alex Doe', '30', 'Fringe Benefits')]
        with tempfile.TemporaryDirectory() as td:
            for name, records in [('detail.csv', rows + rows), ('detail2.csv', [dict(rows[0], L_PER_NAME='Alex Doe')])]:
                with (Path(td) / name).open('w', newline='') as f:
                    writer = csv.DictWriter(f, fields); writer.writeheader(); writer.writerows(records)
            data = dashboard.build_payload(Path(td))
            people = {p['personKey']: p for p in data['people']}
            self.assertEqual(len(people), 3)
            self.assertEqual(people['employee:001']['salaryByProject']['SPN900001']['2026-11'], 200)
            self.assertEqual(people['employee:001']['fringeRate'], .15)
            self.assertEqual(people['employee:001']['postedCostsByProject']['SPN900001']['2026-11']['total'], 230)
            self.assertEqual(people['employee:002']['salaryByProject']['SPN900001']['2026-11'], 100)
            self.assertEqual(people['name:alex doe']['identityStatus'], 'ambiguous_name')
            self.assertEqual(data['payrollReconciliation'][0]['comparisons']['salary']['detail'], 500)
            self.assertEqual(data['payrollReconciliation'][0]['comparisons']['fringe']['detail'], 30)
            self.assertEqual(data['payrollReconciliation'][0]['comparisons']['salary']['unidentified'], 200)


@unittest.skipUnless(shutil.which('node'), 'Node is required for identity migration tests')
class Migration(unittest.TestCase):
    def run_migration(self, config, detected):
        js = """
const id = require(process.argv[1]);
const cfg = JSON.parse(process.argv[2]), detected = JSON.parse(process.argv[3]);
id.migrate(cfg, detected);
process.stdout.write(JSON.stringify({cfg, matches:cfg.people.map(p => id.match(p,detected)?.personKey || null),
 secondChange:id.migrate(cfg,detected)}));
"""
        return json.loads(subprocess.run(['node', '-e', js, str(ROOT / 'static/payroll.js'),
            json.dumps(config), json.dumps(detected)], check=True, capture_output=True, text=True).stdout)

    def test_unambiguous_name_migration_preserves_all_planning_values(self):
        person = dict(id='scenario1', source='payroll', name='Old Name', monthlySalary=999,
                      fringeRate=.2, endMonth='2027-08', plannedSupport=[dict(project='SPN900001', pct=70)])
        detected = [dict(personKey='employee:001', employeeId='001', name='New Name', aliases=['Old Name', 'New Name'])]
        result = self.run_migration(dict(people=[person], hiddenPeople=[]), detected)
        self.assertEqual(result['cfg']['people'][0], dict(person, personKey='employee:001'))
        self.assertEqual(result['matches'], ['employee:001'])
        self.assertFalse(result['secondChange'])

    def test_same_names_do_not_migrate_or_hide_two_employees(self):
        detected = [dict(personKey='employee:' + n, name='Alex Doe') for n in ('001','002')]
        result = self.run_migration(dict(people=[dict(name='Alex Doe', source='payroll', monthlySalary=999)], hiddenPeople=['Alex Doe']), detected)
        self.assertIsNone(result['matches'][0])
        self.assertIn('identityReview', result['cfg']['people'][0])
        self.assertEqual(result['cfg']['hiddenPeople'], ['Alex Doe'])

    def test_manual_person_never_adopts_matching_payroll_identity(self):
        result = self.run_migration(dict(people=[dict(id='manual1', name='Alex Doe', source='manual')]),
                                    [dict(personKey='employee:001', name='Alex Doe')])
        self.assertIsNone(result['matches'][0])
        self.assertNotIn('personKey', result['cfg']['people'][0])

    def test_ambiguous_hidden_name_cannot_silently_reenter_projections(self):
        detected = [dict(personKey='employee:' + n, name='Alex Doe') for n in ('001','002')]
        result = self.run_migration(dict(people=[dict(p, source='payroll') for p in detected],
                                         hiddenPeople=['Alex Doe']), detected)
        self.assertTrue(all('identityReview' in p for p in result['cfg']['people']))
        self.assertFalse(result['secondChange'])

    def test_hidden_person_and_renamed_employee_remain_linked_by_id(self):
        detected = [dict(personKey='employee:001', name='New Name', aliases=['Old Name'])]
        result = self.run_migration(dict(people=[], hiddenPeople=['Old Name']), detected)
        self.assertEqual(result['cfg']['hiddenPeople'], ['employee:001'])
        result = self.run_migration(dict(people=[dict(personKey='employee:001', name='My display label')]), detected)
        self.assertEqual(result['matches'], ['employee:001'])

    def test_missing_id_never_falls_back_to_someone_else_with_same_name(self):
        result = self.run_migration(dict(people=[dict(personKey='employee:001', name='Alex Doe', source='payroll')]),
                                    [dict(personKey='employee:002', name='Alex Doe')])
        self.assertIsNone(result['matches'][0])
        self.assertIn('identityReview', result['cfg']['people'][0])


if __name__ == '__main__':
    unittest.main()
