"""Exercise evidence gating and actual UI rendering with fictional grants."""
import json
from pathlib import Path
import shutil
import subprocess
import unittest

ROOT = Path(__file__).resolve().parent.parent


def project(code='SPN900001', detail=False):
    return dict(id=code, name=code, shortName=code, status='Active', inDashboard=True,
                start='2026-01-01', end='2027-12-31', hasDetail=detail,
                totals=dict(budget=1000, spent=100, committed=0, remaining=900),
                categories=[], personnel=[], faRate=0,
                burn=dict(linear=10, avg12=10 if detail else None, recent=None),
                monthly={'2026-11': 10} if detail else {},
                monthlyParts={'2026-11': dict(other=10)} if detail else {},
                detailWindow=['2026-01-01', '2026-11-30'] if detail else None,
                detailGaps=[])


def employee(last_paid='2026-11', faculty=False):
    return dict(name='Alex Doe', personKey='employee:001', employeeId='001',
                identityStatus='employee_id', monthlySalary=100, fringeRate=.2,
                annualFees=12, lastPaid=last_paid, facultySalary=faculty,
                paidMonthNums=[6, 7] if faculty else [11],
                salaryHistory={last_paid:100}, salaryByProject={'SPN900001':{last_paid:100}},
                postedCostsByProject={'SPN900001':{'2026-11':dict(salary=100, fringe=13, fees=2, total=115)}},
                support=dict(month=last_paid, shares=[dict(project='SPN900001', amount=100, pct=1)]))


HARNESS = r"""
const fs = require('fs'), vm = require('vm');
const root = process.argv[1], input = JSON.parse(process.argv[2]);
const GrantEvidence = require(root + '/static/evidence.js');
const PayrollIdentity = require(root + '/static/payroll.js');
const GrantForecast = require(root + '/static/forecast.js');
const GrantHealth = require(root + '/static/health.js');
class Element {
  constructor(tag) {
    this.tag = tag; this.nodeType = 1; this.children = []; this.dataset = {};
    this.style = {}; this.attrs = {}; this.checked = false;
    this.classList = {add(){},remove(){},toggle(){},contains(){return false;}};
  }
  setAttribute(k,v) {this.attrs[k]=v;}
  append(...nodes) {this.children.push(...nodes);}
  replaceChildren(...nodes) {this.children=nodes;}
  addEventListener() {}
  remove() {}
  get textContent() {return this.children.map(c => c.textContent ?? String(c)).join(' ');}
  set textContent(value) {this.children=[String(value)];}
}
const elements = {};
const document = {
  createElement: tag => new Element(tag), createElementNS: (_,tag) => new Element(tag),
  createTextNode: text => ({nodeType:3,textContent:String(text)}),
  addEventListener(){}, querySelectorAll(){return [];},
  querySelector: selector => elements[selector] ||= new Element('div'),
};
const context = vm.createContext({document, GrantEvidence, PayrollIdentity, GrantForecast, GrantHealth, location:{search:''}, URLSearchParams,
  console, setTimeout, clearTimeout, Intl});
let src = fs.readFileSync(root + '/static/app.js','utf8').split('/* ---------- wiring ---------- */')[0];
vm.runInContext(src, context);
context.input=input;
vm.runInContext(`
  DATA = {today:'2026-12-15', projects:input.projects, people:input.detected || [], flags:[], rpt3:input.rpt3 || {selected:true},
          payrollReconciliation:input.reconciliation || []};
  CFG = {ui:{excluded:input.excluded || []}, people:input.people || [], overrides:input.overrides || {},
         hiddenPeople:input.hiddenPeople || [], escalation:{ut:0.03,gra:0.05,fees:0.02}};
  cardModel = {stale:true};
  renderSummary();
  renderFreshness();
  if (input.portfolio) renderPortfolio();
  if (input.renderPeople) renderPeople();
  if (input.reconciliation) renderPayrollReconciliation();
  if (input.inbox) {
    DATA.files = [];
    INBOX = input.inbox;
    renderInbox();
  }
`, context);
const result = vm.runInContext(`({
  evidence: GrantEvidence.assess(DATA.projects, DATA.today),
  modelReady: cardModel !== null,
  selected: cardModel ? [...cardModel.selectedSet] : [],
  teamKeys: cardModel ? cardModel.team.map(t => personKey(t.person)) : [],
  colorKeys: [...personColors.keys()],
  forecast: cardModel?.forecast || null,
})`,context);
result.summary = elements['#summary'].textContent;
result.overview = elements['#overview'].textContent;
result.attention = elements['#flags'].textContent;
result.freshness = elements['#data-freshness'].textContent;
result.cards = (elements['#portfolio']?.children || []).map(c => c.dataset.project);
result.people = elements['#people']?.textContent;
result.inbox = elements['#inbox-detail']?.textContent;
result.reconciliation = elements['#payroll-reconciliation']?.textContent;
const bars = (node) => node ? [
  ...(node.attrs?.['data-value'] !== undefined ? [node.attrs] : []),
  ...(node.children || []).flatMap(bars)] : [];
result.summaryBars = bars(elements['#summary']);
result.portfolioBars = bars(elements['#portfolio']);
if (input.monthlyReview) {
  context.location.hash = '#monthly-review';
  context.fetch = async () => ({ok:true, json:async () => input.monthlyReview});
  vm.runInContext(fs.readFileSync(root + '/static/monthly-review.js','utf8'), context);
  vm.runInContext('MonthlyReview.refresh()', context);
}
setImmediate(() => {
  result.review = elements['#review-grants']?.textContent;
  result.reviewPeriod = elements['#review-controls']?.textContent;
  process.stdout.write(JSON.stringify(result));
});
"""


