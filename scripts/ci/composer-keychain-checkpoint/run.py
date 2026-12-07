"""Two tiny simulator app builds; no Expo, Pods, relay or production signing."""

import hashlib
import json
import os
from pathlib import Path
import platform
import plistlib
import re
import signal
import subprocess
import sys
import tempfile
import uuid
from xml.parsers.expat import ExpatError

HERE = Path(__file__).resolve().parent
REF = 'refs/heads/test/mobile-composer-native-proof'
RUNTIME = 'com.apple.CoreSimulator.SimRuntime.iOS-26-5'
DEVICE = 'com.apple.CoreSimulator.SimDeviceType.iPhone-17'
SDK = 'iphonesimulator26.5'
NAME = 'ComposerKeychainProbe'
BUNDLE = 'invalid.example.composer-keychain-proof'


class CheckError(Exception):
    pass


def require(condition, message):
    if not condition:
        raise CheckError(message)


def admit():
    require(all(os.environ.get(name) == expected for name, expected in {
        'CHECKPOINT_REQUESTED': 'true', 'CHECKPOINT_CONFLICT': 'false',
        'GITHUB_EVENT_NAME': 'workflow_dispatch', 'GITHUB_REF': REF,
    }.items()), 'checkpoint denied: requires the exclusive manual diagnostic branch input')


def os_status(value):
    return type(value) is int and -(2**31) <= value < 2**31


def read_receipt(path):
    try:
        data = json.loads(path.read_bytes())
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict) or not os_status(data.get('add')):
        return None
    if data['add'] != 0:
        return data if data.keys() == {'add'} else None
    if (data.keys() == {'add', 'read', 'valueMatched', 'delete'}
            and os_status(data['read']) and os_status(data['delete'])
            and type(data['valueMatched']) is bool
            and (data['read'] == 0 or not data['valueMatched'])):
        return data
    return None


def classify(unsigned, adhoc):
    if unsigned is None or adhoc is None:
        return 'inconclusive'
    refused = any(unsigned.get(key, 0) != 0 for key in ('add', 'read', 'delete'))
    roundtrip = adhoc == dict(add=0, read=0, valueMatched=True, delete=0)
    return 'pass' if refused and roundtrip else 'fail'


def command(stage, *args, timeout=None, allow_failure=False):
    # Detached from the invoking process group so cancellation reaps exactly
    # this helper and its descendants. Never print native or Xcode raw output.
    with subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          start_new_session=True) as child:
        try:
            stdout, stderr = child.communicate(timeout=timeout)
        except BaseException:
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            raise
        if child.returncode and not allow_failure:
            raise CheckError(f'{stage}: subprocess exit {child.returncode}')
        return stdout, stderr, child.returncode


def verify_app(app, adhoc, *, name=NAME, bundle=BUNDLE):
    executable = app / name
    platform_info, _, _ = command('binary platform', 'xcrun', 'vtool', '-show-build', str(executable))
    require(re.search(rb'(?m)^\s*platform\s+IOSSIMULATOR\s*$', platform_info), 'not a simulator executable')
    architecture, _, _ = command('binary architecture', 'xcrun', 'lipo', '-archs', str(executable))
    require(architecture.strip() == b'arm64', 'fixture is not arm64-only')
    require(not any(app.glob('embedded.*provision')), 'fixture contains a provisioning profile')
    _, metadata, code = command('signature identity', '/usr/bin/codesign', '-dv', '--verbose=4', str(app),
                                allow_failure=not adhoc)
    if code:
        # Xcode's unsigned control may still have a linker-generated ad-hoc
        # signature. Absence of a signature is expected; other errors are not.
        require(b'code object is not signed at all' in metadata, 'could not identify control signature')
    else:
        lines = set(metadata.splitlines())
        require(b'Signature=adhoc' in lines and b'TeamIdentifier=not set' in lines
                and not any(line.startswith(b'Authority=') for line in lines), 'not a certificate-free ad-hoc signature')
        if adhoc:
            command('ad-hoc integrity', '/usr/bin/codesign', '--verify', '--strict', str(app))
        # Without --xml, codesign's native entitlement blob need not be a plist.
        entitlements, _, _ = command('signature entitlements', '/usr/bin/codesign', '-d',
                                     '--entitlements', '-', '--xml', str(app))
        if entitlements.strip():
            # The tiny project has no entitlement file. Permit only a local
            # identifier/debug entitlement emitted by simulator Xcode itself.
            try:
                supplied = plistlib.loads(entitlements, fmt=plistlib.FMT_XML)
            except (ExpatError, ValueError, plistlib.InvalidFileException):
                raise CheckError('simulator signature did not return an XML plist') from None
            require(isinstance(supplied, dict) and supplied.keys() <= {'application-identifier', 'get-task-allow'}
                    and supplied.get('application-identifier', bundle) == bundle
                    and type(supplied.get('get-task-allow', False)) is bool,
                    'unexpected signature entitlements on simulator app')
    return hashlib.sha256(executable.read_bytes()).hexdigest()


