"""Branch-only simulator walk; never run on an operator's device or preferences."""
import contextlib
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import secrets
import shutil
import signal
import struct
import subprocess as sp
import time
import urllib.request

APP = 'com.localoperator.mobile'
PROMPT = 'Motion check'
JS = '445f208ea98debb7c3e92b9c6f4471b01e148df7cc3a22ab70427e0293e12dd2'
CYCLE = 24  # Contours in src/features/chat-background/brand.tsx, both planes


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def save(name, data):
    (out / name).write_text(json.dumps(data, indent=2) + '\n')


@contextlib.contextmanager
def group(*args, stop=signal.SIGTERM, **kwargs):
    proc = sp.Popen(args, env=env, text=True, start_new_session=True, **kwargs)
    try:
        yield proc
    finally:
        with contextlib.suppress(ProcessLookupError):
            os.killpg(proc.pid, stop)
        try:
            proc.wait(timeout=180)  # same bound as other simctl operations
        except sp.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()
            raise


def run(*args, timeout=180):
    with group(*args, stdout=sp.PIPE) as p:
        result, _ = p.communicate(timeout=timeout)
        require(p.returncode == 0, f'{args[0]} {args[1]} failed: {p.returncode}')
        return result.strip()


def sim(action, *args, **kw):
    return run('xcrun', 'simctl', action, udid, *args, **kw)


def identity(app):
    info = plistlib.loads((app / 'Info.plist').read_bytes())
    got = [info[k] for k in ('CFBundleIdentifier', 'CFBundleShortVersionString', 'CFBundleVersion', 'CFBundleSupportedPlatforms')]
    require(got == [APP, '0.0.0', '2644', ['iPhoneSimulator']], 'unexpected app metadata')
    bundle = (app / 'main.jsbundle').read_bytes()
    require(bundle[:12].hex() == 'c61fbc03c103191f62000000' and all(
        key in bundle for key in (b'chat-background-', b'own-tunnel-test', b'startup-transcript')),
        'unexpected Hermes format or missing release surfaces')
    return dict(metadata=got, jsSha256=hashlib.sha256(bundle).hexdigest(),
                hermesSourceHash=bundle[12:32].hex(),
                executableSha256=hashlib.sha256((app / 'LocalOperator').read_bytes()).hexdigest(),
                dylibs={f.name: hashlib.sha256(f.read_bytes()).hexdigest() for f in app.glob('*.dylib')})


def pid():
    listing = sim('spawn', 'launchctl', 'list')
    ids = re.findall(r'^\s*(\d+)\s+\S+\s+(?:com\.apple\.)?UIKitApplication:' + re.escape(APP) + r'(?:\[|$)', listing, re.M)
    require(len(ids) == 1, 'expected exactly one running Local Operator')
    return ids[0]


def sample(process):
    # Darwin ps TIME is cumulative user+kernel CPU (not smoothed %CPU).
    cpu, rss, state = run('ps', '-p', process, '-o', 'time=,rss=,state=').split()
    seconds = 0.0
    for number in cpu.split(':'):
        seconds = seconds * 60 + float(number)
    return dict(monotonic=time.monotonic(), cpuSeconds=seconds, rssKiB=int(rss), state=state)


def screenshot(label):
    sim('io', 'screenshot', out / f'{label}.png')


