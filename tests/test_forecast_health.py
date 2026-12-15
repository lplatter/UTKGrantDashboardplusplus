"""Behavioral examples for isolated grant balances and export provenance."""
import csv
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

import dashboard

ROOT = Path(__file__).resolve().parent.parent


@unittest.skipUnless(shutil.which('node'), 'Node required')
class Models(unittest.TestCase):
    def js(self, body):
        script = "const assert=require('assert'); const F=require('./static/forecast.js'); const H=require('./static/health.js');\n" + body
        result = subprocess.run(['node', '-e', script], cwd=ROOT, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_surplus_on_another_grant_does_not_cover_shortfall(self):
        self.js("""
        const r=F.project([{id:'A',opening:50,end:'2027-01'}, {id:'B',opening:1000,end:'2027-01'}],
          ['2026-12','2027-01'],(id,m)=>id==='A'?100:0);
        assert.equal(r.firstGap,'2026-12'); assert.equal(r.shortfall,150);
        assert.deepEqual(r.byProject.A.balances,[-50,-150]);
        assert.deepEqual(r.byProject.B.balances,[1000,1000]);
        assert.deepEqual(r.series,[950,850]);
        """)

    def test_salary_after_end_is_unfunded_even_with_unused_balance(self):
        self.js("""
        const r=F.project([{id:'A',opening:150,end:'2026-12'}, {id:'B',opening:1000,end:'2027-02'}],
          ['2026-12','2027-01','2027-02'],id=>id==='A'?100:0);
        assert.equal(r.byProject.A.atEnd,50); assert.equal(r.shortfall,200);
        assert.equal(r.firstGap,'2027-01');
        assert.equal(r.byProject.A.firstGapReason,'Planned costs after grant end');
        assert.deepEqual(r.series,[1050,900,800]);
        """)

    def test_negative_opening_and_prestart_costs_are_not_erased(self):
        self.js("""
        const r=F.project([{id:'A',opening:-20,end:'2027-01'},
          {id:'B',opening:500,start:'2027-01',end:'2027-01'}],['2026-12','2027-01'],id=>id==='B'?50:0);
        assert.equal(r.byProject.A.shortfall,20); assert.equal(r.byProject.A.firstGap,'2026-12');
        assert.equal(r.byProject.B.shortfall,50); assert.equal(r.byProject.B.atEnd,450);
        assert.deepEqual(r.series,[-70,380]);
        """)

    def test_exact_zero_no_false_shortfall_and_departure_stops_cost(self):
        self.js("""
        const r=F.project([{id:'A',opening:100,end:'2027-02'}],['2026-12','2027-01','2027-02'],
          (id,m)=>m==='2026-12'?100:0);
        assert.equal(r.firstGap,null); assert.equal(r.shortfall,0); assert.equal(r.unusedAtEnd,0);
        """)

    def test_summary_report_date_not_import_date_controls_freshness(self):
        self.js("""
        const d={today:'2026-12-15',projects:[{id:'A',inDashboard:true}],
          rpt3:{selected:true,runDate:'2026-10-01',importedAt:'2026-12-15'}};
        assert.equal(H.freshness(d).summary.status,'Refresh needed');
        d.rpt3.runDate=null; assert.equal(H.freshness(d).summary.status,'Date unknown');
        d.rpt3.runDate='2026-12-16'; assert.equal(H.freshness(d).summary.status,'Check report date');
        d.rpt3.runDate='2026-11-15'; assert.equal(H.freshness(d).summary.status,'Recent');
        d.rpt3.selected=false; assert.equal(H.freshness(d).summary.status,'Date unknown');
        """)

    def test_each_grant_requires_a_recent_report_covering_the_previous_month(self):
        self.js("""
        const base={inDashboard:true,hasDetail:true,detailWindow:['2024-01-01','2026-12-15'],
          latestCharge:'2024-02-01',detailGaps:[]};
        const source=(runDate,from='2024-01-01',to='2026-12-15')=>({runDate,windows:[[from,to]],modified:'2026-12-15'});
        const d={today:'2026-12-15',projects:[
          {...base,id:'quiet',detailSources:[source('2026-12-15')]},
          {...base,id:'old',detailSources:[source('2025-12-15')]},
          {...base,id:'old-period',detailSources:[source('2025-12-15'),source('2026-12-15','2024-01-01','2024-12-31')]},
          {...base,id:'unknown',detailSources:[source(null)]},
          {...base,id:'gap',detailGaps:[['2025-01-01','2025-01-31']],detailSources:[source('2026-12-15')]},
          {...base,id:'behind',detailWindow:['2024-01-01','2026-10-31'],detailSources:[source('2026-12-15','2024-01-01','2026-10-31')]},
          {...base,id:'missing',hasDetail:false,detailSources:[]},
        ]};
        assert.deepEqual(H.freshness(d).details.map(r=>r.status),
          ['Recent','Coverage behind','Coverage behind','Date unknown','Coverage gaps','Coverage behind','Not loaded']);
        """)


class ExportProvenance(unittest.TestCase):
    def test_dates_and_windows_stay_attached_to_each_project_and_source(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            columns = ['P_PROJECT','PROJ_NUMBER','RUN_DATE','PFROMDATE','PTODATE','L_EXP_COST']
            for name, pid, run in [('RPT_old.csv','SPN900001','2025-12-15 09:41:58 AM EST'),
                                   ('RPT_new.csv','SPN900002','2026-12-15 09:41:58 AM EST'),
                                   ('RPT_unknown.csv','SPN900003','not a date')]:
                with (root / name).open('w',newline='') as stream:
                    writer=csv.writer(stream); writer.writerow(columns)
                    writer.writerow([pid,pid,run,'2024-01-01','2026-12-15',''])
            result=dashboard.build_payload(root)
            projects={p['id']:p for p in result['projects']}
            self.assertEqual(projects['SPN900001']['detailSources'][0]['runDate'],'2025-12-15T09:41:58-05:00')
            self.assertEqual(projects['SPN900002']['detailSources'][0]['name'],'RPT_new.csv')
            self.assertIsNone(projects['SPN900003']['detailSources'][0]['runDate'])
            self.assertEqual(projects['SPN900002']['detailSources'][0]['windows'],[('2024-01-01','2026-12-15')])
            # Cached reload must retain the same provenance.
            self.assertEqual(dashboard.build_payload(root)['projects'],result['projects'])


if __name__ == '__main__':
    unittest.main()
