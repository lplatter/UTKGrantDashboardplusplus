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


HARNESS = r"""
const fs = require('fs'), vm = require('vm');
const root = process.argv[1], input = JSON.parse(process.argv[2]);
const GrantEvidence = require(root + '/static/evidence.js');
const PayrollIdentity = require(root + '/static/payroll.js');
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
const context = vm.createContext({document, GrantEvidence, PayrollIdentity, location:{search:''}, URLSearchParams,
  console, setTimeout, clearTimeout, Intl});
let src = fs.readFileSync(root + '/static/app.js','utf8').split('/* ---------- wiring ---------- */')[0];
vm.runInContext(src, context);
context.input=input;
vm.runInContext(`
  DATA = {today:'2026-12-15', projects:input.projects, people:input.detected || [], flags:[], rpt3:{selected:true},
          payrollReconciliation:input.reconciliation || []};
  CFG = {ui:{excluded:input.excluded || []}, people:input.people || [], overrides:{},
         hiddenPeople:[], escalation:{ut:0.03,gra:0.05,fees:0.02}};
  cardModel = {stale:true};
  renderSummary();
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
})`,context);
result.summary = elements['#summary'].textContent;
result.cards = (elements['#portfolio']?.children || []).map(c => c.dataset.project);
result.people = elements['#people']?.textContent;
result.inbox = elements['#inbox-detail']?.textContent;
result.reconciliation = elements['#payroll-reconciliation']?.textContent;
process.stdout.write(JSON.stringify(result));
"""


@unittest.skipUnless(shutil.which('node'), 'Node is required for frontend behavior tests')
class EvidenceUI(unittest.TestCase):
    def render(self, projects, **kwargs):
        result = subprocess.run(['node', '-e', HARNESS, str(ROOT),
                                 json.dumps(dict(projects=projects, **kwargs))],
                                capture_output=True, text=True, check=True)
        return json.loads(result.stdout)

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
        self.assertIn('All grants · 3', result['summary'])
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


if __name__ == '__main__':
    unittest.main()
