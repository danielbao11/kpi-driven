"""Regression tests for the campus calendar importer. Run: python3 -m unittest discover tests"""
import importlib.util
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "refresh_events", Path(__file__).resolve().parents[1] / "scripts" / "refresh_events.py"
)
refresh_events = importlib.util.module_from_spec(spec)
spec.loader.exec_module(refresh_events)
convert = refresh_events.convert


def row(**overrides):
    base = {
        "id": 101,
        "title": "Robotics Talk",
        "date_iso": "2026-12-03T16:00:00-08:00",
        "date2_iso": "2026-12-03T17:00:00-08:00",
        "location": "Soda Hall",
        "group_title": "EECS",
        "url": "https://events.berkeley.edu/eecs/event/101",
    }
    base.update(overrides)
    return base


class ConvertTests(unittest.TestCase):
    def test_canceled_and_untitled_rows_are_skipped(self):
        self.assertIsNone(convert(row(is_canceled=True)))
        self.assertIsNone(convert(row(title="")))
        self.assertIsNone(convert(row(date_iso=None)))

    def test_all_day_end_is_exclusive_next_midnight(self):
        event = convert(row(is_all_day=True, date_iso="2026-12-03T00:00:00-08:00",
                            date2_iso="2026-12-05T00:00:00-08:00"))
        self.assertTrue(event["allDay"])
        self.assertEqual(event["end"], "2026-12-06T00:00:00-08:00")

    def test_title_evidence_outweighs_body(self):
        event = convert(row(description="<p>Join our research group.</p>"))
        self.assertEqual(event["topicWeights"]["AI & technology"], 3)
        self.assertEqual(event["topicEvidence"]["AI & technology"], "Robotics")
        self.assertEqual(event["topicWeights"]["Research"], 1)

    def test_free_food_needs_affirmative_wording_and_free_admission(self):
        self.assertNotIn("Free food", convert(row(description="Free admission. Lunch hour talk."))["tags"])
        self.assertIn("Free food", convert(row(description="Pizza will be provided."))["tags"])
        self.assertNotIn("Free food", convert(row(description="Pizza will be provided.", cost="$15"))["tags"])

    def test_room_is_appended_once(self):
        self.assertEqual(convert(row(custom_room="Room 306"))["location"], "Soda Hall, Room 306")
        self.assertEqual(convert(row(location="Soda Hall Room 306", custom_room="room 306"))["location"],
                         "Soda Hall Room 306")

    def test_unsafe_url_falls_back_to_canonical_listing(self):
        event = convert(row(url="javascript:alert(1)"))
        self.assertEqual(event["url"], "https://events.berkeley.edu/live/events/101")

    def test_markup_is_stripped_and_long_text_excerpted(self):
        event = convert(row(summary="<b>Hello</b>&amp; welcome " + "word " * 200))
        self.assertTrue(event["description"].startswith("Hello& welcome"))
        self.assertLessEqual(len(event["description"]), 600)
        self.assertTrue(event["description"].endswith("…"))

    def test_long_descriptions_end_at_a_full_sentence(self):
        sentence = "This sentence describes the event in useful detail. "
        event = convert(row(summary=sentence * 20))
        self.assertTrue(event["description"].endswith("detail."))
        self.assertLessEqual(len(event["description"]), 600)

    def test_line_breaks_become_sentence_breaks_in_descriptions(self):
        event = convert(row(summary="<p>RSVP to get the Zoom link</p><p>This workshop covers AI.</p>"))
        self.assertEqual(event["description"], "RSVP to get the Zoom link. This workshop covers AI.")
        event = convert(row(summary="Speakers:<br>Ada Lovelace<br>Alan Turing"))
        self.assertEqual(event["description"], "Speakers: Ada Lovelace. Alan Turing")

    def test_locations_are_not_given_sentence_breaks(self):
        self.assertEqual(convert(row(location="Soda Hall<br>Room 306"))["location"], "Soda Hall Room 306")

    def test_editor_copy_suffix_is_removed_from_titles(self):
        self.assertEqual(convert(row(title="Exhibit | Time Capsules (copy)"))["title"], "Exhibit | Time Capsules")
        self.assertEqual(convert(row(title="Copy Editing Workshop"))["title"], "Copy Editing Workshop")


if __name__ == "__main__":
    unittest.main()
