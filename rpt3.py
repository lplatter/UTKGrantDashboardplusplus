"""Private, validated RPT_GMS_003 snapshots. No network access.

Only selected project-PI rows leave the parser. A single atomic JSON file
holds the current snapshot; raw university exports never enter data/.
"""
import csv
import hashlib
import io
import json
import math
import os
import secrets
import tempfile
import threading
import time
from datetime import datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path
from urllib.parse import quote, urlencode
from zoneinfo import ZoneInfo

import spn_reports

SNAPSHOT = ".rpt3-summary.json"
FIELDS = "PROJ_NUMBER PROJ_NAME PROJ_START PROJ_END SPONSOR_FA_RATE AUDIT_FA_RATE PROJ_FS CAT CAT_ORD BUD_COST EXP_COST CMT_COST XFR_COST".split()
MONEY = FIELDS[-4:]
LOCK = threading.RLock()
_sessions = {}


def normalize(value):
    return " ".join(str(value or "").split()).casefold()


def principal(value):
    if not isinstance(value, str) or not normalize(value) or len(value) > 160:
        raise ValueError("Enter the exact project PI name before importing or downloading.")
    return " ".join(value.split())


def summary_url(pi):
    pi = principal(pi)
    base = ("https://fa-ewlq-saasfaprod1.fa.ocs.oraclecloud.com/xmlpserver/Custom/"
            "Projects/Sponsored+Projects/RPT_GMS_003+-+Sponsored+Project+Financial+Summary+Report.xdo")
    return base + "?" + urlencode([
        ("_xt", "RPT3"), ("_xf", "csv"), ("_xpt", "1"), ("_xautorun", "true"),
        ("P_PROJ_PI", pi), ("P_AWARD_STATUS", "Active"), ("P_AWARD_STATUS", "Expired"),
    ], quote_via=quote)


def report_date(value, field):
    if field == "RUN_DATE":
        # Oracle's display export includes a 12-hour clock and an explicit
        # Eastern abbreviation. %Z is host-dependent and can discard offsets.
        stamp, _, zone = value.rpartition(" ")
        offsets = {"EST": -5, "EDT": -4, "UTC": 0, "GMT": 0}
        if zone in offsets:
            for fmt in ("%Y-%m-%d %I:%M:%S %p", "%m/%d/%Y %I:%M:%S %p"):
                try:
                    parsed = datetime.strptime(stamp, fmt)
                    return parsed.replace(tzinfo=timezone(timedelta(hours=offsets[zone]))).isoformat()
                except ValueError:
                    pass
    for fmt in ("%m/%d/%Y", "%Y-%m-%d", "%m/%d/%Y %H:%M:%S",
                "%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M:%S"):
        try:
            return datetime.strptime(value, fmt).isoformat() if field == "RUN_DATE" else datetime.strptime(value, fmt).date().isoformat()
        except ValueError:
            pass
    raise ValueError(f"Missing or invalid {field}; review the report dates.")


def run_instant(value):
    """Compare report timestamps as instants, including older local snapshots."""
    parsed = datetime.fromisoformat(value)
    if parsed.tzinfo is None:
        # Legacy UTK report dates had no offset; interpret them in campus time,
        # independently of the timezone of the machine running the dashboard.
        parsed = parsed.replace(tzinfo=ZoneInfo("America/New_York"))
    return parsed.astimezone(timezone.utc)


def amount(value, field):
    try:
        result = Decimal(value)
        if not result.is_finite() or abs(result) > Decimal("1e15"):
            raise InvalidOperation
        return result
    except (InvalidOperation, ValueError):
        raise ValueError(f"Missing or invalid {field}; no snapshot was replaced.") from None


