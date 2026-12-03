# Deployment preparation and Phase 5A maintainer handoff

Budget: $0. Keep the existing Neon Free project/branch, public GitHub repository,
standard ubuntu-latest runner, GitHub Pages and Blogtrottr. No paid backup, IPv4,
compute, backend, branch or other service is needed. Quotas restrict service; they
must never trigger an upgrade.

## Owner and CI credentials

The owner DATABASE_URL remains in ignored `.env`. Owner-only setup:

```sh
.venv/bin/python -m database.setup_ci_role
.venv/bin/python -m database.verify_ci_role
```

setup_ci_role creates `bulletin_ci` with SQL, not the Neon Console's administrative
role-creation flow. Its new random password/URL is written only to ignored `.env.ci`
using exclusive creation and mode 0600. A rerun retains existing credentials; a
role/file mismatch causes refusal. It does not rotate passwords or set GitHub
secrets. Do not delete .env.ci before recording the credential securely. If setup
fails after writing the file, it preserves the credential because a lost commit
acknowledgement does not prove rollback. Inspect role/file state with the owner;
never delete the file or rotate/adopt a role automatically to make a retry succeed.

Explicit permissions:

* CONNECT to the existing database; USAGE on bulletin.
* SELECT events, topics, event_topics and ingestion_runs.
* INSERT only the ingestion input columns on events and ingestion_runs.
* UPDATE event content/last-seen/updated_at, and run status/finished_at.
* INSERT/DELETE event_topics, because ingestion replaces classifications.
* USAGE on ingestion_runs_id_seq.

No table ownership, schema CREATE, migrations-ledger access, event DELETE,
TRUNCATE, topic writes, grant options, role memberships, CREATEDB, CREATEROLE,
replication or BYPASSRLS. No grants on future objects or database-wide CREATE.
SQL triggers still derive typed timestamps under the existing table definition.
CI cannot run schema migrations. Owner credentials never enter Actions.

Existing PostgreSQL PUBLIC CONNECT/TEMP privileges are inherited by ordinary
logins. Setup grants no extra TEMP and does not revoke shared ACLs that could
affect teammates. Removing inherited TEMP/other-database CONNECT would require
a separately reviewed database-wide PUBLIC ACL change; PostgreSQL has no per-role
DENY that overrides PUBLIC. Setup refuses if PUBLIC grants allow permanent schema
creation in the database or public schema.

All connections now force sslmode=verify-full, verifying CA chain and hostname.
When sslrootcert is absent or `system`, Python locates the installed system CA
bundle (including macOS Homebrew and Ubuntu). If no file is available, libpq's
`system` trust is used. Explicit CA paths remain supported. Failure is closed,
without an encryption-only downgrade. Local verified TLS and CI login were tested.

## Manual GitHub repository secret setup

Do not run these steps until the repository owner authorizes remote configuration.
No remote settings/secrets have been changed by this implementation.

1. Open https://github.com/kpi-driven-team/kpi-driven/settings/secrets/actions .
2. Check for an existing repository/organization/environment DATABASE_URL. If one
   exists, stop and review its ownership/purpose; do not overwrite it automatically.
3. Open `.env.ci` in a trusted local editor. Copy only the DATABASE_URL value,
   excluding `DATABASE_URL=`, surrounding quotes and the newline. Do not use .env.
4. Choose **New repository secret**, name **DATABASE_URL**, and paste that value.
5. Save it. Do not paste the credential into a chat, issue, PR, source file or log.
6. Leave BULLETIN_DATABASE_REFRESH_ENABLED absent/false until the first live write
   is explicitly approved. No other secret, cloud resource or paid feature is needed.

Official instructions: https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets

## Workflow behavior

Existing push-to-main, daily 14:17 UTC and workflow_dispatch triggers remain.
The entire workflow keeps concurrency group `pages`, cancel-in-progress=false,
serializing builds through deployment. Main-branch job guards prevent manual runs
of feature/untrusted branch code from receiving secrets or publishing. No PR or
pull_request_target trigger is added. GitHub can replace a pending run in this
group; this is serialization, not a promise that every queued run executes.

The pinned psycopg driver is installed using Python 3.12. npm test runs without
database credentials. Only the catalog step and artifact scanner receive the
restricted secret. There are no automatic migrations or credential/role setup steps.
Existing configure-pages output supplies publication URLs; newsletter generation,
--reuse-published, artifact retention and Pages deployment remain unchanged.

