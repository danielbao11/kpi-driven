"""Opt-in Neon integration checks: BULLETIN_LIVE_TESTS=1 python -m unittest ..."""
import importlib.util
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from copy import deepcopy
from datetime import timedelta
from io import StringIO
from pathlib import Path
from unittest.mock import patch

from database.catalog import _read_snapshot, counts, import_snapshot, read_snapshot, timestamp
from database.connection import SetupError, connect
from database.export import export_catalog
from database.initialize import initialize

ROOT = Path(__file__).resolve().parents[1]


@unittest.skipUnless(os.environ.get('BULLETIN_LIVE_TESTS') == '1', 'Explicit live database opt-in required')
class LiveDatabaseTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.conn = connect()
        cls.addClassCleanup(cls.conn.close)
        cls.original = json.loads((ROOT / 'data/events.json').read_text())
        cls.before = counts(cls.conn)
        cls.current = read_snapshot(cls.conn)
        if {e['id']: e for e in cls.current['events']} != {e['id']: e for e in cls.original['events']}:
            raise SetupError('Live checks require the bundled Phase 2 catalog; refusing writes to a different catalog.')

    def tearDown(self):
        self.assertEqual(counts(self.conn), self.before)

    def changed(self):
        snapshot = deepcopy(self.original)
        snapshot['updatedAt'] = (timestamp(snapshot['updatedAt']) + timedelta(seconds=1)).isoformat()
        return snapshot

    def test_export_round_trip_determinism_and_public_fields(self):
        with tempfile.TemporaryDirectory() as directory:
            one, two = (Path(directory) / name for name in ('one.json', 'two.json'))
            export_catalog(one, self.conn)
            export_catalog(two, self.conn)
            self.assertEqual(one.read_bytes(), two.read_bytes())
            actual = json.loads(one.read_text())
            self.assertEqual(set(actual), {'events', 'sources', 'updatedAt'})
            self.assertEqual(actual['sources'], self.original['sources'])
            self.assertEqual(actual['updatedAt'], self.original['updatedAt'])
            self.assertEqual({e['id']: e for e in actual['events']}, {e['id']: e for e in self.original['events']})
            self.assertTrue(any(not e['tags'] for e in actual['events']))

    def test_latest_normalization_round_trips_without_schema_change(self):
        spec = importlib.util.spec_from_file_location('normalized_fixture', ROOT / 'scripts/refresh_events.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        raw = {'id': 999999, 'title': 'Campus research talk (copy)',
               'date_iso': '2099-01-01T12:00:00-08:00',
               'date2_iso': '2099-01-01T13:00:00-08:00',
               'summary': '<p>' + 'Research detail in a complete sentence. ' * 30 + '</p><p>More details.</p>',
               'url': 'https://events.berkeley.edu/event/999999'}
        event = module.convert(raw)
        self.assertEqual(event['title'], 'Campus research talk')
        self.assertGreater(len(event['description']), 270)
        self.assertLessEqual(len(event['description']), 600)
        fixture = {'updatedAt': (timestamp(self.original['updatedAt']) + timedelta(seconds=1)).isoformat(),
                   'sources': self.original['sources'], 'events': [event]}
        with self.conn.transaction(force_rollback=True):
            self.assertTrue(import_snapshot(self.conn, fixture)['imported'])
            self.assertEqual(_read_snapshot(self.conn), fixture)
            self.assertFalse(import_snapshot(self.conn, fixture)['imported'])

    def test_repeated_ingestion_is_unchanged(self):
        for _ in range(2):
            self.assertFalse(import_snapshot(self.conn, self.original)['imported'])

    def test_failed_sql_ingestion_rolls_back_whole_run(self):
        snapshot = self.changed()
        snapshot['events'][-1]['description'] += '\x00'  # PostgreSQL text rejects NUL, after validation/run insertion.
        with self.assertRaises(Exception):
            import_snapshot(self.conn, snapshot)
        self.assertEqual(read_snapshot(self.conn), self.current)

    def test_incomplete_catalog_and_corrupt_noop_are_rejected(self):
        with self.conn.transaction(force_rollback=True):
            self.conn.execute('DELETE FROM bulletin.events WHERE id = %s', (self.original['events'][0]['id'],))
            with self.assertRaisesRegex(SetupError, 'row count'):
                _read_snapshot(self.conn)
        with self.conn.transaction(force_rollback=True):
            self.conn.execute('UPDATE bulletin.events SET description = %s WHERE id = %s', ('tamper fixture', self.original['events'][0]['id']))
            with self.assertRaisesRegex(SetupError, 'differs'):
                import_snapshot(self.conn, self.original)

    def test_reader_sees_complete_previous_catalog_during_uncommitted_import(self):
        snapshot = self.changed()
        snapshot['events'][0]['description'] += ' uncommitted change'
        with self.conn.transaction(force_rollback=True):
            import_snapshot(self.conn, snapshot)
            with connect() as reader:
                self.assertEqual(read_snapshot(reader), self.current)

    def test_migration_checksum_refusal(self):
        self.assertEqual(initialize(self.conn), 0)
        with self.conn.transaction(force_rollback=True):
            self.conn.execute("UPDATE bulletin.schema_migrations SET checksum = 'invalid' WHERE version = '001_initial.sql'")
            with self.assertRaisesRegex(SetupError, 'checksum'):
                initialize(self.conn)

    def test_parameterized_sql_treats_injection_as_text(self):
        snapshot = self.changed()
        title = "'; DELETE FROM bulletin.events; --"
        snapshot['events'][0]['title'] = title
        with self.conn.transaction(force_rollback=True):
            import_snapshot(self.conn, snapshot)
            self.assertEqual(self.conn.execute('SELECT title FROM bulletin.events WHERE id = %s', (snapshot['events'][0]['id'],)).fetchone()[0], title)
            self.assertEqual(counts(self.conn)['events'], self.before['events'])

    def test_pipeline_uses_live_database_without_changing_catalog(self):
        spec = importlib.util.spec_from_file_location('live_refresh', ROOT / 'scripts/refresh_events.py')
        refresh = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(refresh)
        with tempfile.TemporaryDirectory() as directory, patch.object(refresh, 'collect_snapshot', return_value=self.original), redirect_stdout(StringIO()):
            output = Path(directory) / 'events.json'
            refresh.refresh(output, database=True)
            actual = json.loads(output.read_text())
            self.assertEqual({e['id']: e for e in actual['events']}, {e['id']: e for e in self.original['events']})

    def test_read_failure_preserves_valid_output(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / 'events.json'
            export_catalog(output, self.conn)
            previous = output.read_bytes()
            with connect() as closed:
                pass
            with self.assertRaises(Exception):
                export_catalog(output, closed)
            self.assertEqual(output.read_bytes(), previous)


if __name__ == '__main__':
    unittest.main()
