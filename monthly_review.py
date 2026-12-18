"""Local monthly ledger review. Only accounting dates assign postings to periods."""
import calendar
import hashlib
import json
import os
import re
import tempfile
import threading
from collections import defaultdict
from datetime import date, datetime, timedelta
from decimal import Decimal, ROUND_HALF_UP

import payroll
import spn_reports

FILE = ".monthly-reviews.json"
_LOCK = threading.Lock()
CHECKS = ("balances", "personnel", "other", "flags", "documents")


def _month(value):
    if not isinstance(value, str) or not re.fullmatch(r"[1-9]\d{3}-(0[1-9]|1[0-2])", value):
        raise ValueError("Choose a report month in YYYY-MM format.")
    return value


def _digest(data):
    return hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()


def _money(value):
    return float(Decimal(value).quantize(Decimal(".01"), rounding=ROUND_HALF_UP))


def _category(label):
    return re.sub(r"^\d+\.\s*", "", label.strip()) or "Uncategorized"


def _read(folder):
    path = folder / FILE
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if data.get("version") == 1 and isinstance(data.get("records"), dict):
            return data["records"]
    except (ValueError, AttributeError):
        pass
    raise ValueError("Cannot read local review history. Check the review file before saving.")


def _write(folder, records):
    # Same-directory replacement keeps the previous version intact on failure.
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=folder,
                                     prefix=FILE, delete=False) as f:
        try:
            json.dump({"version": 1, "records": records}, f, ensure_ascii=False)
            f.flush()
            os.fsync(f.fileno())
        except Exception:
            f.close()
            os.unlink(f.name)
            raise
    try:
        os.replace(f.name, folder / FILE)
    except Exception:
        os.unlink(f.name)
        raise


class Ledger:
    """One project's postings and order-independent fingerprints by accounting month."""

    def __init__(self, project, transactions, today):
        self.project = project
        self.today = today
        self.lines = defaultdict(list)
        self.budgets = defaultdict(Decimal)
        self.sources = project["detailSources"]
        self.spans = spn_reports.merge_windows(
            (start, min(end, source["runDate"][:10]))
            for source in self.sources if source["runDate"] and source["runDate"][:10] <= today
            for start, end in source["windows"])
        for row in project["categories"]:
            self.budgets[_category(row["category"])] += Decimal(str(row["budget"]))
        for t in transactions:
            self.lines[(t.get("accountingDate") or "")[:7]].append(t)
        self.hashes = {}
        self.references = {}
        for month, rows in self.lines.items():
            # A credit and a debit can cancel. Compare individual rows, not net totals.
            fields = ("kind", "trx", "category", "type", "personKey", "person", "date",
                      "accountingDate", "accountingConflict", "source", "desc", "vendor")
            fingerprints = [_digest([str(payroll.money(t).normalize()), *(t.get(k) for k in fields)])
                            for t in rows]
            self.hashes[month] = _digest(sorted(fingerprints))
            self.references[month] = {key: row["trx"] or "unnumbered"
                                      for key, row in zip(fingerprints, rows)}

    def coverage(self, month):
        first = month + "-01"
        last = month + "-" + str(calendar.monthrange(int(month[:4]), int(month[5:]))[1])
        start = self.project["start"]
        beginning = max(first, start or first)
        covered = any(a <= beginning <= last <= b for a, b in self.spans)
        complete = bool(start and any(a <= start <= last <= b for a, b in self.spans))
        issues = []
        if last >= self.today:
            issues.append("The accounting month has not ended yet.")
        if not self.sources:
            issues.append("Import RPT007 detail for this grant.")
        elif not self.spans:
            issues.append("No verified report window. Refresh RPT007 with report dates and accounting dates.")
        elif start and start > last:
            issues.append("This period predates the grant.")
        elif not covered:
            issues.append("Detail exports do not cover the entire period. Refresh the missing dates.")
        if self.lines.get(""):
            issues.append("Some transactions have missing or conflicting accounting dates. "
                          "They are excluded from the totals. Check the source reports.")
        return issues, complete and not issues

    def evidence(self, month):
        issues, complete = self.coverage(month)
        return dict(months={m: h for m, h in self.hashes.items() if m <= month},
                    complete=complete, issues=issues)

    def status(self, month, record):
        if not record:
            return "pending"
        if record["evidence"] != self.evidence(month):
            return "changed"
        if record.get("approved"):
            return "approved"
        if record.get("reviewed"):
            return "reviewed"
        return "question" if record["question"] else "draft"

    def report(self, month, record):
        evidence = self.evidence(month)
        status = self.status(month, record)
        prior, activity = defaultdict(Decimal), defaultdict(Decimal)
        groups = {key: defaultdict(Decimal) for key in ("categories", "employees", "retro")}
        retro = Decimal(0)
        for period, rows in self.lines.items():
            if not period or period > month:
                continue
            for t in rows:
                amount = payroll.money(t)
                if period < month:
                    prior[_category(t["category"])] += amount
                    continue
                category = t["category"] or "Uncategorized"
                activity[_category(category)] += amount
                groups["categories"][category] += amount
                if t["kind"] == "labor":
                    groups["employees"][t["personKey"] or "unknown"] += amount
                if t["date"] and t["date"][:7] < month:
                    retro += amount
                    groups["retro"][category] += amount

        def amounts(label, budget, opening, posted):
            complete = evidence["complete"]
            closing = opening + posted
            return dict(category=label, budget=_money(budget) if budget is not None else None,
                        opening=_money(opening) if complete else None,
                        activity=_money(posted) if self.sources and (activity or not evidence["issues"]) else None,
                        closing=_money(closing) if complete else None,
                        remaining=_money(budget - closing) if complete and budget is not None else None)

        cats = list(self.budgets) + sorted((prior.keys() | activity.keys()) - self.budgets.keys())
        categories = [amounts(c, self.budgets.get(c), prior[c], activity.get(c, Decimal(0))) for c in cats]
        total = amounts("Total", sum(self.budgets.values()), sum(prior.values()), sum(activity.values()))
        old = record.get("evidence", {}).get("months", {})
        new = evidence["months"]
        changes = sorted(m for m in old.keys() | new.keys() if m and old.get(m) != new.get(m))
        run_dates = [s["runDate"][:10] for s in self.sources if s["runDate"]]
        changed_refs = []
        if status == "changed" and month in changes:
            before = record.get("references", {})
            after = self.references.get(month, {})
            changed_refs = sorted({before.get(k) or after[k] for k in before.keys() ^ after.keys()})
        return dict(id=self.project["id"], name=self.project["shortName"], status=status,
                    employeeCosts=[r for r in self.project["employeeCosts"]["rows"] if r["month"] == month],
                    changedRefs=changed_refs,
                    token=_digest([month, self.project["id"], record, evidence, categories]),
                    issues=evidence["issues"], complete=evidence["complete"],
                    lastRun=max(run_dates, default=None), windows=self.spans,
                    categories=categories, total=total, retro=_money(retro),
                    groups={k: {name: _money(v) for name, v in totals.items()} for k, totals in groups.items()},
                    transactions=sorted(self.lines.get(month, []), key=lambda t: (t["accountingDate"], t["trx"])),
                    undated=self.lines.get("", []), changedMonths=changes if status == "changed" else [],
                    record={k: v for k, v in record.items() if k not in ("evidence", "references")})


