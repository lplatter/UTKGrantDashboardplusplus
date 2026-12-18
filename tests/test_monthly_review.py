"""Fictional ledger exports, review state transitions and workspace isolation."""
import csv
import json
from pathlib import Path
import shutil
import tempfile
import threading
import unittest
from urllib.request import Request, urlopen

import dashboard
import monthly_review as review


class MonthlyReview(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.folder = self.root / 'Example'
        self.folder.mkdir()
        for base in (self.root, self.folder):
            shutil.copyfile(Path(__file__).parent / 'fixtures/sample_dashboard.csv', base / 'pi.csv')
        self.rows = [
            dict(L_TRX_NUM='10', L_PER_NAME='Example', L_PER_NUM='001',
                 L_EXP_DATE='2024-06-15', L_ACCT_DATE='2024-06-30',
                 L_EXP_COST='52.004', L_EXP_CAT='Salaries & Wages'),
            dict(L_TRX_NUM='11', L_PER_NAME='Example', L_PER_NUM='001',
                 L_EXP_DATE='2024-07-01', L_ACCT_DATE='2024-08-01',
                 L_EXP_COST='12.004', L_EXP_CAT='Salaries & Wages'),
            dict(NL_TRX_NUM='20', NL_EXP_DATE='2024-05-01', NL_ACCT_DATE='2024-08-31',
                 NL_EXP_COST='7.50', NL_EXP_CAT='Travel'),
            dict(NL_TRX_NUM='21', NL_EXP_DATE='2024-08-01', NL_ACCT_DATE='2024-08-31',
                 NL_EXP_COST='-5.50', NL_EXP_CAT='Travel'),
            dict(NL_TRX_NUM='22', NL_EXP_DATE='2024-08-01', NL_ACCT_DATE='2024-09-01',
                 NL_EXP_COST='4.75', NL_EXP_CAT='Travel'),
        ]
        self.export(self.rows)

    def export(self, rows, name='detail.csv', start='2024-01-01', end='2024-12-31', run='2025-01-01'):
        base = dict(P_PROJECT='SPN900001', PROJ_NUMBER='SPN900001', PROJ_NAME='Example',
                    PFROMDATE=start, PTODATE=end, RUN_DATE=run, L_EXP_TYPE='', NL_EXP_TYPE='')
        fields = sorted(set(base).union(*(row.keys() for row in self.rows + rows)))
        with (self.folder / name).open('w', newline='') as stream:
            writer = csv.DictWriter(stream, fields)
            writer.writeheader()
            for row in rows:
                writer.writerow(dict(base, **row))

    def entry(self):
        return dashboard._ensure_cache(self.folder, self.root)

    def grant(self, month='2024-08'):
        return review.view(self.folder, self.entry(), month)['grants'][0]

    def save(self, action='review', **fields):
        body = dict(project='SPN900001', month='2024-08', action=action, notes='Example notes',
                    checks=list(review.CHECKS), question=False, token=self.grant()['token'])
        body.update(fields)
        return review.save(self.folder, self.entry(), body)

    def test_posting_dates_net_credits_precision_duplicates_and_quiet_month(self):
        self.export(self.rows * 2, 'overlap.csv')
        report = self.grant()
        self.assertEqual(report['issues'], [])
        self.assertEqual(report['total'], dict(category='Total', budget=46000,
                         opening=52, activity=14, closing=66.01, remaining=45933.99))
        self.assertEqual(report['retro'], 19.50)
        self.assertEqual(report['groups']['categories']['Travel'], 2)
        self.assertEqual(report['groups']['retro']['Travel'], 7.5)
        self.assertEqual(report['groups']['employees']['employee:001'], 12)
        self.assertEqual([t['trx'] for t in report['transactions']], ['11', '20', '21'])
        self.assertEqual(report['transactions'][0]['personKey'], 'employee:001')
        self.assertEqual(self.grant('2024-07')['total']['activity'], 0)
        self.assertEqual(self.grant('2024-09')['total']['activity'], 4.75)
        self.assertEqual(self.entry()['payload']['projects'][0]['monthly']['2024-07'], 12)
        self.assertFalse((self.folder / review.FILE).exists())

    def test_cost_estimate_has_no_effect_on_ledger_totals_or_review_status(self):
        original = self.save()
        self.assertIsNone(original['employeeCosts'][0]['overhead'])
        self.rows = [dict(r, SPONSOR_FA_RATE='0.50', AUDIT_FA_RATE='0.55') for r in self.rows]
        self.export(self.rows)
        report = self.grant()
        self.assertEqual(report['status'], 'reviewed')
        self.assertEqual(report['total'], original['total'])
        self.assertEqual(report['employeeCosts'][0]['overhead'], 6)
        self.assertEqual(report['employeeCosts'][0]['payrollCost'], 18)
        self.assertEqual(report['employeeCosts'][0]['month'], '2024-08')
        self.assertEqual(self.grant('2024-07')['employeeCosts'], [])

    def test_missing_or_conflicting_dates_do_not_move_or_double_count_spending(self):
        self.export([dict(self.rows[1], L_ACCT_DATE='2024-07-31')], 'overlap.csv')
        g = self.grant()
        self.assertEqual(g['total']['activity'], 2)
        self.assertTrue(g['undated'][0]['accountingConflict'])
        self.assertIsNone(g['total']['closing'])
        with self.assertRaises(ValueError):
            self.save()
        (self.folder / 'overlap.csv').unlink()
        self.assertEqual(self.grant()['total']['activity'], 14)
        self.export([dict(row, L_ACCT_DATE='', NL_ACCT_DATE='bad') for row in self.rows])
        self.assertIsNone(self.grant()['total']['activity'])
        self.assertEqual(len(self.grant()['undated']), 5)

    def test_gaps_run_dates_and_partial_history(self):
        self.export(self.rows, start='2024-08-01')
        g = self.grant()
        self.assertFalse(g['complete'])
        self.assertIsNone(g['total']['opening'])
        self.assertEqual(g['total']['activity'], 14)
        self.export(self.rows, run='2024-08-15')
        self.assertTrue(self.grant()['issues'])
        self.export(self.rows, run='')
        self.assertTrue(self.grant()['issues'])
        self.export(self.rows, end='2024-08-10')
        self.export(self.rows, name='tail.csv', start='2024-08-12')
        self.assertTrue(self.grant()['issues'])
        with self.assertRaises(ValueError):
            self.save()
        self.assertEqual(self.save('draft')['status'], 'draft')

    def test_local_approval_requires_review_and_preserves_notes_and_events(self):
        for fields in [dict(action='approve'), dict(question=True), dict(checks=[]),
                       dict(notes='x' * 5001), dict(project='SPN999999'), dict(month='2024-13')]:
            with self.assertRaises(ValueError):
                self.save(**fields)
        token = self.grant()['token']
        self.assertEqual(self.save('draft', question=True)['status'], 'question')
        with self.assertRaises(ValueError):
            self.save(token=token)
        self.assertEqual(self.save()['status'], 'reviewed')
        result = self.save('approve')
        self.assertEqual(result['status'], 'approved')
        self.assertTrue(result['record']['approved'])
        self.assertEqual(result['record']['notes'], 'Example notes')
        self.assertEqual(self.grant('2024-07')['status'], 'pending')
        self.assertFalse((self.root / review.FILE).exists())
        result = self.save('reopen')
        self.assertEqual(result['record']['checks'], [])
        self.assertEqual([e['action'] for e in result['record']['events']], ['review','approve','reopen'])

    def test_reimport_does_not_invalidate_but_same_total_edit_does(self):
        self.save()
        self.save('approve')
        self.rows[2]['NL_EXP_COST'] = '7.5000'
        self.export(list(reversed(self.rows)) + [dict(self.rows[-1], NL_TRX_NUM='23')])
        g = self.grant()
        self.assertEqual(g['status'], 'approved')
        self.rows[2]['NL_EXP_TYPE'] = 'Reclassified'
        self.export(self.rows)
        changed = self.grant()
        self.assertEqual(changed['total'], g['total'])
        self.assertEqual(changed['status'], 'changed')
        self.assertEqual(changed['changedRefs'], ['20'])
        self.assertEqual(changed['changedMonths'], ['2024-08'])
        with self.assertRaises(ValueError):
            self.save('approve')
        with self.assertRaises(ValueError):
            self.save(token=g['token'])
        self.save()
        self.export(self.rows[1:])
        self.assertEqual(self.grant()['changedMonths'], ['2024-06'])
        self.assertEqual(review.view(self.folder, self.entry(), '2024-09')['history']['2024-08']['SPN900001'], 'changed')

    def test_http_scope_and_persistence(self):
        with dashboard.DashboardServer(('127.0.0.1', 0), dashboard.make_handler(self.root)) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                url = f'http://127.0.0.1:{server.server_port}/api/monthly-review?month=2024-08'
                with urlopen(url + '&pi=Example') as response:
                    grant = json.load(response)['grants'][0]
                body = dict(month='2024-08', project=grant['id'], token=grant['token'],
                            action='draft', checks=[], notes='Private note', question=True)
                with urlopen(Request(url + '&pi=Example', data=json.dumps(body).encode())) as response:
                    self.assertEqual(json.load(response)['status'], 'question')
                with urlopen(url) as response:
                    root = json.load(response)
                self.assertEqual(root['history'], {})
                self.assertIsNone(root['grants'][0]['total']['activity'])
                self.assertEqual(self.grant()['record']['notes'], 'Private note')
            finally:
                server.shutdown()
                thread.join()
