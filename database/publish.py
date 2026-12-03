"""Pages catalog preparation: explicit refresh modes and validated recovery."""
import argparse
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.parse import urljoin, urlsplit
from urllib.request import Request, urlopen

from .catalog import timestamp, validate
from .connection import ROOT, SetupError, cli
from .export import write_snapshot

MAX_BYTES = 5 * 1024 * 1024


def run_command(command):
    try:
        # Never replay child stderr/stdout: it can include connection diagnostics.
        result = subprocess.run(command, capture_output=True, timeout=90 if 'database.export' in command else 180)
        return result.returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def download_snapshot(site_base):
    parsed = urlsplit(site_base)
    if parsed.scheme != 'https' and not (parsed.scheme == 'http' and parsed.hostname in ('localhost', '127.0.0.1')):
        raise SetupError('Published recovery requires HTTPS.')
    if parsed.username or parsed.password:
        raise SetupError('Recovery URLs cannot contain credentials.')
    url = urljoin(site_base.rstrip('/') + '/', 'data/events.json')
    with urlopen(Request(url, headers={'User-Agent': 'BerkeleyBulletin/recovery'}), timeout=20) as response:
        data = response.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise SetupError('Published catalog exceeds recovery size limit.')
    return json.loads(data)


def prepare_catalog(output, site_base, *, configured, allow_refresh=False,
                    bundled=ROOT / 'data/events.json', runner=run_command,
                    downloader=download_snapshot):
    def report(status, snapshot):
        count = write_snapshot(snapshot, output)
        print(f'catalog_status={status} events={count} updatedAt={snapshot["updatedAt"]}')
        return status

    with tempfile.TemporaryDirectory(prefix='bulletin-catalog-') as directory:
        candidate = Path(directory) / 'events.json'
        refresh = [sys.executable, str(ROOT / 'scripts/refresh_events.py'), '--output', str(candidate)]
        export = [sys.executable, '-m', 'database.export', '--output', str(candidate)]
        if configured:
            command = refresh + ['--database'] if allow_refresh else export
            status = 'REFRESH_DATABASE' if allow_refresh else 'EXPORT_ONLY_DATABASE'
        else:
            command, status = refresh, 'REFRESH_JSON_NO_SECRET'
            print('DATABASE_URL is not configured; using the original JSON-only refresh mode.')
        export_only_snapshot = None
        if runner(command):
            try:
                snapshot = json.loads(candidate.read_text())
                validate(snapshot)
            except (OSError, ValueError, SetupError):
                pass
            else:
                if status == 'EXPORT_ONLY_DATABASE':
                    export_only_snapshot = snapshot
                else:
                    return report(status, snapshot)
        if export_only_snapshot is None:
            print('::warning::Catalog preparation failed; trying validated recovery. No empty output will be published.')
        else:
            print('Read-only database export validated; checking published/bundled snapshots to prevent catalog rollback.')
        recovered = [('EXPORT_ONLY_DATABASE', export_only_snapshot)] if export_only_snapshot is not None else []
        # Covers a committed import whose first export failed, and upstream failures.
        if configured and allow_refresh:
            candidate.unlink(missing_ok=True)
            if runner(export):
                try:
                    snapshot = json.loads(candidate.read_text())
                    validate(snapshot)
                    recovered.append(('FALLBACK_DATABASE', snapshot))
                except (OSError, ValueError, SetupError):
                    pass
        try:
            snapshot = downloader(site_base)
            validate(snapshot)
            recovered.append(('FALLBACK_PUBLISHED', snapshot))
        except Exception:
            print('::warning::Published snapshot recovery unavailable or invalid.')
        try:
            snapshot = json.loads(Path(bundled).read_text())
            validate(snapshot)
            recovered.append(('FALLBACK_BUNDLED', snapshot))
        except (OSError, ValueError, SetupError):
            pass
        if not recovered:
            raise SetupError('No valid catalog is available; refusing deployment.')
        # Prefer the freshest validated source; ties keep DB, published, bundled order.
        status, snapshot = max(recovered, key=lambda item: timestamp(item[1]['updatedAt']))
        return report(status, snapshot)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--site-base', required=True)
    args = parser.parse_args()
    prepare_catalog(args.output, args.site_base,
                    configured=bool(os.environ.get('DATABASE_URL', '').strip()),
                    allow_refresh=os.environ.get('ALLOW_DATABASE_REFRESH') == '1')


if __name__ == '__main__':
    cli(main)
