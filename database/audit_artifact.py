"""Reject nonpublic files and credential material before Pages artifact upload."""
import argparse
import os
import re
from urllib.parse import urlsplit, unquote
from pathlib import Path

from .catalog import validate
from .connection import SetupError, cli

ALLOWED = {'index.html', 'style.css', 'assets', 'js', 'data', 'feeds', 'manifest.webmanifest', 'sw.js'}


def audit(root, secret=''):
    import json
    root = Path(root)
    if not root.is_dir() or {p.name for p in root.iterdir()} - ALLOWED:
        raise SetupError('Artifact has unexpected root files; refusing upload.')
    patterns = [rb'postgres(?:ql)?://', rb'-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----', rb'DATABASE_URL\s*=']
    forbidden = {'.env', '.git', '.venv', '__pycache__'}
    needles = [secret.encode()] if secret else []
    if secret:
        if secret.startswith(('postgres://', 'postgresql://')):
            password = unquote(urlsplit(secret).password or '')
        else:
            from psycopg.conninfo import conninfo_to_dict
            password = conninfo_to_dict(secret).get('password')
        if password:
            needles.append(password.encode())
    for path in root.rglob('*'):
        if path.is_symlink() or any(part in forbidden or part.startswith('.env.') for part in path.relative_to(root).parts):
            raise SetupError('Artifact contains a forbidden path or symlink; refusing upload.')
        if path.is_file():
            if path.suffix in ('.py', '.pyc', '.sql', '.pem', '.key'):
                raise SetupError('Artifact contains private implementation files; refusing upload.')
            data = path.read_bytes()
            if any(needle in data for needle in needles) or any(re.search(pattern, data, re.I) for pattern in patterns):
                raise SetupError('Artifact credential scan failed; no matching values were logged.')
    validate(json.loads((root / 'data/events.json').read_text()))
    print('PASS: artifact allowlist, symlink checks, credential scan and catalog validation.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--site', type=Path, required=True)
    args = parser.parse_args()
    audit(args.site, os.environ.get('DATABASE_URL', ''))


if __name__ == '__main__':
    cli(main)