Catalog step:

```sh
python -m database.publish --site-base "$SITE_BASE" --output _site/data/events.json
```

| Configuration | Action | Success log |
| --- | --- | --- |
| DATABASE_URL absent | Existing JSON-only upstream refresh | REFRESH_JSON_NO_SECRET |
| Secret present, write flag off | Export existing database only | EXPORT_ONLY_DATABASE |
| Secret present, write flag true | Existing --database upstream pipeline | REFRESH_DATABASE |

The write flag is repository Actions variable `BULLETIN_DATABASE_REFRESH_ENABLED`
with literal value `true`. It maps to ALLOW_DATABASE_REFRESH=1 in the catalog step.
Creating a secret does not itself authorize upstream writes. Export-only mode
compares its valid database export with published and bundled snapshots so an older
bootstrap catalog cannot roll back a newer published catalog. Equal timestamps
prefer the database; newer published/bundled data is explicitly labeled fallback.

## Failure policy

Every primary attempt writes into a temporary candidate, validates it, then uses
atomic output replacement. A successful subprocess exit with invalid output is a
failure, not a successful refresh. Child command stderr/stdout is not replayed,
preventing accidental libpq diagnostics or credentials from entering logs.

If the primary attempt fails:

1. After database-refresh failure, attempt read-only database export. This can
   recover an import that committed before its first JSON export failed.
2. Attempt the existing published `/data/events.json` recovery with HTTPS, timeout
   and size bound, validating the full contract rather than two presence checks.
3. Validate the bundled repository snapshot.
4. Choose the newest valid recovery by original updatedAt. Ties prefer database,
   then published, then bundled. Log FALLBACK_DATABASE, FALLBACK_PUBLISHED or
   FALLBACK_BUNDLED, never a refresh-success label.
5. If all sources fail validation, exit nonzero; feeds/upload/deploy do not run.

Neon connectivity/quota failures use the same bounded recovery. Upstream API,
pagination and SQL ingestion failures cannot publish partial candidate data.
No fallback writes to PostgreSQL. Refresh commands have a 180-second subprocess
bound; read-only recovery export has 90 seconds. The original job timeouts remain.
Old-but-valid snapshots are acceptable; no maximum freshness age is imposed.
Database commit and filesystem replacement remain separate, as documented in Phase 3.

Before upload, `database.audit_artifact` checks the root allowlist, rejects private
paths/implementation files/symlinks, scans for DSNs/private keys/the supplied secret
and decoded password, and validates exported JSON. Only public static files, including upstream manifest.webmanifest and sw.js, enter
the Pages artifact. Both new public files remain subject to credential scanning. No repository/.env/.env.ci/database directory is copied.

## Local verification

```sh
npm test
BULLETIN_LIVE_TESTS=1 .venv/bin/python -m unittest discover -s tests -p 'test_database_live.py' -v
.venv/bin/python -m database.verify_ci_role
```

The CI permission verifier uses a changed import inside a rollback transaction,
an identical controlled pipeline input, and denied operations inside rollback
transactions. It never fetches or commits a live upstream refresh. Tests simulate
quota exhaustion without consuming the real free allowance.

actionlint v1.7.12 validates the workflow locally; it is a temporary developer
verification tool, not a new application dependency. Public-artifact simulations
exercise real restricted export, HTTP snapshot recovery, existing feed generation,
stable issue reuse, frontend ranking/preview equivalence and owner/CI secret scans.

## First authorized live upstream refresh

Do not perform this sequence until explicit approval:

1. Review the database-only diff against canonical main e4c46ff. Phase 5B fast-forwarded
   the feature branch to that baseline, preserving original teammate commits. Do not
   include unrelated upstream frontend/asset changes in the database PR.
2. Export a local pre-refresh JSON backup and optionally an owner-run pg_dump into
   ignored database/backups. Record row counts and current updatedAt.
3. Fetch/normalize the live API into an isolated JSON candidate without database
   writes; validate pagination, event counts, time window and source metadata.
4. Confirm the change is approved, use restricted .env.ci credentials (never owner
   credentials), and run one existing --database pipeline into a temporary site.
5. Verify counts, export, frontend/feeds and artifact scan. Keep rollback/recovery
   files locally; do not manually rewrite successful run history.
6. Separately authorize GitHub secret configuration, push/merge and deployment.
   A first main workflow with the write flag absent can validate export-only mode.