def parse_reader(reader, pi, allow_cleaned=False):
    pi = principal(pi)
    headers = reader.fieldnames or []
    if any(headers.count(k) != 1 for k in FIELDS):
        raise ValueError("Expected an RPT3 category CSV with all required columns.")
    has_pi = headers.count("PROJ_PI") == 1
    if not has_pi and (not allow_cleaned or "PROJ_PI" in headers):
        raise ValueError("PROJ_PI is missing. A cleaned CSV requires explicit ownership confirmation.")
    rows, seen, runs, metadata = [], set(), set(), {}
    for r in reader:
        if None in r or any(v is None for v in r.values()):
            raise ValueError("Incomplete CSV row; wait for the download to finish.")
        # Filter BEFORE retaining, logging, caching, or exposing any row values.
        if has_pi and normalize(r.get("PROJ_PI")) != normalize(pi):
            continue
        if not r["PROJ_NUMBER"].strip() or not r["CAT"].strip():
            continue  # Oracle's blank parent/grouping rows
        row = {k: r[k].strip() for k in FIELDS}
        if not row["PROJ_NAME"] or not row["PROJ_FS"] or not row["CAT_ORD"]:
            raise ValueError("Missing project or category metadata; review the export.")
        if not spn_reports.PROJECT_RE.fullmatch(row["PROJ_NUMBER"]):
            raise ValueError("Invalid project number in the selected PI's rows.")
        key = (row["PROJ_NUMBER"], normalize(row["CAT"]))
        if key in seen:
            raise ValueError("Repeated category or multiple funding sources; reconcile before importing.")
        seen.add(key)
        for field in MONEY + ["SPONSOR_FA_RATE", "AUDIT_FA_RATE"]:
            row[field] = str(amount(row[field], field))
        if Decimal(row["CMT_COST"]) or Decimal(row["XFR_COST"]):
            raise ValueError("Nonzero commitments or transfers require reconciliation. Use the FDI fallback.")
        for field in ("SPONSOR_FA_RATE", "AUDIT_FA_RATE"):
            if Decimal(row[field]) < 0 or Decimal(row[field]) > 1:
                raise ValueError("F&A rates must be fractions between 0 and 1.")
        for field in ("PROJ_START", "PROJ_END"):
            row[field] = report_date(row[field], field)
        if row["PROJ_START"] > row["PROJ_END"]:
            raise ValueError("Project end date precedes its start date.")
        meta = tuple(row[k] for k in FIELDS[1:7])
        previous = metadata.setdefault(row["PROJ_NUMBER"], meta)
        if previous != meta:
            raise ValueError("Conflicting dates, rates or funding sources within a project.")
        if (r.get("RUN_DATE") or "").strip():
            runs.add(report_date(r["RUN_DATE"].strip(), "RUN_DATE"))
        rows.append(row)
    if not rows:
        raise ValueError("No category rows match the exact project PI. No snapshot was replaced.")
    if len(runs) > 1:
        raise ValueError("The export contains multiple report run dates.")
    rows.sort(key=lambda r: (r["PROJ_NUMBER"], r["CAT_ORD"], r["CAT"]))
    content = {"pi": pi, "ownership": "project_pi" if has_pi else "user_supplied_cleaned",
               "runDate": next(iter(runs), None), "rows": rows}
    content["digest"] = hashlib.sha256(json.dumps(content, sort_keys=True).encode()).hexdigest()
    return content


def parse_text(text, pi, allow_cleaned=False):
    if not isinstance(text, str) or "<html" in text[:1024].lower() or "<!doctype html" in text[:1024].lower():
        raise ValueError("Expected a CSV export; the download may be a login page.")
    stream = io.StringIO(text.lstrip("\ufeff"), newline="")
    info = spn_reports.find_header_stream(stream)
    if not info:
        raise ValueError("No RPT3 header found. Download the CSV after signing in.")
    stream.seek(0)
    reader = spn_reports.header_reader(stream, info, strict=True)
    try:
        return parse_reader(reader, pi, allow_cleaned)
    except (csv.Error, UnicodeError):
        raise ValueError("Malformed or incomplete CSV; no snapshot was replaced.") from None


def parse_file(path, pi, allow_cleaned=False):
    try:
        with open(path, encoding=spn_reports.export_encoding(path), newline="") as f:
            return parse_text(f.read(), pi, allow_cleaned)
    except UnicodeError:
        raise ValueError("The CSV encoding could not be read.") from None


def load(data_dir):
    path = Path(data_dir) / SNAPSHOT
    if not path.exists():
        return None
    with path.open(encoding="utf-8") as f:
        return json.load(f)


def _write(data_dir, snapshot):
    data_dir = Path(data_dir)
    fd, name = tempfile.mkstemp(prefix=".rpt3-", suffix=".tmp", dir=data_dir)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(snapshot, f, indent=2)
            f.flush()
            os.fsync(f.fileno())
        os.replace(name, data_dir / SNAPSHOT)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def install(data_dir, snapshot, source_mtime=None):
    if source_mtime is not None:
        if not isinstance(source_mtime, (int, float)) or not math.isfinite(source_mtime) or source_mtime <= 0:
            raise ValueError("Invalid file modification date.")
    with LOCK:
        previous = load(data_dir)
        if previous:
            if normalize(previous["pi"]) != normalize(snapshot["pi"]):
                raise ValueError("This folder belongs to another PI. Select or create that PI's folder first.")
            if previous["digest"] == snapshot["digest"]:
                if not previous.get("selected"):
                    previous["selected"] = True
                    _write(data_dir, previous)
                return dict(status="unchanged", **summary(previous))
            if previous.get("runDate") and snapshot.get("runDate") and run_instant(snapshot["runDate"]) < run_instant(previous["runDate"]):
                raise ValueError("This report is older than the saved snapshot.")
            if source_mtime and previous.get("sourceMtime") and source_mtime < previous["sourceMtime"]:
                raise ValueError("This file is older than the saved snapshot.")
            old_keys = {(r["PROJ_NUMBER"], normalize(r["CAT"])) for r in previous["rows"]}
            new_keys = {(r["PROJ_NUMBER"], normalize(r["CAT"])) for r in snapshot["rows"]}
            if not old_keys <= new_keys:
                raise ValueError("Expected projects or categories are missing. Review the export; the saved snapshot is intact.")
        snapshot = dict(snapshot, selected=True, sourceMtime=source_mtime,
                        importedAt=datetime.now(timezone.utc).isoformat())
        _write(data_dir, snapshot)
        return dict(status="imported", **summary(snapshot))


