"""Build-time options and byte identity for the isolated composer picker app."""
import json
import os
from pathlib import Path
import plistlib
import re
import runpy
import sys

# Reuse the hosted checkpoint's tested Mach-O and codesign inspection; do not
# change or re-sign the downloaded app.
SUPPORT = runpy.run_path(str(Path(__file__).with_name('composer-keychain-checkpoint') / 'run.py'))
REF, SDK = SUPPORT['REF'], SUPPORT['SDK']
CheckError, require, command, verify_app = (SUPPORT[key] for key in ('CheckError', 'require', 'command', 'verify_app'))
ARTIFACT = 'ios-simulator-composer-picker-adhoc'
APP_BUNDLE = 'com.localoperator.mobile'  # The actual Expo app; never the standalone checkpoint fixture.


def build_args(env):
    if env.get('PICKER_ADHOC') == 'false':
        return ['CODE_SIGNING_ALLOWED=NO']
    require(env.get('PICKER_ADHOC') == 'true' and env.get('PICKER_CONFLICT') == 'false'
            and env.get('GITHUB_EVENT_NAME') == 'workflow_dispatch' and env.get('GITHUB_REF') == REF,
            'ad-hoc picker build denied: requires exclusive dispatch on the diagnostic branch')
    return ['-sdk', SDK, 'ARCHS=arm64', 'CODE_SIGNING_ALLOWED=YES', 'CODE_SIGN_IDENTITY=-',
            'CODE_SIGN_STYLE=Manual', 'DEVELOPMENT_TEAM=', 'PROVISIONING_PROFILE=',
            'PROVISIONING_PROFILE_SPECIFIER=', 'CODE_SIGN_ENTITLEMENTS=']


def identity(app, sha, run, attempt):
    require(re.fullmatch(r'[0-9a-f]{40}', sha) and re.fullmatch(r'[1-9][0-9]*', run)
            and re.fullmatch(r'[1-9][0-9]*', attempt), 'invalid build provenance for picker identity')
    info = plistlib.loads((app / 'Info.plist').read_bytes())
    name, bundle = info.get('CFBundleExecutable'), info.get('CFBundleIdentifier')
    require(isinstance(name, str) and name not in {'', '.', '..'} and Path(name).name == name
            and bundle == APP_BUNDLE, 'invalid picker bundle identity')
    digest = verify_app(app, True, name=name, bundle=bundle)
    return dict(artifact=ARTIFACT, signing='xcode-simulator-adhoc', sdk=SDK, platform='IOSSIMULATOR',
                architecture='arm64', sourceSha=sha, runId=run, runAttempt=attempt,
                workflow='.github/workflows/ios.yml', branch=REF.removeprefix('refs/heads/'),
                bundleId=bundle, executable=name, executableSha256=digest)


def check_hidden_upload(app, launch, frames):
    # upload-artifact's default discards the .pnpm component of sealed Expo
    # images. Opt in only after checking the exact output trees. Hidden files
    # elsewhere (including logs) must never come along with this diagnostic.
    sealed = plistlib.loads((app / '_CodeSignature/CodeResources').read_bytes())['files2']
    count = 0
    for root in (app, launch, frames):
        require(root.is_dir() and not root.is_symlink(), 'invalid picker upload root')
        for path in root.rglob('*'):
            require(not path.is_symlink(), 'symlink in picker upload refused')
            relative = path.relative_to(root)
            hidden = [part for part in relative.parts if part.startswith('.')]
            if not hidden:
                continue
            parts = relative.parts
            require(root == app and hidden == ['.pnpm'] and parts[:3] == ('assets', 'node_modules', '.pnpm'),
                    'unexpected hidden path in picker upload')
            if path.is_file():
                require(len(parts) >= 8 and parts[3].startswith('expo-router@')
                        and parts[4:7] == ('node_modules', 'expo-router', 'assets')
                        and path.suffix == '.png' and relative.as_posix() in sealed,
                        'unexpected hidden resource in picker upload')
                count += 1
    return count


def match_identity(published, observed):
    require(published == observed, 'archived picker identity differs from the verified simulator app or build run')
    return observed


def main(args):
    mode, *rest = args
    if mode in {'--admit', '--build-args', '--write-identity', '--check-hidden-upload'}:
        flags = build_args(os.environ)
        if mode != '--build-args':
            require('-sdk' in flags, 'ad-hoc picker build was not selected')
    if mode == '--admit' and not rest:
        return
    if mode == '--build-args' and not rest:
        if '-sdk' in flags:
            sdk_path, _, _ = command('picker simulator SDK', 'xcrun', '--sdk', SDK, '--show-sdk-platform-path')
            require(Path(sdk_path.decode().strip()).name == 'iPhoneSimulator.platform', 'picker SDK is not a simulator SDK')
        print('\n'.join(flags))
        return
    if mode == '--write-identity' and len(rest) == 2:
        root, path = map(Path, rest)
        apps = list(root.glob('*.app'))
        require(len(apps) == 1, 'expected one built picker simulator app')
        head, _, _ = command('picker checkout SHA', 'git', 'rev-parse', 'HEAD')
        sha = os.environ['GITHUB_SHA']
        require(head.decode().strip() == sha, 'picker checkout SHA mismatch')
        observed = identity(apps[0], sha, os.environ['GITHUB_RUN_ID'], os.environ['GITHUB_RUN_ATTEMPT'])
        path.write_text(json.dumps(observed, indent=2) + '\n')
        print(json.dumps(observed))
        return
    if mode == '--check-hidden-upload' and len(rest) == 3:
        root, launch, frames = map(Path, rest)
        apps = list(root.glob('*.app'))
        require(len(apps) == 1, 'expected one built picker simulator app')
        count = check_hidden_upload(apps[0], launch, frames)
        print(f'Checked picker upload: {count} hidden sealed Expo images')
        return
    if mode == '--verify-identity' and len(rest) == 5:
        app, file, sha, run, attempt = rest
        print(json.dumps(match_identity(json.loads(Path(file).read_bytes()), identity(Path(app), sha, run, attempt))))
        return
    raise CheckError('invalid picker identity command')


if __name__ == '__main__':
    try:
        main(sys.argv[1:])
    except CheckError as error:
        sys.exit(str(error))
    except (IndexError, KeyError, OSError, ValueError, plistlib.InvalidFileException):
        sys.exit('picker identity inputs missing or invalid')
