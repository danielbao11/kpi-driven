"""Live integration checks. Demo records and failure fixtures are rolled back."""
import json
import uuid
from copy import deepcopy
from datetime import timedelta

from .catalog import TOPICS, counts, import_snapshot, read_snapshot, timestamp
from .connection import ROOT, SetupError, catalog_lock, cli, connect
from .initialize import initialize


def require(condition, message):
    if not condition:
        raise SetupError(message)


def normalized(snapshot):
    result = deepcopy(snapshot)
    result['events'].sort(key=lambda e: e['id'])
    return result


def constraint_checks(conn, demo_id):
    import psycopg

    statements = [
        ('primary key', psycopg.errors.UniqueViolation,
         'INSERT INTO bulletin.events SELECT * FROM bulletin.events WHERE id = %s', (demo_id,)),
        ('topic unique name', psycopg.errors.UniqueViolation,
         "INSERT INTO bulletin.topics VALUES (99, 'Research', 99)", ()),
        ('event foreign key', psycopg.errors.ForeignKeyViolation,
         'INSERT INTO bulletin.event_topics VALUES (%s, 1, 1, %s, 0)', (demo_id + '-missing', 'test')),
        ('topic foreign key', psycopg.errors.ForeignKeyViolation,
         'INSERT INTO bulletin.event_topics VALUES (%s, 99, 1, %s, 1)', (demo_id, 'test')),
        ('topic weight', psycopg.errors.CheckViolation,
         'UPDATE bulletin.event_topics SET weight = 4 WHERE event_id = %s', (demo_id,)),
        ('topic pair uniqueness', psycopg.errors.UniqueViolation,
         'INSERT INTO bulletin.event_topics SELECT * FROM bulletin.event_topics WHERE event_id = %s', (demo_id,)),
        ('title validation', psycopg.errors.CheckViolation,
         "UPDATE bulletin.events SET title = '' WHERE id = %s", (demo_id,)),
        ('timestamp timezone', psycopg.errors.CheckViolation,
         "UPDATE bulletin.events SET start_iso = '2030-01-01T12:00:00' WHERE id = %s", (demo_id,)),
        ('timestamp range', psycopg.errors.CheckViolation,
         "UPDATE bulletin.events SET end_iso = '2029-01-01T00:00:00Z' WHERE id = %s", (demo_id,)),
        ('required text', psycopg.errors.NotNullViolation,
         'UPDATE bulletin.events SET description = NULL WHERE id = %s', (demo_id,)),
    ]
    for label, expected, statement, params in statements:
        try:
            with conn.transaction():
                conn.execute(statement, params)
        except expected:
            pass
        else:
            raise SetupError('Constraint check failed: ' + label)
    return len(statements)


def verify_crud(conn):
    demo_id = 'database-demo-' + uuid.uuid4().hex
    with conn.transaction(force_rollback=True):
        catalog_lock(conn)
        conn.execute('''INSERT INTO bulletin.events
            (id, title, description, start_iso, end_iso, all_day, location, organizer, url, source, source_url)
            VALUES (%s, 'Database demo', 'Isolated verification', '2030-01-01T12:00:00-08:00',
            '2030-01-01T13:00:00-08:00', false, 'Test room', 'Test organizer',
            'https://example.invalid/event', 'Test source', 'https://example.invalid/source')''', (demo_id,))
        conn.execute('INSERT INTO bulletin.event_topics VALUES (%s, 1, 1, %s, 0)', (demo_id, 'demo'))
        row = conn.execute('SELECT start_iso, starts_at FROM bulletin.events WHERE id = %s', (demo_id,)).fetchone()
        require(row[0] == '2030-01-01T12:00:00-08:00' and row[1] == timestamp(row[0]), 'Timestamp derivation failed.')
        conn.execute("UPDATE bulletin.events SET title = 'Updated demo', start_iso = '2030-01-01T20:30:00Z' WHERE id = %s", (demo_id,))
        require(conn.execute('SELECT title, starts_at = start_iso::timestamptz FROM bulletin.events WHERE id = %s', (demo_id,)).fetchone() == ('Updated demo', True), 'Update failed.')
        checked = constraint_checks(conn, demo_id)
        conn.execute('DELETE FROM bulletin.events WHERE id = %s', (demo_id,))
        require(conn.execute('SELECT count(*) FROM bulletin.event_topics WHERE event_id = %s', (demo_id,)).fetchone()[0] == 0, 'Cascade delete failed.')
        require(conn.execute('SELECT count(*) FROM bulletin.events WHERE id = %s', (demo_id,)).fetchone()[0] == 0, 'Delete failed.')
    return checked


def verify_all(conn, snapshot):
    require(initialize(conn) == 0, 'Migrations were not already initialized.')
    require(tuple(r[0] for r in conn.execute('SELECT name FROM bulletin.topics ORDER BY display_order')) == TOPICS, 'Topic labels/order differ.')
    before = counts(conn)
    result = import_snapshot(conn, snapshot)
    require(not result['imported'] and counts(conn) == before, 'Repeated import changed database row counts.')
    require(normalized(read_snapshot(conn)) == normalized(snapshot), 'Database round trip changed an event field or snapshot metadata.')
    require(conn.execute('SELECT count(*) FROM bulletin.events WHERE starts_at <> start_iso::timestamptz OR ends_at IS DISTINCT FROM end_iso::timestamptz').fetchone()[0] == 0, 'Typed timestamp mismatch.')
    with connect() as second:
        require(normalized(read_snapshot(second)) == normalized(snapshot), 'Separate connection could not retrieve the persistent catalog.')
        with conn.transaction():
            catalog_lock(conn)
            with second.transaction():
                require(not second.execute('SELECT pg_try_advisory_xact_lock(%s)', (7262691101,)).fetchone()[0], 'Concurrent writer lock did not exclude a second connection.')
    # Exercise a genuinely changed snapshot and a simulated crash, all rolled back.
    class SimulatedFailure(Exception):
        pass
    changed = deepcopy(snapshot)
    changed['updatedAt'] = (timestamp(snapshot['updatedAt']) + timedelta(seconds=1)).isoformat()
    changed['events'][0]['description'] += ' rollback verification'
    try:
        with conn.transaction():
            import_snapshot(conn, changed)
            raise SimulatedFailure()
    except SimulatedFailure:
        pass
    require(counts(conn) == before and normalized(read_snapshot(conn)) == normalized(snapshot), 'Failed import was not fully rolled back.')
    stale = deepcopy(snapshot)
    stale['updatedAt'] = (timestamp(snapshot['updatedAt']) - timedelta(seconds=1)).isoformat()
    try:
        import_snapshot(conn, stale)
    except SetupError:
        pass
    else:
        raise SetupError('Stale snapshot was not rejected.')
    checked = verify_crud(conn)
    require(counts(conn) == before, 'Verification left demo records behind.')
    print(f'PASS: TLS, migration rerun, exact topic seed, lossless round trip, independent connection, idempotency, concurrent writer exclusion, rollback, stale rejection, CRUD, {checked} constraint checks.')
    print(json.dumps(counts(conn), sort_keys=True))


def main():
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--crud-only', action='store_true')
    args = parser.parse_args()
    with connect() as conn:
        if args.crud_only:
            checked = verify_crud(conn)
            print(f'PASS: isolated CRUD and {checked} constraint checks; demo rows rolled back.')
        else:
            verify_all(conn, json.loads((ROOT / 'data/events.json').read_text()))


if __name__ == '__main__':
    cli(main)
