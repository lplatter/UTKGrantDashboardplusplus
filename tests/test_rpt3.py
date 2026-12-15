"""Synthetic RPT3 ingestion, privacy boundaries, snapshots and refresh tests."""
import csv
import io
import json
import os
import shutil
import sys
import tempfile
import time
import unittest
from http.server import ThreadingHTTPServer
from threading import Thread
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlparse
from urllib.request import Request, urlopen
from urllib.error import HTTPError

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import dashboard
import rpt3

PI = "Demo Researcher"


def row(**updates):
    result = dict(zip(rpt3.FIELDS, ["SPN900001", "Demo, project", "01/01/2026", "12/31/2027",
                                  "0", "0.535", "External", "Travel", "01", "100", "10.12345", "0", "0"]))
    result.update(PROJ_PI=PI, P_PROJ_PI=PI, PROJ_PI_PERSON_NUMBER="SECRET_ID", RUN_DATE="12/15/2026")
    result.update(updates)
    return result


def report(rows=None, cleaned=False, delimiter=","):
    fields = rpt3.FIELDS + ([] if cleaned else ["PROJ_PI", "P_PROJ_PI", "PROJ_PI_PERSON_NUMBER", "RUN_DATE"])
    out = io.StringIO(newline="")
    writer = csv.DictWriter(out, fields, extrasaction="ignore", delimiter=delimiter)
    writer.writeheader()
    writer.writerows(rows if rows is not None else [row()])
    return out.getvalue()


