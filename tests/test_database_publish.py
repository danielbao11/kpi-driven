"""Local workflow simulations; no network, credentials, or live upstream writes."""
import io
import json
import tempfile
import unittest
from contextlib import redirect_stdout
from copy import deepcopy
from pathlib import Path
from unittest.mock import patch, MagicMock

from database.audit_artifact import audit
from database.connection import ROOT, SetupError
from database.publish import prepare_catalog


class PublishRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.output = self.root / 'output.json'
        self.output.write_text('previous output')
        self.snapshot = json.loads((ROOT / 'data/events.json').read_text())
        self.bundle = self.root / 'bundle.json'
        self.bundle.write_text(json.dumps(self.snapshot))

    def run_prepare(self, runner, **kwargs):
        with redirect_stdout(io.StringIO()):
            return prepare_catalog(self.output, 'https://example.invalid/site/',
                                   runner=runner, bundled=self.bundle,
                                   downloader=kwargs.pop('downloader', lambda _: deepcopy(self.snapshot)), **kwargs)

    def success(self, command):
        target = Path(command[command.index('--output') + 1])
        target.write_text(json.dumps(self.snapshot))
        return True

    def test_missing_secret_runs_original_json_only_command(self):
        seen = []
        def runner(command):
            seen.append(command)
            return self.success(command)
        self.assertEqual(self.run_prepare(runner, configured=False), 'REFRESH_JSON_NO_SECRET')
        self.assertNotIn('--database', seen[0])
        self.assertTrue(seen[0][1].endswith('refresh_events.py'))

    def test_database_default_is_read_only_export_until_approved(self):
        seen = []
        def runner(command):
            seen.append(command)
            return self.success(command)
        self.assertEqual(self.run_prepare(runner, configured=True), 'EXPORT_ONLY_DATABASE')
        self.assertIn('database.export', seen[0])
        self.assertEqual(len(seen), 1)

    def test_export_only_does_not_roll_back_newer_published_catalog(self):
        newer = deepcopy(self.snapshot)
        newer['updatedAt'] = '2026-12-02T13:09:36+00:00'
        newer['events'][0]['description'] += ' newer published listing'
        status = self.run_prepare(self.success, configured=True, downloader=lambda _: newer)
        self.assertEqual(status, 'FALLBACK_PUBLISHED')
        self.assertEqual(json.loads(self.output.read_text())['updatedAt'], newer['updatedAt'])

    def test_export_only_does_not_roll_back_newer_bundle(self):
        newer = deepcopy(self.snapshot)
        newer['updatedAt'] = '2026-12-02T13:09:36+00:00'
        self.bundle.write_text(json.dumps(newer))
        self.assertEqual(self.run_prepare(self.success, configured=True), 'FALLBACK_BUNDLED')

    def test_approved_database_refresh_uses_existing_pipeline(self):
        seen = []
        def runner(command):
            seen.append(command)
            return self.success(command)
        self.assertEqual(self.run_prepare(runner, configured=True, allow_refresh=True), 'REFRESH_DATABASE')
        self.assertIn('--database', seen[0])

    def test_postcommit_export_failure_recovers_database(self):
        def runner(command):
            return self.success(command) if 'database.export' in command else False
        self.assertEqual(self.run_prepare(runner, configured=True, allow_refresh=True), 'FALLBACK_DATABASE')
        self.assertEqual(len(json.loads(self.output.read_text())['events']), 993)

    def test_connection_quota_upstream_pagination_and_ingestion_failures_recover_published(self):
        for failure in ('connectivity', 'quota', 'upstream', 'incomplete-pagination', 'ingestion'):
            with self.subTest(failure=failure):
                self.assertEqual(self.run_prepare(lambda _: False, configured=True, allow_refresh=True), 'FALLBACK_PUBLISHED')

    def test_invalid_published_uses_valid_bundle(self):
        invalid = deepcopy(self.snapshot)
        invalid['events'] = []
        self.assertEqual(self.run_prepare(lambda _: False, configured=False, downloader=lambda _: invalid), 'FALLBACK_BUNDLED')

    def test_freshest_valid_recovery_wins(self):
        older = deepcopy(self.snapshot)
        older['updatedAt'] = '2026-11-01T00:00:00Z'
        self.assertEqual(self.run_prepare(lambda _: False, configured=False, downloader=lambda _: older), 'FALLBACK_BUNDLED')

    def test_no_valid_recovery_fails_without_overwriting_output(self):
        self.bundle.write_text('{}')
        def unavailable(_):
            raise OSError('offline')
        with self.assertRaises(SetupError):
            self.run_prepare(lambda _: False, configured=True, allow_refresh=True, downloader=unavailable)
        self.assertEqual(self.output.read_text(), 'previous output')

    def test_success_exit_with_invalid_json_is_not_published(self):
        def runner(command):
            Path(command[command.index('--output') + 1]).write_text('{invalid')
            return True
        self.assertEqual(self.run_prepare(runner, configured=False), 'FALLBACK_PUBLISHED')


class ArtifactAuditTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        (self.root / 'data').mkdir()
        (self.root / 'data/events.json').write_bytes((ROOT / 'data/events.json').read_bytes())
        (self.root / 'index.html').write_text('<html>public</html>')

    def test_public_artifact_passes(self):
        with redirect_stdout(io.StringIO()):
            audit(self.root)

    def test_upstream_pwa_assets_are_allowed_and_still_scanned(self):
        for name in ('manifest.webmanifest', 'sw.js'):
            (self.root / name).write_bytes((ROOT / name).read_bytes())
        with redirect_stdout(io.StringIO()):
            audit(self.root)
        (self.root / 'sw.js').write_text('// postgresql://fake:fake@example.invalid/db')
        with self.assertRaises(SetupError):
            audit(self.root)

    def test_private_files_and_dsn_are_rejected(self):
        for name, content in (('.env', 'secret'), ('data/private.sql', 'SQL'), ('data/private.txt', 'postgresql://fake:fake@example.invalid/db')):
            with self.subTest(name=name):
                path = self.root / name
                path.write_text(content)
                with self.assertRaises(SetupError):
                    audit(self.root)
                path.unlink()

    def test_password_only_leak_and_symlink_are_rejected(self):
        path = self.root / 'data/leak.txt'
        path.write_text('synthetic-password-for-test')
        with self.assertRaises(SetupError):
            audit(self.root, 'postgresql://test:synthetic-password-for-test@example.invalid/test')
        path.unlink()
        path.symlink_to(self.root / 'index.html')
        with self.assertRaises(SetupError):
            audit(self.root)


class RoleSetupRecoveryTests(unittest.TestCase):
    def test_uncertain_commit_preserves_new_local_credentials(self):
        from database import setup_ci_role
        fake_psycopg = MagicMock()
        fake_conninfo = MagicMock()
        fake_conninfo.conninfo_to_dict.return_value = {'host': 'example.invalid', 'dbname': 'fixture'}
        owner = MagicMock()
        owner.execute.return_value.fetchone.side_effect = [None, (False,)]
        owner.transaction.return_value.__exit__.side_effect = OSError('commit acknowledgement lost')
        manager = MagicMock()
        manager.__enter__.return_value = owner
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / '.env.ci'
            with patch.dict('sys.modules', {'psycopg': fake_psycopg, 'psycopg.conninfo': fake_conninfo}), \
                 patch.object(setup_ci_role, 'connect', return_value=manager), \
                 patch.object(setup_ci_role, 'database_url', return_value='synthetic'), \
                 patch.object(setup_ci_role, 'CI_ENV', target):
                with self.assertRaisesRegex(SetupError, 'preserved'):
                    setup_ci_role.setup()
            self.assertTrue(target.is_file())
            self.assertEqual(target.stat().st_mode & 0o777, 0o600)
            self.assertTrue(target.read_text().startswith('DATABASE_URL='))


if __name__ == '__main__':
    unittest.main()