def _ledgers(entry):
    payload = entry["payload"]
    grouped = defaultdict(list)
    for t in entry["transactions"]:
        grouped[t["project"]].append(t)
    return [Ledger(p, grouped[p["id"]], payload["today"]) for p in payload["projects"] if p["inDashboard"]]


def view(folder, entry, month=None):
    today = entry["payload"]["today"]
    previous = (date.fromisoformat(today).replace(day=1) - timedelta(days=1)).isoformat()[:7]
    month = _month(month or previous)
    with _LOCK:
        records = _read(folder)
    grants, history = [], {}
    for ledger in _ledgers(entry):
        pid = ledger.project["id"]
        saved = records.get(pid, {})
        grants.append(ledger.report(month, saved.get(month, {})))
        for period, record in saved.items():
            history.setdefault(period, {})[pid] = ledger.status(period, record)
    return dict(month=month, grants=grants, history=history, checks=CHECKS)


def save(folder, entry, body):
    """Save one grant and period, checking both the report and the previous revision."""
    month = _month(body.get("month"))
    pid, action = body.get("project"), body.get("action")
    ledger = next((g for g in _ledgers(entry) if g.project["id"] == pid), None)
    if ledger is None:
        raise ValueError("Choose a project in the current summary.")
    with _LOCK:
        records = _read(folder)
        periods = records.setdefault(pid, {})
        old = periods.get(month, {})
        report = ledger.report(month, old)
        if report["token"] != body.get("token"):
            raise ValueError("Data or review changed. Copy your notes and reload the review before saving.")
        state = report["status"]
        now = datetime.now().astimezone().isoformat(timespec="seconds")
        record = dict(old)
        if action in ("draft", "review"):
            if state in ("reviewed", "approved"):
                raise ValueError("Reopen this review before editing.")
            checks, notes, question = body.get("checks"), body.get("notes"), body.get("question")
            if (not isinstance(checks, list) or any(k not in CHECKS for k in checks)
                    or not isinstance(notes, str) or len(notes) > 5000 or not isinstance(question, bool)):
                raise ValueError("Check the review fields and limit notes to 5,000 characters.")
            record.update(notes=notes, question=question, checks=sorted(set(checks)),
                          evidence=ledger.evidence(month), references=ledger.references.get(month, {}),
                          reviewed=None, approved=None)
            if action == "review":
                if report["issues"] or question or set(checks) != set(CHECKS):
                    raise ValueError("Resolve coverage, questions and checklist items before completing the review.")
                record["reviewed"] = now
        elif action == "approve" and state == "reviewed":
            record["approved"] = now
        elif action == "reopen" and state in ("reviewed", "approved"):
            record.update(reviewed=None, approved=None, checks=[])
        else:
            raise ValueError("Invalid review transition. Refresh the review.")
        if action != "draft" or state == "changed":
            record.setdefault("events", []).append({"action": action, "time": now, "changed": state == "changed"})
        record["updated"] = now
        periods[month] = record
        _write(folder, records)
        return ledger.report(month, record)