class Parsing(unittest.TestCase):
    def test_filters_exact_project_owner_before_retaining_data(self):
        text = report([row(PROJ_NUMBER="", CAT=""), row(PROJ_PI="  DEMO   researcher "),
                       row(PROJ_PI="Demo Researcher Junior", PROJ_NAME="UNRELATED", PROJ_NUMBER="SPN900002"),
                       row(PROJ_PI="Other", P_PROJ_PI=PI, PROJ_NAME="UNRELATED", PROJ_NUMBER="SPN900003")])
        snapshot = rpt3.parse_text(text, PI)
        self.assertEqual(len(snapshot["rows"]), 1)
        self.assertEqual(snapshot["ownership"], "project_pi")
        self.assertNotIn("SECRET_ID", json.dumps(snapshot))
        self.assertNotIn("UNRELATED", json.dumps(snapshot))
        self.assertNotIn("P_PROJ_PI", json.dumps(snapshot))
        self.assertEqual(snapshot["runDate"], "2026-12-15T00:00:00")

    def test_quoted_names_rates_precision_and_order_survive(self):
        snapshot = rpt3.parse_text(report(), PI)
        record = snapshot["rows"][0]
        self.assertEqual(record["PROJ_NAME"], "Demo, project")
        self.assertEqual(record["CAT_ORD"], "01")
        parsed = rpt3.dashboard_rows(snapshot)[0]
        self.assertEqual(parsed["remaining"], Decimal("89.87655"))
        self.assertEqual(parsed["sponsorFaRate"], 0)
        self.assertEqual(parsed["auditFaRate"], .535)
        self.assertEqual(parsed["status"], "Unknown")

    def test_bom_titles_tabs_and_utf16(self):
        text = "\ufeffSponsored summary\n\n" + report(delimiter="\t")
        self.assertEqual(len(rpt3.parse_text(text, PI)["rows"]), 1)
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "RPT3.csv"
            p.write_text(text, encoding="utf-16")
            self.assertEqual(len(rpt3.parse_file(p, PI)["rows"]), 1)
            self.assertEqual(dashboard.classify_csv(p), "rpt3")

    def test_cleaned_requires_explicit_confirmation(self):
        with self.assertRaisesRegex(ValueError, "ownership confirmation"):
            rpt3.parse_text(report(cleaned=True), PI)
        self.assertEqual(rpt3.parse_text(report(cleaned=True), PI, True)["ownership"], "user_supplied_cleaned")

    def test_confirmation_does_not_bypass_wrong_raw_owner(self):
        with self.assertRaisesRegex(ValueError, "exact project PI"):
            rpt3.parse_text(report([row(PROJ_PI="Other")]), PI, True)

    def test_no_pi_no_defaults(self):
        for pi in (None, "", "  "):
            with self.subTest(pi=pi), self.assertRaises(ValueError):
                rpt3.parse_text(report(), pi)

    def test_rejects_missing_nonfinite_and_unreconciled_amounts(self):
        for field, value in [("EXP_COST", ""), ("BUD_COST", "NaN"), ("CMT_COST", "1"),
                             ("XFR_COST", "-1"), ("EXP_COST", "Infinity"),
                             ("SPONSOR_FA_RATE", ""), ("AUDIT_FA_RATE", "53.5")]:
            with self.subTest(field=field, value=value), self.assertRaises(ValueError):
                rpt3.parse_text(report([row(**{field: value})]), PI)

    def test_rejects_duplicates_and_multiple_sources(self):
        for second in (row(), row(PROJ_FS="Internal")):
            with self.subTest(second=second["PROJ_FS"]), self.assertRaisesRegex(ValueError, "Repeated category"):
                rpt3.parse_text(report([row(), second]), PI)

    def test_rejects_conflicting_project_metadata(self):
        with self.assertRaisesRegex(ValueError, "Conflicting"):
            rpt3.parse_text(report([row(), row(CAT="Indirect Costs", PROJ_END="12/31/2028")]), PI)

    def test_rejects_invalid_dates(self):
        for key, value in [("PROJ_END", ""), ("PROJ_START", "99/99/2026"),
                           ("PROJ_END", "12/31/2025"), ("RUN_DATE", "invalid")]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                rpt3.parse_text(report([row(**{key: value})]), PI)

    def test_oracle_run_date_with_ampm_and_timezone(self):
        for value, expected in [
            ('2026-12-15 09:18:23 AM EST', '2026-12-15T09:18:23-05:00'),
            ('2026-07-15 12:18:23 AM EDT', '2026-07-15T00:18:23-04:00'),
            ('2026-07-15 12:18:23 PM EDT', '2026-07-15T12:18:23-04:00'),
            ('12/15/2026 09:18:23 PM EST', '2026-12-15T21:18:23-05:00'),
        ]:
            with self.subTest(value=value):
                self.assertEqual(rpt3.parse_text(report([row(RUN_DATE=value)]), PI)['runDate'], expected)
        for value in ('2026-12-15 09:18:23 AM XYZ', '2026-12-15 13:18:23 PM EST',
                      '2026-02-30 09:18:23 AM EST'):
            with self.subTest(value=value), self.assertRaises(ValueError):
                rpt3.parse_text(report([row(RUN_DATE=value)]), PI)

    def test_rejects_html_empty_wrong_schema_and_truncation(self):
        for text in ("", "<html>Login</html>", "a,b\n1,2", report().rsplit(",", 2)[0],
                     report().splitlines()[0] + '\n"unterminated'):
            with self.subTest(text=text[:20]), self.assertRaises(ValueError):
                rpt3.parse_text(text, PI)

    def test_duplicate_required_header_is_rejected(self):
        text = report().replace("PROJ_NAME", "PROJ_NUMBER")
        with self.assertRaises(ValueError):
            rpt3.parse_text(text, PI)

    def test_summary_url_preserves_catalog_and_repeated_status(self):
        url = rpt3.summary_url(PI)
        self.assertIn("Sponsored+Projects/RPT_GMS_003+-+Sponsored+Project+", url)
        self.assertIn("P_PROJ_PI=Demo%20Researcher", url)
        query = parse_qs(urlparse(url).query)
        self.assertEqual(query["P_AWARD_STATUS"], ["Active", "Expired"])
        self.assertEqual(query["_xpt"], ["1"])
        self.assertEqual(query["_xt"], ["RPT3"])
        with self.assertRaises(ValueError):
            rpt3.summary_url("")

    def test_project_number_alone_cannot_classify_as_detail(self):
        self.assertIsNone(dashboard._kind_of_header("PROJ_NUMBER,PROJ_NAME\n", "RPT unknown.csv"))
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "RPT_GMS_003.csv"
            path.write_text("<html>Login</html>")
            self.assertEqual(dashboard.classify_csv(path), "rpt3")