def run_trial(project, root, mode, result, owned):
    # Use the same command budgets as the chrome simulator lane for device
    # creation, boot, readiness, installation and launch. No polling a receipt:
    # simctl --console waits for the fixture to write atomically and exit.
    udid_bytes, _, _ = command('create', 'xcrun', 'simctl', 'create',
                               f'ComposerKeychain-{mode}-{uuid.uuid4()}', DEVICE, RUNTIME, timeout=120)
    udid = udid_bytes.decode().strip()
    require(str(uuid.UUID(udid)).upper() == udid.upper() and udid not in owned, 'invalid or reused simulator UDID')
    owned.append(udid)
    adhoc = mode == 'adhoc'
    derived = root / mode
    command(f'{mode} fixture build', 'xcodebuild', '-project', str(project), '-scheme', NAME,
            '-configuration', 'Release', '-sdk', SDK, '-destination', f'platform=iOS Simulator,id={udid}',
            '-derivedDataPath', str(derived), 'ARCHS=arm64', 'CODE_SIGN_STYLE=Manual',
            'DEVELOPMENT_TEAM=', 'PROVISIONING_PROFILE=', 'PROVISIONING_PROFILE_SPECIFIER=',
            'CODE_SIGN_ENTITLEMENTS=', f'CODE_SIGNING_ALLOWED={"YES" if adhoc else "NO"}',
            f'CODE_SIGN_IDENTITY={"-" if adhoc else ""}', 'build')
    app = derived / 'Build/Products/Release-iphonesimulator' / f'{NAME}.app'
    result['executableSha256'] = verify_app(app, adhoc)
    command('boot', 'xcrun', 'simctl', 'boot', udid, timeout=180)
    command('boot readiness', 'xcrun', 'simctl', 'bootstatus', udid, '-b', timeout=600)
    command('install', 'xcrun', 'simctl', 'install', udid, str(app), timeout=180)
    command('launch', 'xcrun', 'simctl', 'launch', '--console', udid, BUNDLE, timeout=120)
    container_bytes, _, _ = command('data container', 'xcrun', 'simctl', 'get_app_container', udid, BUNDLE, 'data', timeout=120)
    container = Path(container_bytes.decode().strip())
    require(container.is_absolute() and udid in container.parts, 'data container is not on the owned simulator')
    return read_receipt(container / 'Library/Caches/composer-keychain-receipt.json')


def reap(owned, metadata):
    for udid in owned[:]:
        try:
            command('shutdown', 'xcrun', 'simctl', 'shutdown', udid, timeout=120, allow_failure=True)
        finally:
            _, _, code = command('delete', 'xcrun', 'simctl', 'delete', udid, timeout=120, allow_failure=True)
            if code == 0:
                owned.remove(udid)
            else:
                metadata['cleanupFailures'] += 1


