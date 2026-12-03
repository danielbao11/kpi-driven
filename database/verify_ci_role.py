"""Exercise CI permissions with rollback fixtures, never a live upstream refresh."""
import json
import tempfile
from copy import deepcopy
from datetime import timedelta
from pathlib import Path
from unittest.mock import patch

from .catalog import counts, import_snapshot, read_snapshot, timestamp
from .connection import ROOT, SetupError, cli, connect
from .pipeline import ingest_and_export
from .setup_ci_role import ROLE, ci_database_url


def verify():
    import psycopg
    url = ci_database_url()
    with connect(url) as conn:
        flags = conn.execute('''SELECT rolsuper, rolcreatedb, rolcreaterole, rolreplication,
            rolbypassrls FROM pg_roles WHERE rolname=current_user''').fetchone()
        if conn.execute('SELECT current_user').fetchone()[0] != ROLE or any(flags):
            raise SetupError('CI role has unexpected identity or elevated attributes.')
        if conn.execute('SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname=current_user)').fetchone():
            raise SetupError('CI role has unexpected memberships.')
        before = counts(conn)
        original = read_snapshot(conn)
        fixture = deepcopy(original)
        # Idempotency preserves original event list ordering in the existing hash.
        bundled = json.loads((ROOT / 'data/events.json').read_text())
        if {e['id']: e for e in original['events']} != {e['id']: e for e in bundled['events']}:
            raise SetupError('Permission verification expects the Phase 2 catalog; no upstream writes were attempted.')
        fixture['updatedAt'] = (timestamp(original['updatedAt']) + timedelta(seconds=1)).isoformat()
        fixture['events'][0]['description'] += ' CI rollback fixture'
        with conn.transaction(force_rollback=True):
            import_snapshot(conn, fixture)
            if counts(conn)['events'] != before['events']:
                raise SetupError('CI rollback import changed event identity unexpectedly.')
        denials = [
            'CREATE TABLE bulletin.ci_forbidden (id integer)',
            'ALTER TABLE bulletin.events ADD COLUMN ci_forbidden integer',
            'DROP TABLE bulletin.events',
            'TRUNCATE bulletin.events',
            "DELETE FROM bulletin.events WHERE id='nonexistent-ci-fixture'",
            "INSERT INTO bulletin.topics VALUES (99,'Forbidden',99)",
            "UPDATE bulletin.topics SET name='Forbidden' WHERE id=1",
            'SELECT * FROM bulletin.schema_migrations',
            'CREATE ROLE bulletin_ci_forbidden',
            'CREATE SCHEMA bulletin_ci_forbidden',
        ]
        for statement in denials:
            try:
                with conn.transaction(force_rollback=True):
                    conn.execute(statement)
            except psycopg.errors.InsufficientPrivilege:
                pass
            else:
                raise SetupError('An unauthorized CI operation was not rejected.')
        if counts(conn) != before:
            raise SetupError('CI verification changed persistent row counts.')
    # The actual pipeline, using restricted login and identical controlled input.
    with tempfile.TemporaryDirectory() as directory:
        with patch('database.pipeline.connect', side_effect=lambda: connect(url)):
            result, count = ingest_and_export(bundled, Path(directory) / 'events.json')
        if result['imported'] or count != len(bundled['events']):
            raise SetupError('Restricted pipeline did not preserve the existing catalog.')
    print('PASS: verified TLS, restricted login, rollback ingestion, actual pipeline/export, and 10 unauthorized-operation denials.')
    print(json.dumps(before, sort_keys=True))


if __name__ == '__main__':
    cli(verify)