7. Only after approval set BULLETIN_DATABASE_REFRESH_ENABLED=true, then authorize
   a main-branch workflow_dispatch. Inspect status and publication origin before
   leaving daily writes enabled. Returning the flag to false stops upstream writes
   but permits read-only exports. No paid fallback is permitted.

Phase 4 preparation performed no commits or pushes, remote settings changes,
Actions dispatches, Pages deployments or live upstream refresh commits. Phase 5B
separately authorizes the local feature reconciliation and integration commit.


## Public repository trust and maintainer review

The canonical upstream is https://github.com/kpi-driven-team/kpi-driven . The local
origin still uses the former danielbao11 URL. At Phase 5A both fetched refs were
faac65a; Phase 5B fetched canonical main e4c46ff. No remote URL was changed. Confirm the intended push
repository before any later authorized push.

Main-ref checks are not a sandbox: merged code can access the restricted CI secret,
including by changing scripts during an earlier test step. Maintainers must review
all workflow, Python, test and dependency changes before merging public contributions.
Do not add pull_request_target with untrusted checkout, run fork code with secrets,
or treat artifact scanning/GitHub masking as protection against intentionally
malicious trusted code. Future PR-only tests should have no database credentials.
GitHub documents this trust boundary at
https://docs.github.com/en/actions/reference/security/secure-use .

The current actions retain major-version tags used by the project; full action-SHA
pinning is a future repository-wide hardening decision, not part of this handoff.
Existing PUBLIC CONNECT/TEMP privileges, limited free backups, mutable source-derived
IDs and lack of retention automation remain documented limitations. No confirmed
critical/high issue was found in the reviewed integration; this is not a guarantee
against malicious maintainer code or all credential encodings.

## Troubleshooting without printing secrets

* Missing credentials: check `git check-ignore .env .env.ci`; `git ls-files .env
  .env.ci` must be empty. Check presence/quoting locally; never cat the file to logs.
* Driver missing: use the venv and install database/requirements.txt, Python 3.10+.
* Connection/TLS failure: inspect Neon project/quota state and the system CA bundle;
  verify hostname/branch in a local editor. Never switch to sslmode=disable/require
  to bypass certificate failure. No paid upgrade is an automatic recovery action.
* Permission failure: initialize an approved dev database with its owner, then use
  the restricted role for ingestion/export. CI cannot initialize or migrate schemas.
* Snapshot/hash/checksum mismatch: stop; do not edit successful run history, reset
  tables or change applied migrations. Check the selected database and fixture.
* Live verification refuses: bundled-data tests intentionally require the Phase 2
  dataset. After an authorized refresh use isolated dev fixtures or read-only export
  checks instead; do not overwrite production to make tests pass.
* FALLBACK_*: read the source label and public updatedAt. Inspect API availability,
  pagination or Neon quotas without replaying child connection errors into logs.
* CI role/file mismatch or uncertain setup: retain .env.ci and ask the owner to
  inspect role existence and access; any password rotation is separately approved.
* Newsletter archive fetch failure: the unchanged generator may intentionally fail
  the build rather than risk reissuing the same period. Do not delete/reset the
  published archive to bypass this protection.

## Deployment rollback / incident plan (approval required)

1. Set the write-enable variable to false after approval to stop new upstream DB
   writes. This does not revoke credentials or undo prior database commits.
2. If DB reads are also suspect, remove/replace the repository secret only after
   approval; absent-secret mode uses original JSON-only refresh and validated recovery.
3. Recover an approved valid public snapshot and retain the newsletter issue archive.
   A prior Pages deployment or code revert needs maintainer authorization. Published
   origins/GUIDs must stay stable to avoid duplicate email issues.
4. Reverting application code does not revert PostgreSQL. Retain additive schema and
   data unless an owner-approved restore is needed; no DROP/reset/down migration.
5. If credentials are exposed, stop affected automation, obtain owner approval to
   rotate CI credentials, update the secret and review logs/artifacts. Never rotate
   the production owner credential as an unreviewed shortcut.

## Approval status at handoff

Phase 5A performed no commits or merges. Phase 5B authorizes feature reconciliation
and a local database commit on top of canonical main e4c46ff. Pushes, PR submission,
merges into main, deployment, workflow dispatch, remote secret/variable edits and
live upstream database writes remain unauthorized. New database/test files must be
reviewed explicitly; credentials and generated outputs must never be staged.
