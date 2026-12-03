"""Owner-only CI role creation; save new credentials exclusively to ignored .env.ci."""
import os
import secrets
from pathlib import Path
from urllib.parse import quote, urlencode, urlunsplit

from .connection import ROOT, SetupError, catalog_lock, cli, connect, database_url

ROLE = 'bulletin_ci'
CI_ENV = ROOT / '.env.ci'


def ci_database_url():
    if not CI_ENV.is_file():
        raise SetupError('Local .env.ci is missing; run owner-only role setup first.')
    value = CI_ENV.read_text().strip()
    if not value.startswith('DATABASE_URL='):
        raise SetupError('Invalid local CI configuration.')
    return value.partition('=')[2].strip().strip("'")


def setup():
    from psycopg import sql
    from psycopg.conninfo import conninfo_to_dict

    params = conninfo_to_dict(database_url())
    if not params.get('host') or ',' in params['host'] or params['host'].startswith('/'):
        raise SetupError('Expected one Neon hostname for CI configuration.')
    created_file = False
    try:
        with connect() as owner, owner.transaction():
            catalog_lock(owner)
            exists = owner.execute('SELECT 1 FROM pg_roles WHERE rolname = %s', (ROLE,)).fetchone()
            if bool(exists) != CI_ENV.exists():
                raise SetupError('CI role/file state differs. Refusing to overwrite credentials or adopt an existing role.')
            if exists:
                with connect(ci_database_url()) as check:
                    if check.execute('SELECT current_user').fetchone()[0] != ROLE:
                        raise SetupError('Local CI credentials do not identify the managed role.')
                print('Existing CI credentials retained; no password rotation or grants changed.')
                return
            password = secrets.token_urlsafe(36)
            owner.execute(sql.SQL('''CREATE ROLE {} LOGIN PASSWORD {} NOSUPERUSER
                NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT
                CONNECTION LIMIT 3''').format(sql.Identifier(ROLE), sql.Literal(password)))
            owner.execute(sql.SQL('GRANT CONNECT ON DATABASE {} TO {}').format(
                sql.Identifier(params.get('dbname', 'neondb')), sql.Identifier(ROLE)))
            owner.execute((Path(__file__).parent / 'roles/ci_permissions.sql').read_text(), prepare=False)
            # No elevated database/schema privileges may be inherited from PUBLIC.
            if owner.execute("SELECT has_database_privilege(%s,current_database(),'CREATE') OR has_schema_privilege(%s,'public','CREATE')", (ROLE, ROLE)).fetchone()[0]:
                raise SetupError('PUBLIC grants allow schema creation. Refusing setup; review shared grants manually.')
            query = {'sslmode': 'verify-full', 'sslrootcert': 'system', 'channel_binding': 'require'}
            url = urlunsplit(('postgresql', quote(ROLE, safe='') + ':' + quote(password, safe='') + '@' + params['host'] + ':' + params.get('port', '5432'),
                             '/' + quote(params.get('dbname', 'neondb'), safe=''), urlencode(query), ''))
            descriptor = os.open(CI_ENV, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            created_file = True
            with os.fdopen(descriptor, 'w') as stream:
                stream.write("DATABASE_URL='" + url + "'\n")
                stream.flush()
                os.fsync(stream.fileno())
        print('Restricted role created. Credentials saved only to ignored .env.ci (mode 0600).')
    except Exception:
        if created_file:
            # A commit can succeed even if its acknowledgement is lost. Deleting
            # this file would then destroy the only copy of the new password.
            raise SetupError('CI setup outcome is uncertain. Local .env.ci was preserved; inspect database role state before retrying. No credentials were overwritten.') from None
        raise


if __name__ == '__main__':
    cli(setup)
