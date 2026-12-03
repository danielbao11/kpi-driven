"""Local credentials and TLS connections. Never log DSNs or server errors."""
import os
import sys
import ssl
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LOCK_ID = 7262691101


class SetupError(Exception):
    """Only static, credential-free messages may be used here."""


def database_url():
    value = os.environ.get("DATABASE_URL", "").strip()
    if not value:
        path = ROOT / ".env"
        if path.is_file():
            for line in path.read_text().splitlines():
                line = line.strip()
                if line.startswith("export "):
                    line = line[7:].lstrip()
                key, sep, candidate = line.partition("=")
                if sep and key.strip() == "DATABASE_URL":
                    candidate = candidate.strip()
                    if candidate[:1] in ("'", '"'):
                        if len(candidate) < 2 or candidate[-1] != candidate[0]:
                            raise SetupError("Invalid DATABASE_URL quoting in local .env.")
                        candidate = candidate[1:-1]
                    value = candidate
    if not value:
        raise SetupError("DATABASE_URL is missing. Set it locally in ignored .env; see database/README.md.")
    return value


def connect(url=None):
    import psycopg
    from psycopg.conninfo import conninfo_to_dict

    params = conninfo_to_dict(url if url is not None else database_url())
    # Fail closed: verify the certificate chain AND endpoint hostname.
    params["sslmode"] = "verify-full"
    if params.get("sslrootcert") in (None, "system"):
        params["sslrootcert"] = ssl.get_default_verify_paths().cafile or "system"
    params.update(connect_timeout=15, application_name="berkeley-bulletin-setup")
    conn = psycopg.connect(**params, autocommit=True)
    try:
        if not conn.pgconn.ssl_in_use:
            raise SetupError("An encrypted PostgreSQL connection is required.")
        conn.execute("SET timezone = 'UTC'")
        conn.execute("SET statement_timeout = '60s'")
        conn.execute("SET lock_timeout = '15s'")
    except Exception:
        conn.close()
        raise
    return conn


def catalog_lock(conn):
    # Transaction scoped: automatically released on commit, rollback or disconnect.
    conn.execute("SELECT pg_advisory_xact_lock(%s)", (LOCK_ID,))


def cli(main):
    try:
        main()
    except SetupError as error:
        print(str(error), file=sys.stderr)
        raise SystemExit(1) from None
    except Exception:
        # libpq and server error text can include hosts, usernames or SQL values.
        print("Database command failed; no credentials or server details were logged. Check configuration, connectivity, permissions and schema.", file=sys.stderr)
        raise SystemExit(1) from None
