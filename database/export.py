"""Export the latest validated PostgreSQL catalog to the existing JSON contract."""
import argparse
import json
import os
import tempfile
from pathlib import Path

from .catalog import read_snapshot, timestamp, validate
from .connection import cli, connect


def write_snapshot(snapshot, output):
    """Validate/serialize first; replace only after a complete same-directory write."""
    validate(snapshot)
    # Python ordering avoids database collation differences; typed dates handle offsets.
    public = {key: snapshot[key] for key in ('updatedAt', 'sources')}
    public['events'] = sorted(snapshot['events'], key=lambda e: (timestamp(e['start']), e['title'], e['id']))
    payload = (json.dumps(public, ensure_ascii=False, separators=(',', ':'), sort_keys=True) + '\n').encode('utf8')
    output = Path(output)
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=output.parent, prefix='.' + output.name + '.', delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(payload)
            stream.flush()
            os.fsync(stream.fileno())
        temporary.chmod(0o644)
        os.replace(temporary, output)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    return len(public['events'])


def export_catalog(output, conn=None):
    if conn is None:
        with connect() as database:
            snapshot = read_snapshot(database)
    else:
        snapshot = read_snapshot(conn)
    return write_snapshot(snapshot, output)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    count = export_catalog(args.output)
    print(f'Exported {count} events atomically.')


if __name__ == '__main__':
    cli(main)
