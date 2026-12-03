-- Owner-run only. Never run this file in GitHub Actions.
GRANT USAGE ON SCHEMA bulletin TO bulletin_ci;
GRANT SELECT ON bulletin.events, bulletin.topics, bulletin.event_topics,
    bulletin.ingestion_runs TO bulletin_ci;
GRANT INSERT (id, title, description, start_iso, end_iso, all_day, location,
    organizer, url, source, source_url, last_seen_run_id) ON bulletin.events TO bulletin_ci;
GRANT UPDATE (title, description, start_iso, end_iso, all_day, location,
    organizer, url, source, source_url, last_seen_run_id, updated_at)
    ON bulletin.events TO bulletin_ci;
GRANT INSERT, DELETE ON bulletin.event_topics TO bulletin_ci;
GRANT INSERT (status, snapshot_updated_at, sources, event_count, content_hash)
    ON bulletin.ingestion_runs TO bulletin_ci;
GRANT UPDATE (status, finished_at) ON bulletin.ingestion_runs TO bulletin_ci;
GRANT USAGE ON SEQUENCE bulletin.ingestion_runs_id_seq TO bulletin_ci;