@unittest.skipUnless(shutil.which('node'), 'Node is required for frontend behavior tests')
class EvidenceUI(unittest.TestCase):
    def render(self, projects, **kwargs):
        result = subprocess.run(['node', '-e', HARNESS, str(ROOT),
                                 json.dumps(dict(projects=projects, **kwargs))],
                                capture_output=True, text=True, check=True)
        return json.loads(result.stdout)

    def test_monthly_review_renders_accounting_period_and_expandable_groups(self):
        transaction = dict(kind='labor', personKey='employee:001', personId='001',
                           category='Salary', person='Alex Example', date='2026-07-10',
                           accountingDate='2026-08-05', amount=125)
        grant = dict(id='SPN900001', name='Example', lastRun='2026-12-01', status='pending',
                     total=dict(category='Total', activity=125), retro=125, record={}, issues=[],
                     windows=[], categories=[], complete=True, transactions=[transaction], undated=[],
                     groups={'retro': {'Salary': 125}, 'categories': {'Salary': 125},
                             'employees': {'employee:001': 125}})
        result = self.render([project()], monthlyReview=dict(
            month='2026-08', grants=[grant], checks=['balances'], history={}))
        self.assertIn('August 2026 · Period 02', result['reviewPeriod'])
        self.assertIn('June 2026 · Period 12', result['reviewPeriod'])
        self.assertIn('1 retroactive posting · $125.00', result['review'])
        self.assertIn('Alex Example · ID 001', result['review'])
        self.assertIn('Mark reviewed', result['review'])
        self.assertNotIn('[object', result['review'])

    def test_download_permission_error_is_visible_in_detail_step(self):
        result = self.render([project()], inbox=dict(
            dir='/Downloads', dataDir='/dashboard/data', files=[],
            error='Access to the downloads folder was denied by the operating system.'))
        self.assertIn('Download discovery unavailable', result['inbox'])
        self.assertIn('denied', result['inbox'])
        self.assertIn('Choose detail CSV', result['inbox'])
        self.assertNotIn('No new detail report', result['inbox'])

    def test_missing_payroll_is_not_zero_and_no_forecast_is_shown(self):
        result = self.render([project()], renderPeople=True)
        self.assertIn('Payroll data not loaded', result['summary'])
        self.assertIn('not a 12-month trend or a forecast', result['summary'])
        self.assertNotIn('$0/mo', result['summary'])
        self.assertNotIn('Scenario funded through', result['summary'])
        self.assertFalse(result['modelReady'])
        self.assertIn('Payroll data not loaded', result['people'])

    def test_deselection_does_not_hide_cards_or_retain_old_model(self):
        projects = [project('SPN900001'), project('SPN900002'), project('SPN900003')]
        result = self.render(projects, excluded=['SPN900001','SPN900003'], portfolio=True)
        self.assertIn('All grants · 3', result['overview'])
        self.assertIn('Selected scenario · 1 of 3 grants', result['summary'])
        self.assertEqual(result['cards'], [p['id'] for p in projects])
        result = self.render(projects, excluded=[p['id'] for p in projects], portfolio=True)
        self.assertEqual(len(result['cards']), 3)
        self.assertFalse(result['modelReady'])
        self.assertIn('No grants selected', result['summary'])

    def test_mixed_coverage_blocks_forecast(self):
        result = self.render([project(detail=True), project('SPN900002')])
        self.assertIn('Payroll coverage incomplete', result['summary'])
        self.assertFalse(result['modelReady'])

    def test_recent_complete_detail_enables_selected_scenario(self):
        result = self.render([project(detail=True), project('SPN900002', True)], excluded=['SPN900002'])
        self.assertTrue(result['modelReady'])
        self.assertEqual(result['selected'], ['SPN900001'])
        self.assertIn('Scenario funded through', result['summary'])
        self.assertIn('No matched people', result['summary'])
        self.assertNotIn('Current team', result['summary'])

    def test_stale_and_missing_coverage_block_forecast(self):
        for window in (None, ['2026-01-01','2026-11-01'], ['2026-01-01','2026-10-31']):
            p=project(detail=True); p['detailWindow']=window
            with self.subTest(window=window):
                result=self.render([p])
                self.assertFalse(result['modelReady'])
                self.assertIn('2026-11-30', result['summary'])

    def test_recent_gap_blocks_but_old_gap_does_not(self):
        p=project(detail=True); p['detailGaps']=[['2026-06-01','2026-06-30']]
        self.assertFalse(self.render([p])['modelReady'])
        p['detailGaps']=[['2024-01-01','2024-01-31']]
        self.assertTrue(self.render([p])['modelReady'])

    def test_header_only_detail_is_not_enough(self):
        p=project(detail=True); p['monthlyParts']={}
        self.assertFalse(self.render([p])['modelReady'])

    def test_salary_costs_without_named_people_cannot_enable_forecast(self):
        p=project(detail=True); p['monthlyParts']['2026-11']['personnel']=200
        result=self.render([p])
        self.assertFalse(result['modelReady'])
        self.assertIn('Payroll costs could not be linked to verified employees', result['summary'])

    def test_unknown_status_is_visible_without_entering_scenario(self):
        p=project(); p['status']='Unknown'
        result=self.render([p], portfolio=True)
        self.assertEqual(result['cards'], [p['id']])
        self.assertFalse(result['modelReady'])
        self.assertIn('Selected scenario · 0 of 1 grants', result['summary'])

    def test_recent_unidentified_salary_blocks_even_with_identified_people(self):
        p = project(detail=True)
        p['personnel'] = [dict(name='Alex', personKey='employee:001')]
        p['unattributedRecentSalaryRows'] = 1
        result = self.render([p])
        self.assertFalse(result['modelReady'])
        self.assertIn('Payroll coverage needs review', result['summary'])

    def test_same_name_employees_remain_separate_in_charts_and_people_table(self):
        p = project(detail=True)
        detected = [dict(name='Alex Doe', personKey='employee:' + ident, employeeId=ident,
                         identityStatus='employee_id', sharedName=True, monthlySalary=100,
                         fringeRate=.2, annualFees=0, lastPaid='2026-11',
                         salaryHistory={'2026-11':100}, salaryByProject={'SPN900001':{'2026-11':100}},
                         postedCostsByProject={'SPN900001':{'2026-11':dict(salary=100, fringe=20, fees=0, total=120)}},
                         feesByProject={}, paidMonthNums=[11], facultySalary=False,
                         support=dict(month='2026-11', shares=[dict(project='SPN900001', amount=100, pct=1)]))
                    for ident in ('001', '002')]
        config = [dict(id='scenario-' + d['employeeId'], source='payroll', **d) for d in detected]
        result = self.render([p], detected=detected, people=config, renderPeople=True, portfolio=True)
        self.assertEqual(result['teamKeys'], ['employee:001', 'employee:002'])
        self.assertIn('employee:001', result['colorKeys'])
        self.assertIn('employee:002', result['colorKeys'])
        self.assertIn('Employee ID 001', result['people'])
        self.assertIn('Employee ID 002', result['people'])

    def test_reconciliation_renders_matching_totals_and_unidentified_warning(self):
        comparison = dict(summary=150, detail=150, difference=0, unidentified=50, status='match')
        report = dict(project='SPN900001', name='Demo', hasDetail=True, window=['2024-01-01','2026-12-15'],
                      latestCharge='2026-11-30', gaps=[], comparisons=dict(salary=comparison, fringe=comparison),
                      unclassifiedLaborRows=0, people=[dict(name='Unidentified historical charges', employeeId=None,
                      personKey=None, identityStatus='unidentified', salaryRows=1, fringeRows=1,
                      aliases=[], salary=50, fringe=50, credits=-10, firstDate='2024-01-01', lastDate='2024-02-01',
                      sources=['UT Conversion Costs'], monthly={'2024-01':dict(salary=50, fringe=50)})])
        result = self.render([project(detail=True)], reconciliation=[report])
        self.assertIn('Salary and fringe totals match', result['reconciliation'])
        self.assertIn('2 payroll records lack an employee ID', result['reconciliation'])
        self.assertIn('UT Conversion Costs', result['reconciliation'])
        self.assertIn('Unidentified historical charges', result['reconciliation'])

    def test_historical_chart_values_ignore_all_planning_rate_changes_and_hidden_people(self):
        p = project(detail=True)
        p['monthly'] = {'2026-11':150}
        det = employee()
        person = dict(det, id='scenario1', source='payroll')
        baseline = self.render([p], detected=[det], people=[person], portfolio=True)
        changed = self.render([p], detected=[det], people=[dict(person, monthlySalary=900,
                              fringeRate=1.5, annualFees=500, payChangeMonth='2027-01', payChangeSalary=1200)],
                              overrides={'SPN900001':dict(faRate=.99)}, portfolio=True)
        hidden = self.render([p], detected=[det], people=[], hiddenPeople=['employee:001'], portfolio=True)
        for chart in ('summaryBars', 'portfolioBars'):
            def posted(result):
                return {(b['data-month'],b['data-series']):b['data-value'] for b in result[chart] if b['data-phase']=='posted'}
            self.assertEqual(posted(baseline), posted(changed))
            self.assertEqual(posted(baseline), posted(hidden))
            self.assertEqual(posted(baseline)[('2026-11','Alex Doe')],115)
            self.assertEqual(posted(baseline)[('2026-11','Other / unassigned grant costs')],35)
        self.assertIn('Excluded', hidden['summary'])
        self.assertIn('Removed from People', hidden['summary'])

    def test_grant_forecast_uses_assigned_costs_and_preserves_unrelated_surplus(self):
        a, b = project(detail=True), project('SPN900002', detail=True)
        for p in (a,b):
            p['end'] = '2027-01-31'
            p['monthly'] = {'2026-11':0}
            p['monthlyParts'] = {'2026-11':dict(other=0)}
        a['totals'].update(remaining=50,committed=10)
        a['monthly']['2026-12'] = 20
        a['faRate'] = .5
        b['totals']['remaining'] = 1000
        det = employee()
        person = dict(det,id='scenario',source='payroll',monthlySalary=100,fringeRate=.2,annualFees=120)
        result = self.render([a,b],detected=[det],people=[person],portfolio=True)
        f = result['forecast']
        # 50 remaining - 10 committed + 20 current-month actuals = 60 opening.
        # Assigned monthly cost: 100 salary * 1.2 fringe * 1.5 F&A + 10 fees = 190.
        self.assertEqual(f['byProject'][a['id']]['balances'],[-130,-320])
        self.assertEqual(f['byProject'][b['id']]['balances'],[1000,1000])
        self.assertEqual(f['firstGap'],'2026-12')
        self.assertEqual(f['shortfall'],320)
        self.assertIn('funding gap in Dec 2026', result['attention'])
        self.assertIn('Balance at planned end', result['summary'])
        for name in ('summaryBars','portfolioBars'):
            december = [float(bar['data-value']) for bar in result[name]
                        if bar['data-phase']=='projected' and bar['data-month']=='2026-12']
            self.assertAlmostEqual(sum(december),190)
        funded = self.render([a,b],detected=[det],people=[person],
                             overrides={a['id']:dict(expectedExtra=200)})['forecast']
        self.assertEqual(funded['firstGap'],'2027-01')
        self.assertEqual(funded['byProject'][b['id']]['balances'],[1000,1000])

    def test_ending_this_month_does_not_move_future_salary_to_another_grant(self):
        a,b = project(detail=True),project('SPN900002',detail=True)
        for p in (a,b):
            p['monthlyParts']={'2026-11':dict(other=0)}
        a['end']='2026-12-31'; b['end']='2027-02-28'
        a['totals']['remaining']=300; b['totals']['remaining']=1000
        det=employee()
        person=dict(det,id='scenario',source='payroll',monthlySalary=100,fringeRate=0,annualFees=0)
        result=self.render([a,b],detected=[det],people=[person],portfolio=True)
        f=result['forecast']
        self.assertEqual(f['firstGap'],'2027-01')
        self.assertEqual(f['byProject'][a['id']]['atEnd'],200)
        self.assertEqual(f['shortfall'],200)
        self.assertIn('Planned costs after grant end',result['summary'])
        self.assertEqual(f['byProject'][b['id']]['balances'],[1000,1000,1000])

    def test_attention_and_freshness_distinguish_unknown_dates_from_missing_detail(self):
        p=project(detail=True)
        p['latestCharge']='2024-02-01'
        p['detailSources']=[dict(name='detail.csv',modified='2026-12-15',runDate='2026-12-15',
                                 windows=[['2026-01-01','2026-12-15']])]
        p['detailWindow']=['2026-01-01','2026-12-15']
        result=self.render([p],rpt3=dict(selected=True,runDate='2026-10-01',importedAt='2026-12-15'))
        self.assertIn('RPT3 summary: Refresh needed',result['attention'])
        self.assertNotIn('transactions date unknown',result['attention'])
        self.assertIn('Recent',result['freshness'])
        self.assertIn('2024-02-01',result['freshness'])
        self.assertIn('Input freshness needs review',result['summary'])

    def test_credit_only_history_is_drawn_below_zero_and_conserves_month_total(self):
        p=project(detail=True); p['monthly']={'2026-11':-30}
        det=employee(); det['postedCostsByProject']['SPN900001']['2026-11']['total']=-25.5
        result=self.render([p],detected=[det],people=[dict(det,id='scenario1',source='payroll')],portfolio=True)
        for chart in ('summaryBars','portfolioBars'):
            bars=[b for b in result[chart] if b['data-month']=='2026-11' and b['data-phase']=='posted']
            self.assertEqual(sorted(b['data-value'] for b in bars),[-25.5,-4.5])
            self.assertEqual(sum(b['data-value'] for b in bars),-30)
            self.assertTrue(all(b['height']>0 for b in bars))

    def test_seasonal_faculty_exclusion_is_explicit_and_override_matches_actual_team(self):
        det=employee(last_paid='2026-07',faculty=True)
        person=dict(det,id='scenario1',source='payroll')
        result=self.render([project(detail=True)],detected=[det],people=[person])
        self.assertEqual(result['teamKeys'],[])
        self.assertIn('Seasonal faculty: review future support',result['summary'])
        self.assertIn('Last salary: 2026-07',result['summary'])
        self.assertIn('Salary months: Jun, Jul',result['summary'])
        person['plannedSupport']=[dict(project='SPN900001',pct=100)]
        result=self.render([project(detail=True)],detected=[det],people=[person])
        self.assertEqual(result['teamKeys'],['employee:001'])
        self.assertIn('Using your planning support split.',result['summary'])

    def test_membership_covers_future_hires_departures_wrong_grant_and_blocked_forecasts(self):
        det=employee(); person=dict(det,id='scenario1',source='payroll')
        ended=self.render([project(detail=True)],detected=[det],people=[dict(person,endMonth='2026-10')])
        self.assertEqual(ended['teamKeys'],[])
        self.assertIn('Expected end date has passed',ended['summary'])
        wrong=self.render([project(detail=True)],detected=[det],people=[dict(person,plannedSupport=[dict(project='SPN900002',pct=100)])])
        self.assertEqual(wrong['teamKeys'],[])
        self.assertIn('No positive support share on a selected grant',wrong['summary'])
        future=dict(id='hire1',name='Future hire',source='manual',monthlySalary=200,fringeRate=.2,
                    annualFees=0,startMonth='2027-02',plannedSupport=[dict(project='SPN900001',pct=100)])
        scheduled=self.render([project(detail=True)],people=[future])
        self.assertEqual(scheduled['teamKeys'],['manual:hire1'])
        self.assertIn('Scheduled to start 2027-02',scheduled['summary'])
        blocked=self.render([project()],detected=[det],people=[person])
        self.assertFalse(blocked['modelReady'])
        self.assertIn('On hold',blocked['summary'])
        self.assertIn('forecast not running',blocked['summary'])


if __name__ == '__main__':
    unittest.main()
