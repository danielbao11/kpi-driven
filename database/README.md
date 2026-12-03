# Berkeley Bulletin database: setup, local use and handoff

One Neon **Free** project, existing `production` branch/database. No paid services,
backend hosting, frontend database connection or authentication. GitHub Actions
integration is prepared but has not been deployed.
Python 3.10+ is required for these optional tools; frontend requirements are unchanged.

## Why Neon Free

Neon supplies shared PostgreSQL persistence and relational constraints at $0 without
requiring a card. Standard SQL keeps the project portable. Idle suspension fits a
small scheduled importer; static Pages JSON means visitors do not wake the database.
We accept free compute/storage limits and limited recovery, and never auto-upgrade.
No auth, extra backend, paid add-on or cloud resource is required by this design.
See https://neon.com/pricing for current limits; free terms may change.

Architecture: Berkeley API -> existing normalization -> validated/locked PostgreSQL
transaction -> atomic events.json export -> GitHub Pages -> browser/IndexedDB.
The existing Node newsletter script reads that same JSON and publishes RSS for
Blogtrottr. IndexedDB keeps local preferences, bookmarks and event caching.

## Local setup

Canonical repository: https://github.com/kpi-driven-team/kpi-driven .
Use an already-approved **isolated development database** for initialization and
bootstrap. Do not distribute the shared production owner's URL to new developers.
No development cloud resources are created by these instructions or this handoff;
obtaining a new project/branch needs maintainer approval and must stay on Free.
The current manually created shared branch is production; it is not a disposable
sandbox. The setup commands target whichever database your local URL identifies.

