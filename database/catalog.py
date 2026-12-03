"""Validated, transactionally serialized snapshot import and lossless readback."""
import hashlib
import json
import re
from datetime import datetime
from urllib.parse import urlsplit

from .connection import SetupError, catalog_lock

TOPICS = ('AI & technology', 'Research', 'Careers', 'Entrepreneurship',
          'Arts & culture', 'Workshops', 'Free food')
TEXT_FIELDS = ('id', 'title', 'description', 'start', 'location', 'organizer',
               'url', 'source', 'sourceUrl')
FIELDS = set(TEXT_FIELDS) | {'end', 'allDay', 'tags', 'topicWeights', 'topicEvidence'}
COLUMNS = ('id', 'title', 'description', 'start_iso', 'end_iso', 'all_day',
           'location', 'organizer', 'url', 'source', 'source_url')
KEYS = ('id', 'title', 'description', 'start', 'end', 'allDay',
        'location', 'organizer', 'url', 'source', 'sourceUrl')


def timestamp(value):
    if not isinstance(value, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})', value):
        raise ValueError('timestamp')
    result = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if result.utcoffset() is None:
        raise ValueError('timezone')
    return result


def validate(snapshot):
    try:
        if not isinstance(snapshot, dict) or set(snapshot) != {'updatedAt', 'sources', 'events'}:
            raise ValueError('shape')
        timestamp(snapshot['updatedAt'])
        if not isinstance(snapshot['sources'], list) or not snapshot['sources']:
            raise ValueError('sources')
        for source in snapshot['sources']:
            if not isinstance(source, dict) or not all(isinstance(source.get(k), str) for k in ('name', 'url')):
                raise ValueError('source')
        if not isinstance(snapshot['events'], list) or not snapshot['events']:
            raise ValueError('empty catalog')
        seen = set()
        for event in snapshot['events']:
            if not isinstance(event, dict) or set(event) != FIELDS:
                raise ValueError('event shape')
            if not all(isinstance(event[k], str) for k in TEXT_FIELDS):
                raise ValueError('text')
            if not event['id'].strip() or not event['title'].strip() or event['id'] in seen:
                raise ValueError('identity')
            seen.add(event['id'])
            start = timestamp(event['start'])
            end = timestamp(event['end']) if event['end'] is not None else None
            if type(event['allDay']) is not bool or (end and end < start):
                raise ValueError('range')
            if event['allDay'] and (not end or end <= start):
                raise ValueError('all day range')
            for key in ('url', 'sourceUrl'):
                url = urlsplit(event[key])
                if url.scheme not in ('http', 'https') or not url.netloc:
                    raise ValueError('url')
            tags, weights, evidence = event['tags'], event['topicWeights'], event['topicEvidence']
            if not isinstance(tags, list) or any(not isinstance(t, str) for t in tags):
                raise ValueError('tags')
            if len(set(tags)) != len(tags) or not set(tags) <= set(TOPICS):
                raise ValueError('topics')
            if not isinstance(weights, dict) or not isinstance(evidence, dict) or set(weights) != set(tags) or set(evidence) != set(tags):
                raise ValueError('classification')
            for tag in tags:
                if type(weights[tag]) is not int or not 1 <= weights[tag] <= 3 or not isinstance(evidence[tag], str):
                    raise ValueError('evidence')
    except (ValueError, TypeError, KeyError, AttributeError):
        raise SetupError('Invalid snapshot: check fields, unique IDs, offset timestamps, ranges and topic classifications.') from None
    return snapshot


