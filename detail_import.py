"""Stream a user-selected detail export into private, validated local storage."""
import csv
import hashlib
import os
from pathlib import Path
import tempfile
import threading

import spn_reports

MAX_BYTES = 256 * 1024 * 1024
LOCK = threading.Lock()


def digest(path):
    result = hashlib.sha256()
    with Path(path).open('rb') as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b''):
            result.update(chunk)
    return result.hexdigest()


def import_stream(stream, length, name, data_dir, known_projects):
    if not 0 < length <= MAX_BYTES:
        raise ValueError('Choose a nonempty detail CSV no larger than 256 MB.')
    if (not name or Path(name).name != name or '/' in name or '\\' in name
            or name.startswith('.') or len(name) > 220
            or any(ord(c) < 32 for c in name) or Path(name).suffix.lower() != '.csv'):
        raise ValueError('Choose a CSV file with a plain filename.')
    data_dir = Path(data_dir)
    fd, temporary = tempfile.mkstemp(prefix='.detail-upload-', dir=data_dir)
    temporary = Path(temporary)
    try:
        with os.fdopen(fd, 'wb') as target:
            remaining = length
            while remaining:
                chunk = stream.read(min(1024 * 1024, remaining))
                if not chunk:
                    raise ValueError('Upload was interrupted; select the completed CSV again.')
                target.write(chunk)
                remaining -= len(chunk)
            target.flush()
            os.fsync(target.fileno())
        info = spn_reports.find_header(temporary)
        if not info:
            raise ValueError('Expected an expenditure detail CSV, not a login page or another report.')
        projects = set()
        try:
            with temporary.open(encoding=info['encoding'], newline='') as source:
                reader = spn_reports.header_reader(source, info, strict=True)
                fields = reader.fieldnames or []
                required = ('P_PROJECT', 'PROJ_NUMBER', 'L_EXP_COST', 'NL_EXP_COST')
                if any(fields.count(k) != 1 for k in required) or 'CAT' in fields or 'BUD_COST' in fields:
                    raise ValueError('Choose the RPT007 expenditure detail CSV. For RPT3, use Choose summary CSV.')
                for row in reader:
                    if None in row or any(v is None for v in row.values()):
                        raise ValueError('Incomplete CSV row; select the completed download.')
                    project = row['PROJ_NUMBER'].strip()
                    if project:
                        if not spn_reports.PROJECT_RE.fullmatch(project):
                            raise ValueError('Invalid project number in the detail report.')
                        if known_projects and project not in known_projects:
                            raise ValueError('This detail report includes projects outside this folder’s summary. Select the matching report or PI folder.')
                        projects.add(project)
        except (csv.Error, UnicodeError):
            raise ValueError('Malformed or unreadable detail CSV; no file was imported.') from None
        if not projects:
            raise ValueError('No project rows found in the detail CSV.')
        checksum = digest(temporary)
        with LOCK:
            for existing in data_dir.glob('*.csv'):
                if existing.is_file() and existing.stat().st_size == length and digest(existing) == checksum:
                    return dict(status='unchanged', name=existing.name, projectCount=len(projects))
            dest = data_dir / name
            number = 2
            while dest.exists():
                dest = data_dir / f'{Path(name).stem} ({number}).csv'
                number += 1
            os.replace(temporary, dest)
        return dict(status='imported', name=dest.name, projectCount=len(projects))
    finally:
        temporary.unlink(missing_ok=True)
