"""Offline validation tests; no cloud access or psycopg installation required."""
import json
import unittest
from copy import deepcopy
from pathlib import Path

from database.catalog import TOPICS, content_hash, validate
from database.connection import SetupError

ROOT = Path(__file__).resolve().parents[1]


class SnapshotValidationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.snapshot = json.loads((ROOT / 'data/events.json').read_text())

    def fixture(self):
        snapshot = deepcopy(self.snapshot)
        snapshot['events'] = snapshot['events'][:1]
        return snapshot

    def test_bundled_snapshot_and_exact_topic_labels(self):
        validate(self.snapshot)
        import importlib.util
        spec = importlib.util.spec_from_file_location('refresh', ROOT / 'scripts/refresh_events.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        self.assertEqual(tuple(module.TOPICS), TOPICS)
        engine = (ROOT / 'js/engine.js').read_text()
        for topic in TOPICS:
            self.assertIn(topic, engine)

    def test_duplicate_ids_and_empty_catalog_rejected(self):
        for events in ([], [self.snapshot['events'][0]] * 2):
            snapshot = self.fixture()
            snapshot['events'] = events
            with self.assertRaises(SetupError):
                validate(snapshot)

    def test_invalid_timestamps_and_ranges_rejected(self):
        for changes in ({'start': 'not-a-date'}, {'start': '2030-01-01T12:00:00'},
                        {'end': '2000-01-01T00:00:00Z'}, {'end': None, 'allDay': True}):
            snapshot = self.fixture()
            snapshot['events'][0].update(changes)
            with self.assertRaises(SetupError):
                validate(snapshot)

    def test_invalid_classifications_rejected(self):
        for weights in ({'Arts & culture': 4}, {'Arts & culture': True}, {}):
            snapshot = self.fixture()
            snapshot['events'][0]['topicWeights'] = weights
            with self.assertRaises(SetupError):
                validate(snapshot)

    def test_unknown_fields_are_not_silently_lost(self):
        snapshot = self.fixture()
        snapshot['events'][0]['newSourceField'] = 'not supported'
        with self.assertRaises(SetupError):
            validate(snapshot)

    def test_hash_ignores_object_key_order_but_not_content(self):
        snapshot = self.fixture()
        self.assertEqual(content_hash(snapshot), content_hash(dict(reversed(list(snapshot.items())))))
        changed = deepcopy(snapshot)
        changed['events'][0]['description'] += ' edit'
        self.assertNotEqual(content_hash(snapshot), content_hash(changed))

    def test_untagged_and_null_end_event_accepted(self):
        snapshot = self.fixture()
        snapshot['events'][0].update(tags=[], topicWeights={}, topicEvidence={}, end=None, allDay=False)
        validate(snapshot)


if __name__ == '__main__':
    unittest.main()