def content_hash(snapshot):
    return hashlib.sha256(json.dumps(snapshot, sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()


def import_snapshot(conn, snapshot):
    from psycopg import sql
    from psycopg.types.json import Jsonb

    validate(snapshot)
    digest = content_hash(snapshot)
    with conn.transaction():
        catalog_lock(conn)
        # Same connection/lock is used by initializer and all catalog writers.
        latest = conn.execute("SELECT id, content_hash, snapshot_updated_at FROM bulletin.ingestion_runs WHERE status = 'succeeded' ORDER BY id DESC LIMIT 1").fetchone()
        if latest and latest[1] == digest:
            stored = _read_snapshot(conn)
            if (stored['updatedAt'] != snapshot['updatedAt'] or stored['sources'] != snapshot['sources']
                    or {e['id']: e for e in stored['events']} != {e['id']: e for e in snapshot['events']}):
                raise SetupError('Stored catalog differs from its imported snapshot; refusing an idempotent no-op.')
            return {'run_id': latest[0], 'imported': False}
        if latest and timestamp(snapshot['updatedAt']) <= timestamp(latest[2]):
            raise SetupError('Snapshot is not newer than the successful catalog; refusing rollback or equal-time replacement.')
        run_id = conn.execute("""INSERT INTO bulletin.ingestion_runs
            (status, snapshot_updated_at, sources, event_count, content_hash)
            VALUES ('running', %s, %s, %s, %s) RETURNING id""",
            (snapshot['updatedAt'], Jsonb(snapshot['sources']), len(snapshot['events']), digest)).fetchone()[0]
        topic_ids = dict(conn.execute('SELECT name, id FROM bulletin.topics').fetchall())
        if set(topic_ids) != set(TOPICS):
            raise SetupError('Topic seed differs from the seven supported categories.')
        columns = sql.SQL(', ').join(map(sql.Identifier, COLUMNS))
        assignments = sql.SQL(', ').join(sql.SQL('{} = EXCLUDED.{}').format(sql.Identifier(c), sql.Identifier(c)) for c in COLUMNS[1:])
        statement = sql.SQL('''INSERT INTO bulletin.events ({}, last_seen_run_id)
            VALUES ({}, %s) ON CONFLICT (id) DO UPDATE SET {},
            last_seen_run_id = EXCLUDED.last_seen_run_id,
            updated_at = CASE WHEN ({}) IS DISTINCT FROM ({}) THEN now() ELSE bulletin.events.updated_at END''').format(
                columns, sql.SQL(', ').join(sql.Placeholder() for _ in COLUMNS), assignments,
                sql.SQL(', ').join(sql.SQL('bulletin.events.{}').format(sql.Identifier(c)) for c in COLUMNS[1:]),
                sql.SQL(', ').join(sql.SQL('EXCLUDED.{}').format(sql.Identifier(c)) for c in COLUMNS[1:]))
        with conn.cursor() as cur:
            cur.executemany(statement, [tuple(event[k] for k in KEYS) + (run_id,) for event in snapshot['events']])
            cur.executemany('DELETE FROM bulletin.event_topics WHERE event_id = %s', [(e['id'],) for e in snapshot['events']])
            rows = [(e['id'], topic_ids[tag], e['topicWeights'][tag], e['topicEvidence'][tag], i)
                    for e in snapshot['events'] for i, tag in enumerate(e['tags'])]
            if rows:
                cur.executemany('INSERT INTO bulletin.event_topics(event_id, topic_id, weight, evidence, position) VALUES (%s, %s, %s, %s, %s)', rows)
        conn.execute("UPDATE bulletin.ingestion_runs SET status = 'succeeded', finished_at = clock_timestamp() WHERE id = %s", (run_id,))
    return {'run_id': run_id, 'imported': True}


def read_snapshot(conn):
    # A dedicated repeatable-read transaction keeps metadata, events and topics coherent.
    with conn.transaction():
        conn.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        return _read_snapshot(conn)


def _read_snapshot(conn):
    """Caller owns the transaction; used under the import lock for no-op checks."""
    meta = conn.execute("SELECT id, snapshot_updated_at, sources, event_count FROM bulletin.ingestion_runs WHERE status = 'succeeded' ORDER BY id DESC LIMIT 1").fetchone()
    if not meta:
        raise SetupError('No successful catalog has been imported.')
    events = {}
    query = 'SELECT ' + ', '.join(COLUMNS) + ' FROM bulletin.events WHERE last_seen_run_id = %s ORDER BY starts_at, title, id'
    for row in conn.execute(query, (meta[0],)):
        event = dict(zip(KEYS, row))
        event.update(tags=[], topicWeights={}, topicEvidence={})
        events[event['id']] = event
    for event_id, name, weight, evidence in conn.execute('''SELECT et.event_id, t.name, et.weight, et.evidence
        FROM bulletin.event_topics et JOIN bulletin.topics t ON t.id = et.topic_id
        JOIN bulletin.events e ON e.id = et.event_id WHERE e.last_seen_run_id = %s
        ORDER BY et.event_id, et.position''', (meta[0],)):
        event = events[event_id]
        event['tags'].append(name)
        event['topicWeights'][name] = weight
        event['topicEvidence'][name] = evidence
    if len(events) != meta[3]:
        raise SetupError('Stored catalog row count differs from successful ingestion; refusing partial export.')
    snapshot = {'updatedAt': meta[1], 'sources': meta[2], 'events': list(events.values())}
    validate(snapshot)
    return snapshot


def counts(conn):
    return {name: conn.execute('SELECT count(*) FROM bulletin.' + name).fetchone()[0]
            for name in ('events', 'topics', 'event_topics', 'ingestion_runs')}
