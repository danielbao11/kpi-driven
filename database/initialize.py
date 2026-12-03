"""Apply append-only, checksummed migrations without adopting existing tables."""
import hashlib
from pathlib import Path

from .connection import SetupError, catalog_lock, cli, connect


def initialize(conn):
    migrations = sorted((Path(__file__).parent / "migrations").glob("[0-9][0-9][0-9]_*.sql"))
    names = [p.name for p in migrations]
    if not names or len({n[:3] for n in names}) != len(names):
        raise SetupError("Missing or duplicate migration versions.")
    with conn.transaction():
        catalog_lock(conn)
        exists = conn.execute("SELECT 1 FROM pg_namespace WHERE nspname = 'bulletin'").fetchone()
        if not exists:
            conn.execute("CREATE SCHEMA bulletin")
            conn.execute("REVOKE ALL ON SCHEMA bulletin FROM PUBLIC")
            conn.execute("""CREATE TABLE bulletin.schema_migrations (
                version text PRIMARY KEY, checksum text NOT NULL,
                applied_at timestamptz NOT NULL DEFAULT now())""")
        elif not conn.execute("SELECT to_regclass('bulletin.schema_migrations')").fetchone()[0]:
            raise SetupError("Existing bulletin schema has no migration ledger; refusing to adopt or overwrite it.")
        applied = dict(conn.execute("SELECT version, checksum FROM bulletin.schema_migrations ORDER BY version").fetchall())
        # Existing history must be an exact prefix: no deleted, edited or retroactive migrations.
        if list(applied) != names[:len(applied)]:
            raise SetupError("Migration history differs from local versions; refusing changes.")
        for path in migrations:
            content = path.read_bytes()
            digest = hashlib.sha256(content).hexdigest()
            if path.name in applied:
                if applied[path.name] != digest:
                    raise SetupError("An applied migration checksum changed; refusing changes.")
                continue
            conn.execute(content.decode(), prepare=False)
            conn.execute("INSERT INTO bulletin.schema_migrations(version, checksum) VALUES (%s, %s)", (path.name, digest))
    return len(migrations) - len(applied)


def main():
    with connect() as conn:
        count = initialize(conn)
    print(f"TLS connection verified. Applied {count} migration(s).")


if __name__ == "__main__":
    cli(main)
