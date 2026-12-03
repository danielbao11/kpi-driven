-- Applied transactionally by python -m database.initialize. Never edit after use.
CREATE TABLE bulletin.ingestion_runs (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    started_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz,
    status text NOT NULL CHECK (status IN ('running', 'succeeded', 'failed')),
    snapshot_updated_at text NOT NULL,
    sources jsonb NOT NULL CHECK (jsonb_typeof(sources) = 'array'),
    event_count integer NOT NULL CHECK (event_count >= 0),
    content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
    error_summary text,
    CHECK (isfinite(snapshot_updated_at::timestamptz)),
    CHECK (snapshot_updated_at ~ '(Z|[+-][0-9]{2}:[0-9]{2})$'),
    CHECK ((status = 'running' AND finished_at IS NULL) OR
           (status <> 'running' AND finished_at IS NOT NULL)),
    CHECK (finished_at IS NULL OR finished_at >= started_at)
);
CREATE UNIQUE INDEX ingestion_success_hash ON bulletin.ingestion_runs(content_hash)
    WHERE status = 'succeeded';

CREATE TABLE bulletin.events (
    id text PRIMARY KEY CHECK (length(btrim(id)) > 0),
    title text NOT NULL CHECK (length(btrim(title)) > 0),
    description text NOT NULL,
    start_iso text NOT NULL CHECK (start_iso ~ '(Z|[+-][0-9]{2}:[0-9]{2})$'),
    end_iso text CHECK (end_iso ~ '(Z|[+-][0-9]{2}:[0-9]{2})$'),
    -- A trigger derives typed instants from the exact original strings.
    starts_at timestamptz NOT NULL CHECK (isfinite(starts_at)),
    ends_at timestamptz CHECK (isfinite(ends_at)),
    all_day boolean NOT NULL,
    location text NOT NULL,
    organizer text NOT NULL,
    url text NOT NULL CHECK (url ~ '^https?://[^/[:space:]]+'),
    source text NOT NULL,
    source_url text NOT NULL CHECK (source_url ~ '^https?://[^/[:space:]]+'),
    last_seen_run_id bigint REFERENCES bulletin.ingestion_runs(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (ends_at IS NULL OR ends_at >= starts_at),
    CHECK (NOT all_day OR (ends_at IS NOT NULL AND ends_at > starts_at))
);
CREATE FUNCTION bulletin.derive_event_times() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    NEW.starts_at := NEW.start_iso::timestamptz;
    NEW.ends_at := NEW.end_iso::timestamptz;
    RETURN NEW;
END;
$$;
CREATE TRIGGER event_times BEFORE INSERT OR UPDATE ON bulletin.events
    FOR EACH ROW EXECUTE FUNCTION bulletin.derive_event_times();
CREATE INDEX events_chronological ON bulletin.events(starts_at, id);
CREATE INDEX events_end ON bulletin.events(ends_at) WHERE ends_at IS NOT NULL;
CREATE INDEX events_last_seen ON bulletin.events(last_seen_run_id);

CREATE TABLE bulletin.topics (
    id smallint PRIMARY KEY,
    name text NOT NULL UNIQUE CHECK (length(btrim(name)) > 0),
    display_order smallint NOT NULL UNIQUE CHECK (display_order >= 0)
);
CREATE TABLE bulletin.event_topics (
    event_id text NOT NULL REFERENCES bulletin.events(id) ON DELETE CASCADE,
    topic_id smallint NOT NULL REFERENCES bulletin.topics(id),
    weight smallint NOT NULL CHECK (weight BETWEEN 1 AND 3),
    evidence text NOT NULL,
    position smallint NOT NULL CHECK (position >= 0),
    PRIMARY KEY (event_id, topic_id),
    UNIQUE (event_id, position)
);
CREATE INDEX event_topics_topic ON bulletin.event_topics(topic_id, event_id);

-- No browser/API grants. Credentials are used only by trusted Python commands.
REVOKE ALL ON ALL TABLES IN SCHEMA bulletin FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA bulletin FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA bulletin FROM PUBLIC;