def select(data_dir, selected):
    with LOCK:
        saved = load(data_dir)
        if not saved:
            raise ValueError("Import an RPT3 summary first.")
        saved["selected"] = bool(selected)
        _write(data_dir, saved)
        return summary(saved)


def summary(snapshot):
    if not snapshot:
        return None
    return {**{k: snapshot.get(k) for k in ("pi", "ownership", "runDate", "importedAt", "selected")},
            "rowCount": len(snapshot["rows"]),
            "projectCount": len({r["PROJ_NUMBER"] for r in snapshot["rows"]})}


def dashboard_rows(snapshot):
    return [{"project": r["PROJ_NUMBER"], "name": r["PROJ_NAME"], "status": "Unknown",
             "start": r["PROJ_START"], "end": r["PROJ_END"], "category": r["CAT"],
             "budget": Decimal(r["BUD_COST"]), "spent": Decimal(r["EXP_COST"]),
             "committed": Decimal(r["CMT_COST"]),
             "remaining": Decimal(r["BUD_COST"]) - Decimal(r["EXP_COST"]),
             "sponsorFaRate": float(r["SPONSOR_FA_RATE"]), "auditFaRate": float(r["AUDIT_FA_RATE"]),
             "fundingSource": r["PROJ_FS"], "categoryOrder": r["CAT_ORD"], "source": "rpt3"}
            for r in snapshot["rows"]]


def _csv_stats(inbox):
    result = {}
    for p in Path(inbox).iterdir():
        try:
            if p.is_file() and p.suffix.lower() == ".csv" and not p.is_symlink():
                stat = p.stat()
                result[p.name] = (stat.st_mtime_ns, stat.st_size)
        except FileNotFoundError:
            continue
    return result


def start_refresh(data_dir, inbox, pi):
    pi = principal(pi)
    saved = load(data_dir)
    if saved and normalize(saved["pi"]) != normalize(pi):
        raise ValueError("The PI must match this folder's saved summary.")
    result = {"url": summary_url(pi), "watching": False}
    try:
        baseline = _csv_stats(inbox) if inbox else None
    except OSError:
        baseline = None
    if baseline is None:
        return dict(result, message="Downloads cannot be read. After downloading, use Choose summary CSV below.")
    with LOCK:
        token = secrets.token_urlsafe(24)
        _sessions[str(Path(data_dir).resolve())] = dict(token=token, pi=pi, baseline=baseline,
                                                     started=time.time(), observed={})
    return dict(result, watching=True, ticket=token)


def poll_refresh(data_dir, inbox, ticket):
    with LOCK:
        key = str(Path(data_dir).resolve())
        session = _sessions.get(key)
        if not session or not secrets.compare_digest(str(ticket), session["token"]):
            raise ValueError("Start a new summary download for this folder.")
        if time.time() - session["started"] > 600:
            _sessions.pop(key, None)
            raise ValueError("No completed summary arrived within ten minutes. Choose the downloaded CSV manually.")
        try:
            stats = _csv_stats(inbox)
        except OSError:
            raise ValueError("Downloads cannot be read. Choose the summary CSV manually.") from None
        fresh = [(name, st) for name, st in stats.items()
                 if st != session["baseline"].get(name) and st[0] / 1e9 >= session["started"]]
        if len(fresh) > 1:
            _sessions.pop(key, None)
            raise ValueError("Several new CSVs arrived. Choose the intended summary CSV manually.")
        if not fresh:
            return {"status": "waiting"}
        name, stat = fresh[0]
        old = session["observed"].get(name)
        session["observed"][name] = stat
        if old != stat or time.time() - stat[0] / 1e9 < 3:
            return {"status": "waiting"}
        try:
            path = Path(inbox) / name
            snapshot = parse_file(path, session["pi"])
            if (path.stat().st_mtime_ns, path.stat().st_size) != stat:
                return {"status": "waiting"}
            result = install(data_dir, snapshot, stat[0] / 1e9)
        except Exception:
            _sessions.pop(key, None)
            raise
        _sessions.pop(key, None)
        return result