def hosted():
    require(os.environ.get('RUNNER_ENVIRONMENT') == 'github-hosted'
            and os.environ.get('GITHUB_ACTIONS') == 'true'
            and platform.system() == 'Darwin' and platform.machine() == 'arm64',
            'checkpoint requires a GitHub-hosted arm64 macOS runner')
    output = Path(os.environ['RUNNER_TEMP']) / 'composer-keychain-checkpoint.json'
    report = dict(status='inconclusive', runtime='iOS 26.5', architecture='arm64', cleanupFailures=0,
                  unsigned={}, adhoc={})
    owned = []
    try:
        sha, _, _ = command('checkout identity', 'git', 'rev-parse', 'HEAD')
        source = sha.decode().strip()
        require(re.fullmatch(r'[0-9a-f]{40}', source) and source == os.environ.get('GITHUB_SHA'), 'checkout SHA mismatch')
        report['sourceSha'] = source
        version, _, _ = command('Xcode identity', 'xcodebuild', '-version')
        identity = re.fullmatch(r'Xcode ([\d.]+)\s+Build version ([0-9A-Za-z]+)', version.decode().strip())
        require(identity, 'Xcode identity unrecognized')
        report['xcode'], report['xcodeBuild'] = identity.groups()
        sdk, _, _ = command('simulator SDK', 'xcrun', '--sdk', SDK, '--show-sdk-platform-path')
        require(Path(sdk.decode().strip()).name == 'iPhoneSimulator.platform', 'simulator SDK platform mismatch')
        state, _, _ = command('available runtimes', 'xcrun', 'simctl', 'list', 'runtimes', '--json', timeout=120)
        require(any(row.get('identifier') == RUNTIME and row.get('isAvailable') is True
                    for row in json.loads(state)['runtimes']), 'exact iOS 26.5 runtime unavailable')
        with tempfile.TemporaryDirectory(prefix='composer-keychain-', dir=output.parent) as build:
            root = Path(build)
            command('standalone project generation', 'ruby', str(HERE / 'project.rb'), build)
            for mode in ('unsigned', 'adhoc'):
                result = report[mode]
                result['receipt'] = None
                try:
                    result['receipt'] = run_trial(root / f'{NAME}.xcodeproj', root, mode, result, owned)
                    if result['receipt'] is None:
                        result['reason'] = 'missing or invalid Security receipt'
                except CheckError as error:
                    result['reason'] = str(error)
                except subprocess.TimeoutExpired:
                    result['reason'] = 'simulator operation timed out'
                reap(owned, report)
                require(not owned, 'owned simulator was not deleted')
            report['status'] = classify(report['unsigned']['receipt'], report['adhoc']['receipt'])
    except CheckError as error:
        report['reason'] = str(error)
    except subprocess.TimeoutExpired:
        report['reason'] = 'simulator operation timed out'
    except (InterruptedError, KeyboardInterrupt):
        report['reason'] = 'checkpoint interrupted'
    except Exception:
        report['reason'] = 'unexpected fixture infrastructure failure'
    finally:
        if owned:
            try:
                reap(owned, report)
            except (Exception, KeyboardInterrupt):
                report['cleanupFailures'] += 1
        if owned or report['cleanupFailures']:
            report['status'] = 'inconclusive'
        output.write_text(json.dumps(report, indent=2) + '\n')
        print(json.dumps(report))
    return int(report['status'] != 'pass')


def main():
    try:
        admit()
        if sys.argv[1:] == ['--admit']:
            return 0
        if len(sys.argv) == 4 and sys.argv[1] == '--classify':
            receipts = [read_receipt(Path(path)) for path in sys.argv[2:]]
            status = classify(*receipts)
            print(json.dumps({'status': status, 'unsigned': receipts[0], 'adhoc': receipts[1]}))
            return int(status != 'pass')
        require(len(sys.argv) == 1, 'invalid checkpoint arguments')

        def interrupted(_signum, _frame):
            raise InterruptedError

        signal.signal(signal.SIGTERM, interrupted)
        return hosted()
    except CheckError as error:
        print(error, file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
