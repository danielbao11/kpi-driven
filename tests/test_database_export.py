"""Offline export and pipeline regressions; live tests are explicitly opt-in."""
import importlib.util
import io
import json
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from copy import deepcopy
from pathlib import Path
from unittest.mock import patch

from database.catalog import validate
from database.connection import SetupError, cli
from database.export import export_catalog, write_snapshot

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('refresh_pipeline', ROOT / 'scripts/refresh_events.py')
refresh = importlib.util.module_from_spec(spec)
spec.loader.exec_module(refresh)


class ExportTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.output = Path(self.temp.name) / 'events.json'
        self.snapshot = json.loads((ROOT / 'data/events.json').read_text())
        self.output.write_bytes(b'previous valid output')

    def test_exact_contract_determinism_and_untagged_events(self):
        write_snapshot(self.snapshot, self.output)
        first = self.output.read_bytes()
        reordered = deepcopy(self.snapshot)
        reordered['events'].reverse()
        write_snapshot(reordered, self.output)
        self.assertEqual(first, self.output.read_bytes())
        actual = json.loads(first)
        self.assertEqual(set(actual), {'updatedAt', 'sources', 'events'})
        self.assertEqual(actual['sources'], self.snapshot['sources'])
        self.assertEqual(actual['updatedAt'], self.snapshot['updatedAt'])
        self.assertEqual({e['id']: e for e in actual['events']}, {e['id']: e for e in self.snapshot['events']})
        self.assertTrue(any(not e['tags'] for e in actual['events']))

    def test_failed_database_read_preserves_output(self):
        with patch('database.export.read_snapshot', side_effect=RuntimeError('database unavailable')):
            with self.assertRaises(RuntimeError):
                export_catalog(self.output, object())
        self.assertEqual(self.output.read_bytes(), b'previous valid output')

    def test_failed_validation_preserves_output(self):
        broken = deepcopy(self.snapshot)
        broken['events'] = []
        with self.assertRaises(SetupError):
            write_snapshot(broken, self.output)
        self.assertEqual(self.output.read_bytes(), b'previous valid output')

    def test_failed_atomic_replace_preserves_output_and_cleans_temporary(self):
        with patch('database.export.os.replace', side_effect=OSError('disk failure')):
            with self.assertRaises(OSError):
                write_snapshot(self.snapshot, self.output)
        self.assertEqual(self.output.read_bytes(), b'previous valid output')
        self.assertEqual(list(self.output.parent.iterdir()), [self.output])

    def test_offset_chronology_and_tie_breaker(self):
        fixture = deepcopy(self.snapshot)
        base = fixture['events'][0]
        fixture['events'] = []
        for ident, start in [('b', '2030-01-01T12:00:00-08:00'), ('c', '2030-01-01T19:00:00Z'), ('a', '2030-01-01T20:00:00Z')]:
            event = deepcopy(base)
            event.update(id=ident, start=start, end=None, allDay=False)
            fixture['events'].append(event)
        write_snapshot(fixture, self.output)
        self.assertEqual([e['id'] for e in json.loads(self.output.read_text())['events']], ['c', 'a', 'b'])

    def test_sanitized_cli_error_does_not_print_exception(self):
        secret = 'private-dsn-secret'
        def fail():
            raise RuntimeError(secret)
        stderr = io.StringIO()
        with redirect_stderr(stderr), self.assertRaises(SystemExit):
            cli(fail)
        self.assertNotIn(secret, stderr.getvalue())


class PipelineTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.output = Path(self.temp.name) / 'events.json'
        self.output.write_text('previous output')
        self.row = {'id': 101, 'title': 'Robotics talk', 'date_iso': '2099-01-01T12:00:00-08:00',
                    'date2_iso': '2099-01-01T13:00:00-08:00', 'url': 'https://events.berkeley.edu/event/101'}

    def test_json_mode_reuses_normalizer_without_database(self):
        page = {'data': [self.row], 'meta': {'total_pages': 1}}
        with patch.object(refresh, 'read_page', return_value=page), patch('database.pipeline.connect') as connect, redirect_stdout(io.StringIO()):
            refresh.refresh(self.output)
        connect.assert_not_called()
        snapshot = json.loads(self.output.read_text())
        validate(snapshot)
        self.assertEqual(snapshot['events'][0], refresh.convert(self.row))

    def test_database_mode_passes_normalized_snapshot_to_database(self):
        page = {'data': [self.row], 'meta': {'total_pages': 1}}
        with patch.object(refresh, 'read_page', return_value=page), patch('database.pipeline.ingest_and_export', return_value=({'imported': True}, 1)) as pipeline, redirect_stdout(io.StringIO()):
            refresh.refresh(self.output, database=True)
        snapshot, output = pipeline.call_args.args
        self.assertEqual(snapshot['events'][0], refresh.convert(self.row))
        self.assertEqual(output, self.output)

    def test_partial_or_invalid_upstream_never_reaches_database(self):
        cases = [
            [{'data': [self.row], 'meta': {'total_pages': 2}}, RuntimeError('page two failed')],
            [{'data': [self.row], 'meta': {'total_pages': 2}}, {'data': [self.row], 'meta': {'total_pages': 3}}],
            [{'data': [], 'meta': {'total_pages': 1}}],
            [{'data': [self.row], 'meta': {'total_pages': 2}}, {'data': [], 'meta': {'total_pages': 2}}],
            [{'data': [self.row], 'meta': {'total_pages': '1'}}],
            [{'data': [self.row], 'meta': {'total_pages': 101}}],
        ]
        for pages in cases:
            with self.subTest(pages=len(pages)), patch.object(refresh, 'read_page', side_effect=pages), patch('database.pipeline.ingest_and_export') as pipeline:
                with self.assertRaises((RuntimeError, ValueError)):
                    refresh.refresh(self.output, database=True)
                pipeline.assert_not_called()
                self.assertEqual(self.output.read_text(), 'previous output')

    def test_unavailable_database_preserves_output(self):
        page = {'data': [self.row], 'meta': {'total_pages': 1}}
        with patch.object(refresh, 'read_page', return_value=page), patch('database.pipeline.connect', side_effect=RuntimeError('unavailable')):
            with self.assertRaises(RuntimeError):
                refresh.refresh(self.output, database=True)
        self.assertEqual(self.output.read_text(), 'previous output')


if __name__ == '__main__':
    unittest.main()
