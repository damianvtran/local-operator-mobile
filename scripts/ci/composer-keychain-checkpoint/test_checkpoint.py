import json
import os
from pathlib import Path
import plistlib
import re
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import run as checkpoint

HERE = Path(__file__).resolve().parent
REF = 'refs/heads/test/mobile-composer-native-proof'
VALID = dict(GITHUB_EVENT_NAME='workflow_dispatch', GITHUB_REF=REF,
             CHECKPOINT_REQUESTED='true', CHECKPOINT_CONFLICT='false')


def run(*args, **overrides):
    return subprocess.run([sys.executable, str(HERE / 'run.py'), *args],
                          env={**os.environ, **VALID, **overrides}, capture_output=True, text=True)


class Checkpoint(unittest.TestCase):
    def test_admission_refuses_wrong_ref_event_and_any_conflict(self):
        self.assertEqual(run('--admit').returncode, 0)
        for override in (dict(GITHUB_REF='refs/heads/main'), dict(GITHUB_REF='refs/tags/diagnostic'),
                         dict(GITHUB_EVENT_NAME='push'), dict(GITHUB_EVENT_NAME='workflow_call'),
                         dict(CHECKPOINT_REQUESTED='false'), dict(CHECKPOINT_CONFLICT='true'),
                         dict(CHECKPOINT_CONFLICT='')):
            with self.subTest(override=override):
                rejected = run('--admit', **override)
                self.assertNotEqual(rejected.returncode, 0)
                self.assertIn('checkpoint denied', rejected.stderr)

    def test_execution_refuses_a_non_hosted_runner_before_setup(self):
        result = run(RUNNER_ENVIRONMENT='self-hosted', GITHUB_ACTIONS='true')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('requires a GitHub-hosted arm64 macOS runner', result.stderr)
        self.assertEqual(result.stdout, '')

    def test_workflow_denies_other_jobs_and_requires_admission(self):
        workflow = (HERE.parents[2] / '.github/workflows/ios.yml').read_text()
        jobs = dict(re.findall(r'^  ([a-z][\w-]*):\n(.*?)(?=^  [a-z][\w-]*:\n|\Z)',
                               workflow.split('\njobs:\n', 1)[1], re.M | re.S))
        for name in ('changes', 'ios', 'signin-app-proof', 'credentials', 'internal'):
            self.assertIn('inputs.composer_keychain_checkpoint != true', jobs[name], name)
        gate = jobs['composer-keychain-admission']
        for option in ('signed_export_only', 'testflight_upload', 'signin_app_proof'):
            self.assertIn(f'inputs.{option} == true', gate)
        self.assertIn('runs-on: ubuntu-latest', gate)
        self.assertIn('run.py --admit', gate)
        probe = jobs['composer-keychain-checkpoint']
        self.assertIn('needs: composer-keychain-admission', probe)
        self.assertIn(f"github.ref == '{REF}'", probe)
        for job in (gate, probe):
            self.assertIn('contents: read', job)
            self.assertIn('persist-credentials: false', job)
            self.assertNotRegex(job, r'(?m)^    environment:|secrets\.')

    def test_entitlements_request_xml_and_reject_malformed_output(self):
        def fixture(stage, *args, **_kwargs):
            if stage == 'binary platform':
                return b'platform IOSSIMULATOR\n', b'', 0
            if stage == 'binary architecture':
                return b'arm64\n', b'', 0
            if stage == 'signature identity':
                return b'', b'Signature=adhoc\nTeamIdentifier=not set\n', 0
            if stage == 'ad-hoc integrity':
                return b'', b'', 0
            if stage == 'signature entitlements':
                # Without --xml, codesign may emit its default binary format.
                return (payload if '--xml' in args else b'raw entitlement output', b'', 0)
            raise AssertionError(stage)

        scratch = os.environ.get('LOCAL_OPERATOR_SCRATCHPAD') or os.environ.get('RUNNER_TEMP') or Path.home()
        with tempfile.TemporaryDirectory(prefix='composer-signature-', dir=scratch) as temp:
            app = Path(temp)
            (app / checkpoint.NAME).write_bytes(b'fixture executable')
            with patch.object(checkpoint, 'command', side_effect=fixture):
                payload = plistlib.dumps({'application-identifier': checkpoint.BUNDLE})
                self.assertRegex(checkpoint.verify_app(app, True), r'^[0-9a-f]{64}$')
                payload = b'raw entitlement output'
                with self.assertRaisesRegex(checkpoint.CheckError, '^simulator signature did not return an XML plist$'):
                    checkpoint.verify_app(app, True)

    def test_receipts_distinguish_pass_fail_and_inconclusive_without_echoing_input(self):
        ok = dict(add=0, read=0, valueMatched=True, delete=0)
        refusal = dict(add=-25308)  # An arbitrary OSStatus, not an app diagnosis.
        scratch = os.environ.get('LOCAL_OPERATOR_SCRATCHPAD') or os.environ.get('RUNNER_TEMP') or Path.home()
        with tempfile.TemporaryDirectory(prefix='composer-receipt-', dir=scratch) as temp:
            for unsigned, candidate, expected in ((refusal, ok, 'pass'), (ok, ok, 'fail'),
                                                    ({**ok, 'valueMatched': False}, ok, 'fail'),
                                                    (refusal, {**ok, 'delete': -1}, 'fail'),
                                                    (refusal, refusal, 'fail'), (None, ok, 'inconclusive'),
                                                    (dict(add=0), ok, 'inconclusive'),
                                                    (dict(add=True), ok, 'inconclusive'),
                                                    (dict(add=-1, extra='not-a-receipt'), ok, 'inconclusive')):
                with self.subTest(expected=expected, unsigned=unsigned):
                    paths = [Path(temp) / row for row in ('unsigned', 'adhoc')]
                    for path, data in zip(paths, (unsigned, candidate)):
                        path.unlink(missing_ok=True)
                        if data is not None:
                            path.write_text(json.dumps(data))
                    result = run('--classify', *map(str, paths))
                    self.assertEqual(json.loads(result.stdout)['status'], expected)
                    self.assertEqual(result.returncode == 0, expected == 'pass')
                    self.assertNotIn('not-a-receipt', result.stdout + result.stderr)


if __name__ == '__main__':
    unittest.main()