def capture(label, action=None):
    print('Recording', label)
    require(pid() == process, 'app restarted before capture')
    movie = out / f'{label}.mp4'
    samples = []
    with group('xcrun', 'simctl', 'io', udid, 'recordVideo', '--codec=h264', movie,
               stop=signal.SIGINT) as video:
        if action:
            before = sample(process)
            action()
            after = sample(process)
        # Keep lossless comparisons out of the resource / recording interval.
        # One full loop at one resource sample per second for steady phases.
        start = time.monotonic()
        for tick in range((CYCLE if not action else CYCLE // 4) + 1):
            time.sleep(max(0, start + tick - time.monotonic()))
            require(video.poll() is None, 'simctl stopped recording')
            samples.append(sample(process))
    require(movie.stat().st_size > 0 and pid() == process, 'missing video or app restarted')
    a, b = samples[0], samples[-1]
    elapsed = b['monotonic'] - a['monotonic']
    stats = dict(pid=process, seconds=elapsed, scope='post-action' if action else 'steady',
                 oneCorePercent=100 * (b['cpuSeconds'] - a['cpuSeconds']) / elapsed,
                 peakRssKiB=max(x['rssKiB'] for x in samples))
    if action:
        stats.update(actionStart=before, actionEnd=after)
    save(label + '.json', {**stats, 'samples': samples})
    print(label, stats)
    screenshot(label)
    if label in ('new', 'active', 'reduced'):
        # Quarter-cycle PNG pairs distinguish real motion from codec shimmer.
        time.sleep(CYCLE / 4)
        screenshot(label + '-quarter')


def connection_helper(origin, password):
    # Run 53219964765: login 303, list 200 and a green verdict, but Maestro
    # failed exact text matching on the alert. Use the actual state transition
    # (OwnTunnel.canSave iff verdict.kind == 'ok') AND the native HTTP ledger.
    helper = Path('e2e/maestro/theme-proof/connect-relay-ios.yaml').read_text()
    before, marker, _ = helper.partition('- scrollUntilVisible:\n    element:\n      id: "own-tunnel-test"')
    require(marker and 'Plain http:// is allowed' in before, 'connection helper changed')
    # Private file (0600), no nested-flow interpolation or credentials in argv.
    # Use the helper's existing cold-screen budget for transitions on this
    # hosted simulator. R1/R2 connect took 464/388s, not a single short poll.
    before = before.replace('${APP_ID}', APP).replace('${RELAY_URL}', json.dumps(origin))
    before = before.replace('${RELAY_PASSWORD}', json.dumps(password))
    return before + '''- scrollUntilVisible:
    element:
      id: custom-connect
    direction: DOWN
    timeout: 15000
- assertVisible:
    id: custom-connect
    enabled: false
- assertVisible:
    id: own-tunnel-test
- tapOn:
    id: own-tunnel-test
    enabled: true
- extendedWaitUntil:
    visible:
      id: custom-connect
      enabled: true
    timeout: 78000
- tapOn:
    id: custom-connect
    enabled: true
    retryTapIfNoChange: false
    waitToSettleTimeoutMs: 10000
''' + PRIMER


def admission(origin, label='connect'):
    port = int(origin.rsplit(':', 1)[1])
    with urllib.request.urlopen(f'http://127.0.0.1:{port}/__mock/record', timeout=5) as res:
        requests = json.load(res)['requests']
    rows, timings = [], []
    kinds = {('POST', '/login'): 'login', ('GET', '/api/sessions'): 'list',
             ('GET', '/'): 'redirect', ('GET', '/login'): 'login-form',
             ('GET', '/api/models'): 'models', ('POST', '/api/sessions/start'): 'start'}
    for row in requests:
        endpoint = (row.get('method'), row.get('path', '').split('?')[0])
        kind = kinds.get(endpoint)
        if kind:
            timings.append(dict(kind=kind, status=row['status'], at=row.get('at'), serverMs=row.get('ms')))
            if kind in ('login', 'list'):
                rows.append((kind, row['status']))
    save(label + '-transport.json', timings)
    save('native-admission.json', rows)
    print('Native admission (method classes and status only):', rows)
    return ('login', 303) in rows and ('list', 200) in rows[rows.index(('login', 303)) + 1:]


def driver_evidence(label, steps, log, failed):
    # Keep the last completed/failed COMMAND (including non-id assertions),
    # never the arguments, hierarchy values, debug ZIP, or unmasked frame.
    selectors = set(re.findall(r'id: "?([a-z][a-z-]+)', steps))
    selectors.update(('Connected', 'Plain http:// is allowed', 'return', 'Reduce Motion', 'Accessibility', 'Motion',
                      'Not Now', 'Save Password?', 'own-tunnel-connect-refused', 'own-tunnel-connect-retry',
                      'own-tunnel-unsaved'))
    commands = []
    for line in re.sub(r'\x1b\[[0-9;]*[a-zA-Z]', '', log).splitlines():
        status = re.search(r'\b(COMPLETED|FAILED|SKIPPED|TIMED_OUT)\b', line)
        if status:
            commands.append([status[1], sorted(s for s in selectors if s in line)])
    save(f'{label}-commands.json', commands)
    print('Last driver operations:', commands[-4:])
    if not failed:
        return
    if not label.startswith('connect'):
        screenshot(label + '-failed')
        return
    result = run('maestro', '--device', udid, 'hierarchy', timeout=600)
    tree = json.loads(result[result.index('{'):result.rindex('}') + 1])
    catalogue = json.loads(Path('src/i18n/catalogues/en/mobile.computers.json').read_text())
    verdicts = [key.split('.')[-1] for key, text in catalogue.items()
                if '.verdict_' in key and text.split('{')[0] and text.split('{')[0] in result]
    boxes, frames = {}, []
    def walk(node, depth=0):
        attrs = node.get('attributes') or {}
        name = attrs.get('resource-id')
        box = re.fullmatch(r'\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]', attrs.get('bounds') or '')
        if box:
            rect = list(map(int, box.groups()))
            if name in selectors:
                boxes[name] = rect
            if depth <= 2 and rect[:2] == [0, 0]:
                frames.append(rect[2:])  # chrome-ios-proof-contract.ts:gestureGeometry
        for child in node.get('children') or []:
            walk(child, depth + 1)
    walk(tree)
    save(label + '-screen.json', {'controls': boxes, 'verdictKeys': verdicts})
    print('Visible control IDs and verdict keys:', sorted(boxes), verdicts)
    # Only crop the test/answer card bounded by two known controls below
    # both input fields. No export without a proven point-to-pixel mapping.
    test, save_button = boxes.get('own-tunnel-test'), boxes.get('custom-connect')
    if 'Save Password' not in result and ('home-screen' in boxes or 'notification-primer-not-now' in boxes) and not any(
            name.startswith(('custom-', 'own-tunnel-')) for name in boxes):
        screenshot(label + '-home-failed')
        return
    if not test or not save_button or not frames or 'return' in boxes:
        return
    if any(boxes[name][3] > test[1] for name in ('custom-url-field', 'custom-password-field') if name in boxes):
        return
    raw = work / 'error-private.png'
    sim('io', 'screenshot', raw)
    width, height = struct.unpack('>II', raw.read_bytes()[16:24])
    w, h = max(frames, key=lambda pair: pair[0] * pair[1])
    if w <= 0 or width * h != height * w:
        return
    scale = width / w
    top, bottom = round(test[1] * scale), min(height, round(save_button[3] * scale))
    if 0 < top < bottom and test[3] <= save_button[1]:
        run('sips', '--cropToHeightWidth', str(bottom - top), str(width),
            '--cropOffset', str(top), '0', raw, '--out', out / (label + '-test-card.png'))


def flow(label, steps, bundle=APP):
    print('Driving', label)
    started = time.monotonic()
    # All Maestro output (including failure images and typed inputs) stays private.
    path = work / (label + '.yaml')
    header = f'appId: {bundle}\n'
    path.write_text(header + '---\n' + steps)
    config = work / 'config.yaml'
    config.write_text(f'flows: ["{path.name}"]\n')
    try:
        with group('maestro', '--device', udid, 'test', '--config', config,
                   '--test-output-dir', work / ('driver-' + label), path,
                   stdout=sp.PIPE, stderr=sp.STDOUT) as driver:
            try:
                log, _ = driver.communicate(timeout=2100)  # theme-ios-proof's walk
            except sp.TimeoutExpired:
                # Reap the driver before any diagnostic hierarchy request.
                os.killpg(driver.pid, signal.SIGKILL)
                log, _ = driver.communicate()
            try:
                if label.startswith('connect'):
                    steps += (work / 'connect-relay-ios.yaml').read_text()
                driver_evidence(label, steps, log, bool(driver.returncode))
            except Exception as exc:
                print('Additional driver evidence unavailable:', type(exc).__name__)
            require(driver.returncode == 0, 'Maestro failed: ' + label)
    finally:
        save(label + '-driver-time.json', dict(elapsedSeconds=time.monotonic() - started))
        path.unlink()


CONNECT = '''- launchApp:
    clearState: true
- runFlow: connect-relay-ios.yaml
- extendedWaitUntil:
    visible:
      id: composer-input
    timeout: 78000
- assertVisible:
    id: home-screen
- assertNotVisible:
    id: notification-primer
- assertNotVisible:
    id: startup-transcript
'''
# The Xcode-linked Keychain identity enables iOS AutoFill. PR #441's
# 47559289376 / 47561398088 captures show two distinct obscuring modals.
# Its bounded taps (47563158083: max 9346 ms across nine completed taps)
# dismiss only the OS's case-sensitive Not Now and the app primer by ID.
PRIMER = '''- extendedWaitUntil:
    visible: "Save Password?"
    timeout: 30000
    optional: true
- tapOn:
    text: "(?-i)Not Now"
    optional: true
    waitToSettleTimeoutMs: 10000
    retryTapIfNoChange: false
- extendedWaitUntil:
    visible:
      id: notification-primer-not-now
    timeout: 30000
    optional: true
- tapOn:
    id: notification-primer-not-now
    optional: true
    waitToSettleTimeoutMs: 10000
    retryTapIfNoChange: false
- extendedWaitUntil:
    notVisible:
      id: notification-primer-not-now
    timeout: 15000
    optional: true
'''
# The local relay adopts the transcript on Home; only Cloud pushes session-screen.
SEND = f'''- tapOn:
    id: composer-input
- inputText: "{PROMPT}"
- tapOn:
    id: composer-send
    enabled: true
- extendedWaitUntil:
    visible:
      id: startup-transcript
    timeout: 78000
'''
MOTION = '''- scrollUntilVisible:
    element:
      text: "Accessibility(,.*)?"
    direction: DOWN
    timeout: 78000
- tapOn: "Accessibility(,.*)?"
- scrollUntilVisible:
    element:
      text: "Motion(,.*)?"
    direction: DOWN
    timeout: 78000
- tapOn: "Motion(,.*)?"
- extendedWaitUntil:
    visible:
      text: "Reduce Motion(,.*)?"
    timeout: 78000
'''


def check_send(origin, *, sent=True):
    # No prompts, URLs, cookies, or raw request journal in the receipt.
    port = int(origin.rsplit(':', 1)[1])
    with urllib.request.urlopen(f'http://127.0.0.1:{port}/__mock/startup', timeout=5) as res:
        data = json.load(res)
    created, admitted = data['createdSessions'], data['admissions']
    if not sent:
        save('before-send.json', dict(created=len(created), admitted=len(admitted)))
        require(not created and not admitted, 'expected fresh chat before send')
        return
    match = len(created) == len(admitted) == 1 and created[0]['sessionId'] == admitted[0]['sessionId'] and (
        admitted[0]['op'] == 'prompt' and admitted[0]['body']['text'] == PROMPT)
    save('send.json', dict(created=len(created), admitted=len(admitted), sameSessionAndPrompt=match))
    require(match, 'first prompt not admitted exactly once to the new session')


def transient_test(rows, commands, screen):
    # R3: login without list. #441 run 47694875431: native timeout even
    # though the list reached the server. Retry only a completed refusal
    # before Save. Never retry a save, a stale selector or a send.
    ui = screen['controls']
    if ['COMPLETED', ['own-tunnel-test']] not in commands:
        return False
    login_only = rows == [['login', 303]] and bool({'verdict_unreachable', 'verdict_timeout'} & set(screen['verdictKeys']))
    late_list = rows == [['login', 303], ['list', 200]] and 'verdict_timeout' in screen['verdictKeys']
    return ((login_only or late_list) and {'own-tunnel-test', 'custom-connect'} <= ui.keys()
            and ['FAILED', ['custom-connect']] in commands
            and ['COMPLETED', ['custom-connect']] not in commands[commands.index(['COMPLETED', ['own-tunnel-test']]) + 1:])


def connect(origin, password):
    helper = work / 'connect-relay-ios.yaml'
    steps = connection_helper(origin, password)
    helper.write_text(steps)
    try:
        try:
            flow('connect', CONNECT)
        except RuntimeError:
            admission(origin)
            files = [out / name for name in ('native-admission.json', 'connect-commands.json', 'connect-screen.json')]
            if not all(path.exists() for path in files) or not transient_test(*(json.loads(path.read_text()) for path in files)):
                raise
            check_send(origin, sent=False)
            # R3's transient occurred once. Use a single warm, read-only
            # connection-test recovery on the same form, without retyping.
            print('Observed authenticated transport interruption; retesting existing form')
            tail = steps[steps.index('- assertVisible:\n    id: custom-connect'):]
            helper.write_text(f'appId: {APP}\n---\n' + tail)
            flow('connect-retest', CONNECT[CONNECT.index('- runFlow:'):])
    finally:
        helper.unlink()
        admitted = admission(origin, 'final-connect')
    require(admitted, 'native login and list not witnessed')


@contextlib.contextmanager
def transport_monitor():
    # CFNetwork events can contain URLs. Project only Apple error domain,
    # code and time into evidence; never publish the event or its userInfo.
    path = work / 'connect-private.log'
    predicate = 'process == "LocalOperator" AND (subsystem == "com.apple.CFNetwork" OR subsystem == "com.apple.network")'
    live = False
    try:
        with path.open('w') as log, group('xcrun', 'simctl', 'spawn', udid, 'log', 'stream',
                '--style', 'compact', '--level', 'info', '--predicate', predicate, stdout=log, stderr=sp.DEVNULL) as monitor:
            try:
                yield
            finally:
                live = monitor.poll() is None
    finally:
        errors = []
        for line in path.read_text(errors='replace').splitlines():
            stamp = re.match(r'\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)?', line)
            for domain, code in re.findall(r'(NSURLErrorDomain|kCFErrorDomainCFNetwork|NSPOSIXErrorDomain|Error Domain=NWError)\s+Code=(-?\d{1,5})\b', line):
                errors.append(dict(time=stamp[0] if stamp else None, domain=domain, code=int(code)))
            for code in re.findall(r'finished with error \[(-?\d{1,5})\]', line):
                errors.append(dict(time=stamp[0] if stamp else None, domain='task', code=int(code)))
        save('native-network.json', dict(monitorAlive=live, errors=errors))


def exercise(origin):
    # A media or driver failure never erases other phases. Record the failure
    # immediately and fail the job at the end. Never replay a prompt tap.
    results = {}
    @contextlib.contextmanager
    def phase(name):
        started = time.monotonic()
        entry = results[name] = dict(startEpoch=time.time(), status='running')
        save('phases.json', results)
        try:
            yield
            entry.update(status='completed')
        except Exception as exc:
            entry.update(status='failed', error=type(exc).__name__)
            print('Failed phase:', name, entry['error'])
            with contextlib.suppress(Exception):
                screenshot(name + '-failure')
        finally:
            entry.update(elapsedSeconds=time.monotonic() - started)
            save('phases.json', results)

    with phase('home'):
        screenshot('connected-home')
    with phase('new'):
        capture('new')
    invoked = False
    def send_once():
        nonlocal invoked
        require(not invoked, 'send already attempted')
        invoked = True
        flow('send', SEND)
    with phase('first-send'):
        capture('first-send', send_once)
    if not invoked:
        # Recording setup failed before the first UI action, never after it.
        with phase('send-without-recorder'):
            send_once()
    with phase('send-receipt'):
        check_send(origin)
    confirmed = results['send-receipt']['status'] == 'completed'
    with phase('active'):
        capture('active' if confirmed else 'post-send-unconfirmed')
    settings = 'com.apple.Preferences'
    with phase('lifecycle'), lifecycle():
        with phase('background'):
            sim('launch', settings)
            capture('background')
        with phase('resumed'):
            sim('launch', APP)
            capture('resumed')
    with phase('motion-settings'):
        sim('launch', settings)
        flow('accessibility', MOTION, settings)
        screenshot('motion-before')
        flow('reduce', '''- tapOn: "Reduce Motion(,.*)?"
- waitForAnimationToEnd:
    timeout: 3000
- assertVisible: "Reduce Motion(,.*)?"
''', settings)
        screenshot('motion-settings')
    with phase('reduced'):
        sim('launch', APP)
        capture('reduced' if results['motion-settings']['status'] == 'completed' else 'motion-unconfirmed')
    with phase('final-receipt'):
        check_send(origin)
    failed = [name for name, entry in results.items() if entry['status'] != 'completed']
    require(not failed, 'Incomplete iOS phases: ' + ', '.join(failed))


def walk():
    global process
    with group('node', 'tools/qa-motion-ios.ts', stdin=sp.PIPE, stdout=sp.PIPE) as relay:
        password = secrets.token_hex(24)
        print('::add-mask::' + password)
        relay.stdin.write(password + '\n')
        relay.stdin.flush()
        probe = json.loads(relay.stdout.readline())
        origin = probe.pop('origin')
        save('relay.json', probe)
        with transport_monitor():
            connect(origin, password)
        process = pid()
        check_send(origin, sent=False)
        try:
            exercise(origin)
        finally:
            admission(origin, 'full-run')
            relay.stdin.close()
            require(relay.wait(timeout=180) == 0, 'relay teardown failed')


@contextlib.contextmanager
def lifecycle():
    # Use the live stream (debug messages need not persist). Never export
    # raw logs. Idle CPU or a request to suspend is not an OS suspension.
    predicate = f'process == "runningboardd" AND eventMessage CONTAINS "{APP}"'
    log = work / 'runningboard.log'
    with log.open('w') as stream, group('xcrun', 'simctl', 'spawn', udid, 'log', 'stream',
            '--style', 'compact', '--level', 'debug', '--predicate', predicate, stdout=stream) as monitor:
        yield
        running = monitor.poll() is None
    events = []
    for line in log.read_text(errors='replace').splitlines():
        if re.search(re.escape(APP) + r'(?![.\w])', line):
            states = re.findall(r'\b(?:running-[a-z-]+|suspended|resumed)\b', line, re.I)
            if states:
                pid_match = bool(re.search(r'\b' + process + r'\b', line))
                events.append(dict(timestamp=line.split(' ', 2)[:2], states=states, pidMatch=pid_match))
    save('runningboard.json', dict(pid=process, monitorAlive=running, events=events))
    print('RunningBoard state rows for bundle:', len(events))


def main():
    global udid
    archive = root / 'motion-ios.zip'
    facts = json.loads(run('python3', 'scripts/ci/account-routing-artifact.py', 'extract', archive, work / 'extract'))
    reference = identity(Path(facts.pop('app')))
    require(reference['jsSha256'] == JS and reference['executableSha256'] ==
            'ebd3d160f8618a34d613b97b15cbcd9ca3220252e50e98a68768335e637fb9c1' and
            reference['dylibs'].get('LocalOperator.debug.dylib') ==
            '34bc352bca5c20c6cc426d3c9ea2d2c92cff7a1c22c87e21414e25e76545377e', 'wrong reference build')
    app = root / 'DerivedData/Build/Products/Release-iphonesimulator/LocalOperator.app'
    rebuilt = identity(app)
    keys = sorted(plistlib.loads((root / 'qa-linked.plist').read_bytes().rstrip(b'\0')))
    require('application-identifier' in keys or 'keychain-access-groups' in keys, 'missing simulator entitlement')
    matches = {key: rebuilt[key] == reference[key] for key in reference}
    print('Rebuilt vs reference identity matches:', matches)
    save('build-comparison.json', dict(reference=reference, rebuilt=rebuilt, matches=matches, linkedKeys=keys))
    selected = run('node', 'scripts/ci/ios-simulator.ts', '--prefer', 'iPhone 17', timeout=600)
    chosen = re.search(r'^udid=(.+)$', selected, re.M)[1]
    devices = json.loads(run('xcrun', 'simctl', 'list', 'devices', 'available', '--json'))['devices']
    runtime, device = next((key, d) for key, rows in devices.items() for d in rows if d['udid'] == chosen)
    udid = run('xcrun', 'simctl', 'create', 'Motion-' + secrets.token_hex(6), device['deviceTypeIdentifier'], runtime)
    require(re.fullmatch('[0-9A-Fa-f-]{36}', udid), 'unexpected created device id')
    try:
        run('defaults', 'write', 'com.apple.iphonesimulator', 'DevicePreferences', '-dict-add', udid,
            '<dict><key>ConnectHardwareKeyboard</key><false/></dict>')
        sim('boot')
        sim('bootstatus', '-b', timeout=600)
        sim('install', app)
        installed = identity(Path(sim('get_app_container', APP, 'app')))
        require(installed == rebuilt, 'installed simulator payload differs from verified Xcode output')
        save('identity.json', dict(run=53212896058, artifact=18430678574, source='72451d487eb4419544fa460ece8846f950e2ee94',
                                   archiveSha256=hashlib.sha256(archive.read_bytes()).hexdigest(),
                                   harness=os.environ['GITHUB_SHA'], runtime=runtime, device=device['name'],
                                   classification='Xcode ad hoc Release simulator rebuild, Hermes -O0; not original binary or signed IPA',
                                   originalArtifact=facts, installed=installed, referenceMatches=matches, linkedKeys=keys))
        walk()
    finally:
        try:
            sim('shutdown')
        finally:
            sim('delete')


if __name__ == '__main__':
    require(os.getenv('GITHUB_ACTIONS') == 'true' and os.getenv('RUNNER_OS') == 'macOS' and
            os.getenv('RUNNER_ENVIRONMENT') == 'github-hosted' and
            os.getenv('GITHUB_REF') == 'refs/heads/qa/chat-motion-2644', 'hosted QA branch only')
    os.umask(0o077)
    root = Path(os.environ['RUNNER_TEMP'])
    out, work = root / 'motion-ios-evidence', root / 'motion-ios-private'
    out.mkdir()
    work.mkdir()
    (work / 'tmp').mkdir()
    env = {key: os.environ[key] for key in ('PATH', 'JAVA_HOME', 'DEVELOPER_DIR') if key in os.environ}
    env.update(HOME=str(work), TMPDIR=str(work / 'tmp'), LANG='en_US.UTF-8', NODE_ENV='production')
    def stop(signum, _frame):
        raise SystemExit(128 + signum)
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGALRM, stop)
    signal.alarm(45 * 60)  # inherited proof budget, not per-command retries
    try:
        main()
    finally:
        signal.alarm(0)
        shutil.rmtree(work)