class Snapshots(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.data = Path(self.tmp.name) / "data"
        self.inbox = Path(self.tmp.name) / "inbox"
        self.data.mkdir(); self.inbox.mkdir()

    def install(self, rows=None, **kwargs):
        return rpt3.install(self.data, rpt3.parse_text(report(rows), PI), **kwargs)

    def test_idempotent_atomic_private_snapshot(self):
        result = self.install()
        self.assertEqual((result["rowCount"], result["projectCount"]), (1, 1))
        path = self.data / rpt3.SNAPSHOT
        before = path.read_bytes(), path.stat().st_mtime_ns
        self.assertEqual(self.install()["status"], "unchanged")
        self.assertEqual(before, (path.read_bytes(), path.stat().st_mtime_ns))
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(list(self.data.iterdir()), [path])
        self.assertNotIn(b"SECRET_ID", path.read_bytes())

    def test_atomic_write_failure_preserves_good_snapshot(self):
        self.install()
        before = (self.data / rpt3.SNAPSHOT).read_bytes()
        with patch("rpt3.os.replace", side_effect=OSError("simulated write failure")):
            with self.assertRaises(OSError):
                self.install([row(EXP_COST="20")])
        self.assertEqual(before, (self.data / rpt3.SNAPSHOT).read_bytes())
        self.assertEqual(len(list(self.data.iterdir())), 1)

    def test_stale_reports_compare_timezone_offsets_and_legacy_dates(self):
        self.install([row(RUN_DATE='2026-11-01 01:15:00 AM EST')])
        before = (self.data / rpt3.SNAPSHOT).read_bytes()
        with self.assertRaisesRegex(ValueError, 'older'):
            self.install([row(RUN_DATE='2026-11-01 01:45:00 AM EDT', EXP_COST='20')])
        self.assertEqual(before, (self.data / rpt3.SNAPSHOT).read_bytes())
        self.assertEqual(rpt3.run_instant('2026-12-15T09:18:23'),
                         rpt3.run_instant('2026-12-15T09:18:23-05:00'))

    def test_stale_missing_category_and_other_owner_preserve_snapshot(self):
        self.install([row(), row(CAT="Indirect Costs")], source_mtime=100)
        before = (self.data / rpt3.SNAPSHOT).read_bytes()
        invalid = [rpt3.parse_text(report([row()]), PI),
                   rpt3.parse_text(report([row(RUN_DATE="12/14/2026"), row(CAT="Indirect Costs", RUN_DATE="12/14/2026")]), PI),
                   rpt3.parse_text(report([row(PROJ_PI="Other")]), "Other")]
        for snapshot in invalid:
            with self.assertRaises(ValueError):
                rpt3.install(self.data, snapshot)
            self.assertEqual(before, (self.data / rpt3.SNAPSHOT).read_bytes())
        with self.assertRaisesRegex(ValueError, "older"):
            self.install([row(EXP_COST="20"), row(CAT="Indirect Costs")], source_mtime=99)

    def test_payload_aggregates_before_rounding_and_preserves_metadata(self):
        self.install([row(EXP_COST="0.004", BUD_COST="1"), row(CAT="Indirect Costs", EXP_COST="0.004", BUD_COST="1")])
        payload = dashboard.build_payload(self.data)
        project = payload["projects"][0]
        self.assertEqual(project["totals"]["spent"], .01)
        self.assertEqual(project["totals"]["remaining"], 1.99)
        self.assertEqual(project["faRate"], 0)
        self.assertEqual(project["auditFaRate"], .535)
        self.assertEqual(project["categories"][0]["categoryOrder"], "01")
        self.assertEqual(project["status"], "Unknown")
        json.dumps(payload)  # no Decimal escapes the API boundary

    def test_snapshot_replaces_summary_as_a_whole_and_fdi_is_available(self):
        shutil.copy(Path(__file__).parent / "fixtures/sample_dashboard.csv", self.data / "fdi.csv")
        fdi = dashboard.build_payload(self.data)
        self.assertEqual(len(fdi["projects"]), 3)
        self.install()
        self.assertEqual(len(dashboard.build_payload(self.data)["projects"]), 1)
        self.install([row(EXP_COST="20")])
        self.assertEqual(dashboard.build_payload(self.data)["projects"][0]["totals"]["spent"], 20)
        rpt3.select(self.data, False)
        self.assertEqual(dashboard.build_payload(self.data)["projects"], fdi["projects"])
        rpt3.select(self.data, True)
        self.assertEqual(len(dashboard.build_payload(self.data)["projects"]), 1)

    def test_raw_rpt3_cannot_bypass_the_filtered_import(self):
        source = self.inbox / "RPT_GMS_003.csv"
        source.write_text(report([row(), row(PROJ_PI="Other", PROJ_NAME="UNRELATED")]))
        self.assertEqual(dashboard.classify_csv(source), "rpt3")
        self.assertEqual(dashboard.sniff_csv(source), {"pis": set(), "projects": set()})
        self.assertEqual(dashboard.scan_inbox(self.inbox, self.data, self.data), [])
        with self.assertRaisesRegex(ValueError, "confirmed PI"):
            dashboard.import_from_inbox([source.name], self.inbox, self.data)
        self.assertEqual(list(self.data.iterdir()), [])
        shutil.copy(source, self.data / source.name)
        payload = dashboard.build_payload(self.data)
        self.assertEqual(payload["projects"], [])
        self.assertNotIn("UNRELATED", json.dumps(payload))

    def test_watcher_waits_for_new_completed_file_and_repeated_refresh(self):
        p = self.inbox / "RPT3.csv"
        p.write_text(report())
        with patch("rpt3.time.time", return_value=100):
            session = rpt3.start_refresh(self.data, self.inbox, PI)
            self.assertEqual(rpt3.poll_refresh(self.data, self.inbox, session["ticket"])["status"], "waiting")
        for start, result in [(100, "imported"), (200, "unchanged")]:
            with patch("rpt3.time.time", return_value=start):
                session = rpt3.start_refresh(self.data, self.inbox, PI)
            os.utime(p, (start + 1, start + 1))
            with patch("rpt3.time.time", return_value=start + 2):
                self.assertEqual(rpt3.poll_refresh(self.data, self.inbox, session["ticket"])["status"], "waiting")
            with patch("rpt3.time.time", return_value=start + 5):
                self.assertEqual(rpt3.poll_refresh(self.data, self.inbox, session["ticket"])["status"], result)

    def test_watcher_rejects_wrong_owner_and_login_html(self):
        self.install()
        before = (self.data / rpt3.SNAPSHOT).read_bytes()
        for i, text in enumerate([report([row(PROJ_PI="Other")]), "<html>Sign in</html>"]):
            start = 100 + i * 100
            with patch("rpt3.time.time", return_value=start):
                session = rpt3.start_refresh(self.data, self.inbox, PI)
            p = self.inbox / "RPT3.csv"
            p.write_text(text); os.utime(p, (start + 1, start + 1))
            with patch("rpt3.time.time", return_value=start + 5):
                rpt3.poll_refresh(self.data, self.inbox, session["ticket"])
                with self.assertRaises(ValueError):
                    rpt3.poll_refresh(self.data, self.inbox, session["ticket"])
            self.assertEqual(before, (self.data / rpt3.SNAPSHOT).read_bytes())

    def test_refresh_requires_matching_profile_and_ticket(self):
        self.install()
        with self.assertRaises(ValueError):
            rpt3.start_refresh(self.data, self.inbox, "Other")
        rpt3.start_refresh(self.data, self.inbox, PI)
        with self.assertRaises(ValueError):
            rpt3.poll_refresh(self.data, self.inbox, "invalid")

    def test_downloads_unavailable_offers_manual_import(self):
        result = rpt3.start_refresh(self.data, None, PI)
        self.assertFalse(result["watching"])
        self.assertIn("Choose summary CSV", result["message"])

    def test_refresh_timeout(self):
        with patch("rpt3.time.time", return_value=100):
            session = rpt3.start_refresh(self.data, self.inbox, PI)
        with patch("rpt3.time.time", return_value=701), self.assertRaisesRegex(ValueError, "ten minutes"):
            rpt3.poll_refresh(self.data, self.inbox, session["ticket"])

    def test_multiple_new_files_require_manual_selection(self):
        with patch("rpt3.time.time", return_value=100):
            session = rpt3.start_refresh(self.data, self.inbox, PI)
        for name in ("one.csv", "two.csv"):
            p = self.inbox / name
            p.write_text(report()); os.utime(p, (101, 101))
        with patch("rpt3.time.time", return_value=105), self.assertRaisesRegex(ValueError, "Several new"):
            rpt3.poll_refresh(self.data, self.inbox, session["ticket"])
        self.assertIsNone(rpt3.load(self.data))

    def test_reimport_from_fdi_selects_saved_rpt3(self):
        self.install()
        rpt3.select(self.data, False)
        self.assertTrue(self.install()["selected"])


class Endpoints(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.data = Path(self.tmp.name)
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), dashboard.make_handler(self.data, None))
        Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.base = "http://127.0.0.1:%d" % self.server.server_address[1]

    def call(self, path, body=None, headers=None):
        request = Request(self.base + path,
                          data=json.dumps(body).encode() if body is not None else None,
                          headers=headers or {})
        try:
            with urlopen(request) as response:
                return response.status, json.loads(response.read())
        except HTTPError as exc:
            return exc.code, json.loads(exc.read())

    def test_manual_import_reaches_payload_and_source_toggle(self):
        status, result = self.call('/api/summary-import', {"csv": report(), "principal": PI})
        self.assertEqual(status, 200)
        self.assertEqual(result["rowCount"], 1)
        payload = self.call('/api/data')[1]
        self.assertEqual(payload["projects"][0]["totals"]["spent"], 10.12)
        self.assertEqual(self.call('/api/summary-source', {"source": "fdi"})[0], 200)
        self.assertEqual(self.call('/api/data')[1]["projects"], [])
        self.assertEqual(self.call('/api/summary-source', {"source": "rpt3"})[0], 200)
        self.assertEqual(len(self.call('/api/data')[1]["projects"]), 1)

    def test_cleaned_requires_boolean_confirmation(self):
        body = {"csv": report(cleaned=True), "principal": PI}
        self.assertEqual(self.call('/api/summary-import', body)[0], 400)
        body["confirmCleaned"] = "true"
        self.assertEqual(self.call('/api/summary-import', body)[0], 400)
        body["confirmCleaned"] = True
        status, result = self.call('/api/summary-import', body)
        self.assertEqual(status, 200)
        self.assertEqual(result["ownership"], "user_supplied_cleaned")

    def test_bad_csv_preserves_existing_snapshot(self):
        self.call('/api/summary-import', {"csv": report(), "principal": PI})
        before = (self.data / rpt3.SNAPSHOT).read_bytes()
        for text in ("<html>Login</html>", report([row(PROJ_PI="Other")]), report([row(CMT_COST="1")])):
            self.assertEqual(self.call('/api/summary-import', {"csv": text, "principal": PI})[0], 400)
            self.assertEqual(before, (self.data / rpt3.SNAPSHOT).read_bytes())

    def test_manual_file_timestamp_rejects_stale_upload(self):
        self.call('/api/summary-import', {"csv": report(), "principal": PI, "modified": 100})
        status, result = self.call('/api/summary-import', {
            "csv": report([row(EXP_COST="20")]), "principal": PI, "modified": 99})
        self.assertEqual(status, 400)
        self.assertIn("older", result["error"])

    def test_origin_and_profile_boundaries_apply_to_new_endpoints(self):
        body = {"csv": report(), "principal": PI}
        self.assertEqual(self.call('/api/summary-import', body, {"Origin": "https://evil.example"})[0], 403)
        self.assertEqual(self.call('/api/summary-import?pi=../escape', body)[0], 400)
        self.assertIsNone(rpt3.load(self.data))

    def test_summary_download_is_separate_from_detail_parameters(self):
        status, result = self.call('/api/summary-refresh', {"action": "start", "principal": PI})
        self.assertEqual(status, 200)
        self.assertFalse(result["watching"])
        self.assertEqual(parse_qs(urlparse(result["url"]).query)["_xpt"], ["1"])
        status, detail = self.call('/api/report-links?projects=SPN900001&from=2026-01-01')
        self.assertEqual(status, 200)
        detail_query = parse_qs(urlparse(detail["links"][0]["url"]).query)
        self.assertEqual(detail_query["_xpt"], ["1"])
        self.assertEqual(detail_query["_xt"], ["RPT07"])
        self.assertEqual(detail_query["P_FROM_DATE"], ["01-01-2026"])
        self.assertEqual(parse_qs(urlparse(detail["links"][0]["viewerUrl"]).query)["_xpt"], ["0"])

    def test_saved_owner_is_bound_to_profile(self):
        self.call('/api/summary-import', {"csv": report(), "principal": PI})
        other = {"csv": report([row(PROJ_PI="Other")]), "principal": "Other"}
        self.assertEqual(self.call('/api/summary-import', other)[0], 400)
        self.assertEqual(self.call('/api/summary-refresh', {"action": "start", "principal": "Other"})[0], 400)

    def test_first_import_respects_existing_fdi_profile_identity(self):
        shutil.copy(Path(__file__).parent / "fixtures/sample_dashboard.csv", self.data / "fdi.csv")
        self.assertEqual(self.call('/api/summary-import', {"csv": report(), "principal": PI})[0], 400)
        self.assertEqual(self.call('/api/summary-refresh', {"action": "start", "principal": PI})[0], 400)
        self.assertIsNone(rpt3.load(self.data))


if __name__ == "__main__":
    unittest.main()
