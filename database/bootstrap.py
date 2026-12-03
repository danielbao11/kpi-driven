"""Import bundled JSON only; never fetch, publish or change frontend files."""
import argparse
import json

from .catalog import counts, import_snapshot
from .connection import ROOT, cli, connect


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--data', type=str, default=str(ROOT / 'data/events.json'))
    args = parser.parse_args()
    with open(args.data) as stream:
        snapshot = json.load(stream)
    with connect() as conn:
        result = import_snapshot(conn, snapshot)
        print('Imported snapshot.' if result['imported'] else 'Identical snapshot already imported; no changes.')
        print(json.dumps(counts(conn), sort_keys=True))


if __name__ == '__main__':
    cli(main)