From the repository root:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r database/requirements.txt
```

Create/edit `.env` **locally** using an editor (never paste credentials into chat):

```dotenv
DATABASE_URL='postgresql://USER:PASSWORD@HOST/DATABASE?sslmode=verify-full&sslrootcert=system&channel_binding=require'
```

Replace the placeholder with the actual URL copied from Neon's Connect dialog for
the intended development branch/database. Do not accidentally select shared production. Do not copy a surrounding `psql` command. `.env`
is ignored; `git check-ignore .env` must succeed and `git ls-files .env` must be
empty. Use URL-encoded passwords. Alternatively set DATABASE_URL in the process
environment, which takes precedence. The deliberately minimal .env reader accepts
plain or matching single/double-quoted assignments and optional `export`; no shell
execution, interpolation, multiline values or trailing inline comments. No dotenv dependency.

```sh
.venv/bin/python -m database.initialize
.venv/bin/python -m database.bootstrap
.venv/bin/python -m database.bootstrap  # no-op for an identical latest snapshot
.venv/bin/python -m database.verify
.venv/bin/python -m database.verify --crud-only
python3 -B -m unittest discover -s tests -p 'test_*.py'
```

bootstrap accepts `--data PATH`. It defaults to existing `data/events.json` and
never fetches upstream, edits JSON, publishes, or invokes the newsletter generator.
verify compares the live catalog with the bundled JSON. Run it immediately after
bootstrap; it correctly fails if the database instead contains a different catalog.

## Schema and frontend contract

All objects live in a new `bulletin` schema. No existing public tables are touched.
Four application tables:

* events: existing text ID and every scalar source field, exact start/end ISO text,
  trigger-derived starts_at/ends_at timestamptz, import reference and timestamps.
* topics: exact seven labels and their display order.
* event_topics: event/topic foreign keys, weight 1–3, evidence and source tag position.
* ingestion_runs: original snapshot timestamp/sources, digest, count and completion.

schema_migrations is a fifth **technical ledger**, not another application entity.
It tracks immutable SQL filenames/checksums. Initialization runs all pending files
inside a single transaction with an advisory lock. Existing unmanaged bulletin
schemas, changed migration checksums and divergent history cause a safe refusal.
No DROP, TRUNCATE, automatic schema adoption or reset command is provided.

Original ISO strings and IDs remain unchanged. The BEFORE trigger always derives
typed instants, including on direct SQL updates; chronological queries use:

```sql
SELECT id, title, start_iso FROM bulletin.events
WHERE COALESCE(ends_at, starts_at) >= now()
ORDER BY starts_at, id;
```

Use starts_at/ends_at rather than lexical timestamp comparisons across offsets.
The existing frontend's stricter expiration rules remain in engine.js.
`database.catalog.read_snapshot(conn)` reconstructs every public event key and
top-level metadata. It performs a repeatable-read transaction and selects events
belonging to the latest successful run. It rejects row-count mismatches and invalid
catalogs before export. Export uses a dedicated autocommit connection so the readback
can start its own repeatable-read, read-only transaction. Tags, weights and evidence are rebuilt from event_topics in their
original order; untagged events remain present. Unknown fields are rejected rather
than silently discarded. Existing JS, ranking and RSS files are untouched.

## Import safety and idempotency

Validate the complete nonempty snapshot before touching events. Each import takes
the same transaction advisory lock as initialization and CRUD verification. A
second writer waits (bounded timeout) and then rechecks the latest catalog.
Identical latest snapshot hashes return without any row/metadata changes. Older
or differing equal-timestamp snapshots are rejected. Events are upserted by their
existing ID; classifications are replaced atomically. Missing events are retained
historically but excluded from latest-catalog reads. No tables or unrelated rows
are deleted. Trigger and constraints also protect direct SQL writes.

On any exception the entire run/events/classifications transaction rolls back.
Failed attempts do not persist a run record in this phase (the status vocabulary
allows future separate failure logging). Identity sequences can have gaps after
rollback; row counts/content, not contiguous run IDs, establish idempotency.

verify exercises a separate persistent connection, lock exclusion, an actual
changed import followed by rollback, stale rejection, lossless readback, repeated
import and ten negative constraint checks. CRUD uses a random demo ID inside an
always-rolled-back transaction, so a failure cannot leave demo rows behind.

## Credentials and cost

The tools now enforce sslmode=verify-full, use system CA trust and check libpq
ssl_in_use. Both certificate chain and hostname must verify; there is no
encryption-only downgrade. Explicit CA bundle paths remain supported. URL, server exception text, passwords and query values are never printed.
Failed CLI commands return nonzero with a sanitized message. Do not debug by
printing DATABASE_URL or adding it to command-line arguments/logs.

No privileges are granted to PUBLIC on the bulletin schema/tables/sequences/functions.
The project owner can run setup; no elevated PUBLIC grants or browser keys are
needed. The prepared CI integration uses a separate least-privilege ingestion role
and manually configured repository secrets. Do not commit .env, backups, private keys or the venv.

Stay on Neon Free, without a payment method, paid add-ons or extra resources.
Quota exhaustion must stop work rather than upgrade. Close connections promptly
so idle compute suspends. There is no polling/keepalive daemon or new hosting cost.
Neon manual account settings/plan are not verified by the SQL connection tools.

## Deliberate limits / next phase

* Existing IDs change with title/start changes; identity migration is deferred.
* No automatic retention job, deployed CI workflow or newsletter DB tables.
* No persisted failed-run logs or automatic retry scheduling.
* Direct SQL writers must cooperate with the advisory lock for catalog-wide changes.
* Four application tables plus the migration ledger; no user/subscription data.
* Keep free-tier recovery limitations; use local pg_dump exports for backups.
* Restricted CI role and workflow recovery are prepared in Phase 4; remote secret
  setup, live writes and deployment still require approval. Never push/deploy automatically.


## Phase 3: export and local pipeline

Export the existing successful database catalog without fetching upstream:

```sh
.venv/bin/python -m database.export --output _site/data/events.json
```

Refresh with the existing Berkeley API normalization, ingest transactionally into
PostgreSQL, then export the latest successful catalog:

```sh
.venv/bin/python scripts/refresh_events.py --database --output _site/data/events.json
```

The original JSON-only mode remains available without psycopg or DATABASE_URL:

```sh
python3 scripts/refresh_events.py --output _site/data/events.json
```

For an isolated local preview, copy the existing static assets into ignored _site:

```sh
mkdir -p _site
cp -R index.html style.css manifest.webmanifest sw.js assets js _site/
.venv/bin/python -m database.export --output _site/data/events.json
node scripts/mail-feeds.mjs --data _site/data/events.json --out _site/feeds
python3 -m http.server 8080 --directory _site
```

This serves only the public site files, not the repository's local .env.
The exported contract remains `{updatedAt, sources, events}`. Every event field is
retained; untagged events are included. Topics retain their original order, weights
and evidence. Events sort by parsed start instant, Python title ordering and ID.
JSON keys use deterministic ordering; whitespace/key order may differ from the
bundled file while field values remain identical. Internal run IDs, hashes,
database timestamps and connection data are never exported.

The writer validates and serializes before opening a temporary file. It writes in
the destination directory, flushes/fsyncs, and atomically replaces the destination.
Read/validation/write/replace failure leaves any previous output untouched and
cleans up the temporary file. Concurrent imports are safe for readers through
PostgreSQL repeatable-read snapshots. Separate exporters targeting the same path
are not serialized; use a single pipeline writer per destination.

Both importer modes reuse collect_snapshot()/convert(). Pagination must be a
positive integer <=100, remain stable between pages, and contain no empty pages
inside a multi-page result. All pages normalize and the full nonempty snapshot
validates before database mutation. Unknown fields are rejected, not discarded.
The identical-import shortcut also checks the actual stored fields, rather than
trusting only the successful-run hash.

Failure policy: exit nonzero with a sanitized error, preserve existing output and
never emit an empty fallback. No automatic cloud retry, upgrade or paid resource.
An ingestion failure rolls back the database transaction. Database commit and
filesystem replacement are separate: if export fails after commit, the database
can contain a newer successful catalog while the old JSON remains. Retry the
export command; do not claim a distributed transaction across PostgreSQL and disk.
A concurrent newer import can legitimately be selected by the following export.

Tests (offline by default; live checks explicitly opt in):

```sh
npm test
.venv/bin/python -m database.verify
BULLETIN_LIVE_TESTS=1 .venv/bin/python -m unittest discover -s tests -p 'test_database_live.py' -v
```

Live fixture tests require the original bundled Phase 2 catalog and refuse writes
if a different event dataset is present. Destructive fixtures and simulated SQL
failures use rollback transactions. They exercise export round trips, deterministic
bytes, idempotency, corrupt/partial catalog detection, migration checksum refusal,
SQL-injection-as-data, concurrent readers and failed exports. Pipeline tests use
controlled upstream fixtures; they do not refresh the populated database from the
live API. PostgreSQL sequence gaps from rolled-back tests are harmless.

No applied SQL migration files were edited. The Phase 3 changes require no schema
migration, database reset, frontend changes, recommendation changes or RSS changes.


## Phase 4: CI role and deployment preparation

See [DEPLOYMENT.md](DEPLOYMENT.md) for owner-only restricted-role setup, manual
secret instructions, the live-write approval gate, workflow recovery behavior,
artifact auditing, public-contribution precautions, troubleshooting, rollback and
the first authorized refresh checklist. No live upstream
database refresh or deployment has been performed.


## Schema relationships and approvals

`ingestion_runs.id <- events.last_seen_run_id`; `events.id <- event_topics.event_id`
and `topics.id <- event_topics.topic_id`. event_topics has a composite primary key,
a unique per-event position, weight 1–3, and cascading deletion when an owner deletes
an event. events stores all scalar frontend fields; tags/weights/evidence are rebuilt
from classifications. schema_migrations is technical bookkeeping, not a fifth
business entity. Do not edit SQL migration files after they have been applied.

Read-only export and offline tests are safe demo paths. Owner initialization, CI
role creation/rotation, live upstream database commits, GitHub secret/variable
changes, commit/push/merge and deployment require the applicable maintainer/user
approval. Role verifiers use isolated rollback records. Do not run them while
another teammate is editing the shared catalog.

## Four-minute demo (no upstream writes)

* 0:00–0:40: explain the $0 constraint, Neon/Pages/IndexedDB division and static export.
* 0:40–1:20: show events -> event_topics -> topics and the ingestion run reference;
  explain exact ISO strings versus indexed chronological timestamps.
* 1:20–2:10: run `python -m database.export --output _site/data/events.json` from the
  venv, show public event counts/updatedAt, then open the staged local site.
* 2:10–3:10: run `python -m database.verify --crud-only` with approved owner access,
  or show recorded results; show `python -m database.verify_ci_role` denial results.
  These fixtures roll back; never display a .env file or connection URL.
* 3:10–4:00: explain export-only versus approved writes, recovery status labels,
  unchanged RSS generation, artifact scanning and the remaining maintainer gates.

For the demo server, serve `_site` only. Never serve the repository root containing
.env/.env.ci. If sharing a screen, close credential editors and disable shell tracing.


## Expanded upstream reconciliation (Phase 5B)

The feature baseline is canonical main e4c46ff1cb36e9f7f852708e09351fe4e265ced3.
Its original commits contain all upstream frontend, calendar, newsletter, PWA and
static-asset changes; the database commit does not duplicate those changes.
The importer retains upstream paragraph/sentence handling, 600-character excerpts
and editor-copy title cleanup. Database persistence starts only after that shared
normalization. The event keys are unchanged and PostgreSQL descriptions are text,
so no new migration or shared schema change is required. Existing stored event IDs
are preserved; a future normalized title change still follows the existing derived-ID
semantics. An isolated live test proves the updated description/title round trip.
Artifact scanning permits manifest.webmanifest and sw.js as public files while
applying the same credential checks to their contents. The Pages workflow retains
upstream PWA copying and deployed-origin link-preview substitution. Serve the full
staged site, including these files, for local/offline testing.
Local reconciliation and a local integration commit are authorized in Phase 5B;
pushes, PR submission, main merges, remote settings and live upstream writes are not.
