"""Targeted negative controls for the diagnostic producer/consumer."""
import json
import os
from pathlib import Path
import plistlib
import platform
import runpy
import shutil
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).with_name('composer-picker-app.py')
MODULE = runpy.run_path(str(SCRIPT))
VALID = dict(PICKER_ADHOC='true', PICKER_CONFLICT='false', GITHUB_EVENT_NAME='workflow_dispatch',
             GITHUB_REF='refs/heads/test/mobile-composer-native-proof')


def run(*args, **overrides):
    return subprocess.run([sys.executable, str(SCRIPT), *args], capture_output=True, text=True,
                          env={**os.environ, **VALID, **overrides})


class PickerApp(unittest.TestCase):
    def test_default_and_exclusive_route(self):
        default = run('--build-args', PICKER_ADHOC='false', GITHUB_REF='refs/heads/main', GITHUB_EVENT_NAME='push')
        self.assertEqual((default.returncode, default.stdout.splitlines()), (0, ['CODE_SIGNING_ALLOWED=NO']))
        self.assertEqual(run('--admit').returncode, 0)
        for overrides in (dict(GITHUB_REF='refs/heads/main'), dict(GITHUB_REF='refs/tags/test'),
                          dict(GITHUB_EVENT_NAME='pull_request'), dict(GITHUB_EVENT_NAME='workflow_call'),
                          dict(PICKER_CONFLICT='true'), dict(PICKER_CONFLICT='')):
            with self.subTest(overrides=overrides):
                rejected = run('--admit', **overrides)
                self.assertNotEqual(rejected.returncode, 0)
                self.assertIn('ad-hoc picker build denied', rejected.stderr)
        flags = MODULE['build_args'](VALID)
        self.assertEqual(flags[:2], ['-sdk', 'iphonesimulator26.5'])
        self.assertIn('CODE_SIGN_IDENTITY=-', flags)
        for field in ('DEVELOPMENT_TEAM', 'PROVISIONING_PROFILE', 'PROVISIONING_PROFILE_SPECIFIER', 'CODE_SIGN_ENTITLEMENTS'):
            self.assertIn(field + '=', flags)

    def test_hidden_upload_is_picker_only_and_preflighted(self):
        workflow = (SCRIPT.parents[2] / '.github/workflows/ios.yml').read_text()
        self.assertIn('include-hidden-files: ${{ inputs.composer_picker_adhoc == true }}', workflow)
        self.assertIn('composer-picker-app.py --check-hidden-upload', workflow)

    def test_only_sealed_hidden_picker_assets_can_be_uploaded(self):
        parent = os.environ.get('LOCAL_OPERATOR_SCRATCHPAD') or os.environ.get('RUNNER_TEMP') or Path.home()
        with tempfile.TemporaryDirectory(prefix='picker-hidden-', dir=parent) as directory:
            root = Path(directory)
            app, launch, frames = (root / name for name in ('LocalOperator.app', 'launch', 'frames'))
            for path in (app, launch, frames):
                path.mkdir()
            valid = Path('assets/node_modules/.pnpm/expo-router@1/node_modules/expo-router/assets/mask.png')
            (app / valid).parent.mkdir(parents=True)
            (app / valid).write_bytes(b'fixture image')
            (app / '_CodeSignature').mkdir()
            manifest = app / '_CodeSignature/CodeResources'
            manifest.write_bytes(plistlib.dumps({'files2': {str(valid): b'fixture seal'}}))
            check = MODULE['check_hidden_upload']
            self.assertEqual(check(app, launch, frames), 1)
            manifest.write_bytes(plistlib.dumps({'files2': {}}))
            with self.assertRaisesRegex(MODULE['CheckError'], 'unexpected hidden'):
                check(app, launch, frames)
            manifest.write_bytes(plistlib.dumps({'files2': {str(valid): b'fixture seal'}}))
            (launch / '.unexpected').write_text('must remain local')
            with self.assertRaisesRegex(MODULE['CheckError'], 'unexpected hidden'):
                check(app, launch, frames)

    def test_identity_refuses_mutation_or_wrong_run(self):
        observed = dict(artifact=MODULE['ARTIFACT'], sourceSha='a' * 40, signing='xcode-simulator-adhoc',
                        executableSha256='b' * 64, runId='12', runAttempt='2')
        match = MODULE['match_identity']
        self.assertEqual(match(dict(observed), observed), observed)
        for key in observed:
            with self.subTest(key=key), self.assertRaisesRegex(MODULE['CheckError'], 'archived picker identity differs'):
                match({**observed, key: 'mismatch'}, observed)

    @unittest.skipUnless(platform.system() == 'Darwin', 'real macOS vtool negative control')
    def test_real_verifier_refuses_a_macos_macho_even_with_a_manifest(self):
        parent = os.environ.get('LOCAL_OPERATOR_SCRATCHPAD') or os.environ.get('RUNNER_TEMP') or Path.home()
        with tempfile.TemporaryDirectory(prefix='picker-identity-', dir=parent) as directory:
            app = Path(directory) / 'negative.app'
            app.mkdir()
            shutil.copyfile('/usr/bin/true', app / 'Probe')
            (app / 'Info.plist').write_bytes(plistlib.dumps(dict(CFBundleIdentifier=MODULE['APP_BUNDLE'], CFBundleExecutable='Probe')))
            manifest = app / 'manifest.json'
            manifest.write_text(json.dumps({'signing': 'xcode-simulator-adhoc'}))
            result = run('--verify-identity', str(app), str(manifest), 'b' * 40, '7', '1')
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('not a simulator executable', result.stderr)
            self.assertEqual(result.stdout, '')


if __name__ == '__main__':
    unittest.main()
