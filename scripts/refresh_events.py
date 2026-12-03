#!/usr/bin/env python3
"""Import the next 35 days of public UC Berkeley Events into a static snapshot."""
import argparse
import hashlib
import html
import json
import re
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

CAMPUS = "https://events.berkeley.edu"
SOURCE = {"name": "UC Berkeley Events", "url": CAMPUS + "/"}
DATA = Path(__file__).resolve().parents[1] / "data" / "events.json"
FIELDS = "group_title,tags,event_types,location,custom_room,summary,description,status"
LOCAL = ZoneInfo("America/Los_Angeles")
# Each topic must have affirmative evidence in the listing. Generic "free" does
# not mean food, and a lunch hour printed in an event's schedule does not qualify.
TOPICS = {
    "AI & technology": r"\b(ai|ml|artificial intelligence|machine learning|neural networks?|deep learning|robot(?:ic)?s?|computer science|cybersecurity|data scien(?:ce|tists?)|algorithms?|software|semiconductors?|computing|quantum computation|electrical engineering|data centers?|computer vision)\b",
    "Research": r"\b(research(?:er|ers)?|dissertation|colloqui(?:um|a)|seminars?|postdoc|thesis|scholarly)\b",
    "Careers": r"\b(careers?|internships?|recruit(?:ment|ers?|ing)|job(?:s| fair)?|résumé|resume workshop|hiring|professional development|networking|application tips|information sessions?)\b",
    "Entrepreneurship": r"\b(entrepreneur(?:s|ship|ial)?|start[ -]?ups?|founders?|venture capital|accelerators?|pitch competition|incubators?)\b",
    "Arts & culture": r"\b(arts?|artists?|exhibits?|exhibitions?|concerts?|films?|cinema|theat(?:re|er)|music|literature|poetry|dance|culture|cultural|museum)\b",
    "Workshops": r"\b(workshops?|hands[ -]on|tutorials?|training sessions?|masterclass|clinics?)\b",
    "Free food": r"\b(free (?:food|snacks?|lunch|dinner|breakfast|coffee|refreshments|pizza)|(?:lunch|food|snacks?|dinner|breakfast|pizza|refreshments) (?:will be |are |is )?(?:provided|served)|complimentary (?:food|refreshments|lunch)|light refreshments served)\b"
}
TOPICS = {topic: re.compile(pattern, re.I) for topic, pattern in TOPICS.items()}


BLOCKS = {"p", "br", "div", "li", "h1", "h2", "h3", "h4", "h5", "h6", "tr"}


class ReadText(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []

    def handle_starttag(self, tag, attrs):
        if tag in BLOCKS:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in BLOCKS:
            self.parts.append("\n")

    def handle_data(self, data):
        self.parts.append(data)


def plain(value, sentences=False):
    """Flatten markup to one line. With sentences=True, a paragraph or line
    break that ends without punctuation becomes a sentence break, so
    "RSVP for the link<br>This workshop" reads "RSVP for the link. This workshop"."""
    if not value:
        return ""
    parser = ReadText()
    parser.feed(str(value))
    # Some teams paste an en/em dash directly against a word.
    text = html.unescape("".join(parser.parts)).replace("—", " - ")
    blocks = [" ".join(block.split()) for block in text.split("\n")]
    blocks = [block for block in blocks if block]
    if not sentences:
        return " ".join(blocks)
    result = ""
    for block in blocks:
        if result:
            ends = re.search(r"[.!?:;…,\-–(\[\"“'‘/]$", result)
            result += " " if ends else ". "
        result += block
    return result


def excerpt(text, limit=600):
    """Keep enough of a description for a two-sentence email summary and the
    details panel. Prefer ending at a full sentence over cutting one off."""
    if len(text) <= limit:
        return text
    head = text[:limit]
    sentence_end = max(head.rfind(". "), head.rfind("! "), head.rfind("? "))
    if sentence_end >= limit // 2:
        return head[:sentence_end + 1]
    return text[:limit - 1].rsplit(" ", 1)[0].rstrip(" .,;:-") + "…"


def convert(row):
    if row.get("is_canceled") or not row.get("title") or not row.get("date_iso"):
        return None
    start = datetime.fromisoformat(row["date_iso"]).astimezone(LOCAL)
    end = datetime.fromisoformat(row["date2_iso"]).astimezone(LOCAL) if row.get("date2_iso") else None
    all_day = bool(row.get("is_all_day"))
    if all_day:
        # The source labels the final calendar day inclusively. Store an
        # exclusive boundary so the ranking and calendar export agree.
        end = (end or start).replace(hour=0, minute=0, second=0) + timedelta(days=1)
    # Organizers who duplicate a listing in the calendar editor can leave its
    # "(copy)" suffix in the published title.
    title = re.sub(r"\s*\((?:copy|copy \d+)\)$", "", plain(row["title"]), flags=re.I)
    summary = plain(row.get("summary"), sentences=True)
    details = plain(row.get("description"), sentences=True)
    organizer = plain(row.get("group_title")) or SOURCE["name"]
    labels = " ".join(plain(label) for key in ("tags", "event_types") for label in (row.get(key) or []))
    # Introductions and boilerplate often describe an invited speaker's past
    # career. Prefer the title, official categories and opening overview.
    topic_weights = {}
    evidence_terms = {}
    for topic, pattern in TOPICS.items():
        overview = " ".join([summary[:520], details[:520]])
        # Refreshments are generally mentioned in the logistics at the end.
        if topic == "Free food":
            if re.search(r"\$[1-9]|paid admission", plain(row.get("cost")), re.I):
                continue
            overview = summary + " " + details
        for weight, text in ((3, title), (2, labels), (1, overview)):
            match = pattern.search(text)
            if match:
                topic_weights[topic] = weight
                evidence_terms[topic] = match[0]
                break
    tags = list(topic_weights)
    url = row.get("url") or ""
    parsed = urlsplit(url)
    if parsed.scheme not in {"https", "http"} or not parsed.hostname:
        url = f"{CAMPUS}/live/events/{row['id']}"
    canonical = f"{CAMPUS}/live/events/{row['id']}"
    location = plain(row.get("location"))
    room = plain(row.get("custom_room"))
    if room and room.casefold() not in location.casefold():
        location = ", ".join(filter(None, [location, room]))
    uid = hashlib.sha256(f"{title.casefold()}|{start.isoformat()}".encode()).hexdigest()[:18]
    return {
        "id": uid, "title": title, "description": excerpt(summary or details),
        "start": start.isoformat(), "end": end.isoformat() if end else None, "allDay": all_day,
        "location": location or ("Online" if row.get("is_online") else "See event listing"),
        "organizer": organizer, "url": url, "source": SOURCE["name"],
        "sourceUrl": canonical, "tags": tags, "topicWeights": topic_weights, "topicEvidence": evidence_terms,
    }


def read_page(url):
    data = subprocess.check_output([
        "curl", "--fail", "--silent", "--show-error", "--location", "--max-time", "35",
        "--retry", "2", "--user-agent", "BerkeleyBulletin/1.0 (public campus event reader)", url
    ])
    page = json.loads(data)
    if not isinstance(page.get("data"), list) or "total_pages" not in page.get("meta", {}):
        raise ValueError("Unexpected calendar format")
    return page


def collect_snapshot():
    now = datetime.now(timezone.utc)
    start = now.astimezone(LOCAL).date()
    stop = start + timedelta(days=35)
    base = f"{CAMPUS}/live/json/events/start_date/{start}/end_date/{stop}/response_fields/{FIELDS}"
    records = {}
    page_num = 1
    expected_pages = None
    while True:
        page = read_page(f"{base}?page={page_num}")
        total_pages = page.get("meta", {}).get("total_pages")
        if (type(total_pages) is not int or not 1 <= total_pages <= 100
                or not isinstance(page.get("data"), list)):
            raise ValueError("Invalid calendar pagination; preserving previous catalog")
        if expected_pages is None:
            expected_pages = total_pages
        elif total_pages != expected_pages:
            raise ValueError("Calendar pagination changed during refresh; preserving previous catalog")
        if expected_pages > 1 and not page["data"]:
            raise ValueError("Empty page in a paginated calendar; preserving previous catalog")
        for raw in page["data"]:
            event = convert(raw)
            if not event:
                continue
            if datetime.fromisoformat(event["end"] or event["start"]) < now:
                continue
            prev = records.get(event["id"])
            if prev:
                weights = {topic: max(event["topicWeights"].get(topic, 0), prev["topicWeights"].get(topic, 0)) for topic in TOPICS}
                evidence = {}
                for topic, weight in weights.items():
                    if weight:
                        source = max((prev, event), key=lambda item: item["topicWeights"].get(topic, 0))
                        evidence[topic] = source["topicEvidence"][topic]
                # A department may cross-list another team's event with fewer details.
                event = max((prev, event), key=lambda e: (
                    e["location"] != "See event listing", len(e["description"])
                ))
                event["topicWeights"] = {topic: weight for topic, weight in weights.items() if weight}
                event["tags"] = list(event["topicWeights"])
                event["topicEvidence"] = evidence
            records[event["id"]] = event
        if page_num >= expected_pages:
            break
        page_num += 1
        if page_num > 100:
            raise RuntimeError("Calendar exceeded pagination limit; preserving snapshot")
    if not records:
        raise ValueError("Calendar yielded no upcoming events; preserving previous snapshot")
    events = sorted(records.values(), key=lambda e: (e["start"], e["title"]))
    payload = {"updatedAt": now.isoformat(timespec="seconds"), "sources": [SOURCE], "events": events}
    return payload


def refresh(destination, database=False):
    # Both modes share the same upstream fetching and normalization above.
    payload = collect_snapshot()
    # Script invocation adds scripts/ rather than the repository root to sys.path.
    root = str(Path(__file__).resolve().parents[1])
    if root not in sys.path:
        sys.path.insert(0, root)
    if database:
        from database.pipeline import ingest_and_export
        result, count = ingest_and_export(payload, destination)
        state = "Imported" if result["imported"] else "Reused"
        print(f"{state} database catalog; exported {count} events atomically.")
    else:
        from database.export import write_snapshot
        count = write_snapshot(payload, destination)
        print(f"Imported {count} future or ongoing listings into JSON.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=DATA)
    parser.add_argument("--database", action="store_true", help="Ingest into PostgreSQL, then atomically export JSON; requires DATABASE_URL and psycopg")
    args = parser.parse_args()
    refresh(args.output, database=args.database)


if __name__ == "__main__":
    root = str(Path(__file__).resolve().parents[1])
    if root not in sys.path:
        sys.path.insert(0, root)
    from database.connection import cli
    cli(main)
