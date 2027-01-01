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
    require(hashlib.sha256((app / 'main.jsbundle').read_bytes()).hexdigest() == JS, 'wrong embedded JS')
    require(hashlib.sha256((app / 'LocalOperator').read_bytes()).hexdigest() ==
            'ebd3d160f8618a34d613b97b15cbcd9ca3220252e50e98a68768335e637fb9c1', 'wrong executable')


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


def flow(label, steps, bundle=APP, variables=None):
    print('Driving', label)
    # All Maestro output (including failure images and typed inputs) stays private.
    path = work / (label + '.yaml')
    header = f'appId: {bundle}\n'
    if variables:
        header += 'env: ' + json.dumps(variables) + '\n'
    path.write_text(header + '---\n' + steps)
    config = work / 'config.yaml'
    config.write_text(f'flows: ["{path.name}"]\n')
    try:
        with group('maestro', '--device', udid, 'test', '--config', config,
                   '--test-output-dir', work / ('driver-' + label), path,
                   stdout=sp.PIPE, stderr=sp.STDOUT) as driver:
            log, _ = driver.communicate(timeout=2100)  # theme-ios-proof's walk
            if driver.returncode:
                # Use only known selectors for failure diagnostics, never raw logs.
                ids = re.findall(r'id: [\"]?([a-z][a-z-]+)', steps + (work / 'connect-relay-ios.yaml').read_text())
                print('Last known selector:', max(ids, key=log.rfind, default='unknown') if any(i in log for i in ids) else 'unknown')
                raise RuntimeError('Maestro failed: ' + label)
    finally:
        path.unlink()


CONNECT = '''- launchApp:
    clearState: true
- runFlow: connect-relay-ios.yaml
- extendedWaitUntil:
    visible:
      id: home-greeting
    timeout: 15000
- assertVisible:
    id: composer-input
- assertNotVisible:
    id: notification-primer
- assertNotVisible:
    id: startup-transcript
'''
PRIMER = '''- waitForAnimationToEnd:
    timeout: 3000
- runFlow:
    when:
      visible:
        id: notification-primer-not-now
    commands:
      - tapOn:
          id: notification-primer-not-now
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
    timeout: 30000
- assertVisible: ".*{PROMPT}.*"
- assertVisible:
    id: composer-input
'''
MOTION = '''- scrollUntilVisible:
    element:
      text: Accessibility
    direction: DOWN
    timeout: 30000
- tapOn: Accessibility
- scrollUntilVisible:
    element:
      text: Motion
    direction: DOWN
    timeout: 30000
- tapOn: Motion
- assertVisible: Reduce Motion
'''


def check_send(origin, *, sent=True):
    # No prompts, URLs, cookies, or raw request journal in the receipt.
    port = int(origin.rsplit(':', 1)[1])
    with urllib.request.urlopen(f'http://127.0.0.1:{port}/__mock/startup', timeout=5) as res:
        data = json.load(res)
    created, admitted = data['createdSessions'], data['admissions']
    if not sent:
        require(not created and not admitted, 'expected fresh chat before send')
        return
    match = len(created) == len(admitted) == 1 and created[0]['sessionId'] == admitted[0]['sessionId'] and (
        admitted[0]['op'] == 'prompt' and admitted[0]['body']['text'] == PROMPT)
    save('send.json', dict(created=len(created), admitted=len(admitted), sameSessionAndPrompt=match))
    require(match, 'first prompt not admitted exactly once to the new session')


def walk():
    global process
    # A first-arrival notification primer can cover Home. Dismiss it through
    # the real control before the helper's terminal assertion; keep all checks.
    helper = Path('e2e/maestro/theme-proof/connect-relay-ios.yaml')
    body, wait, home = helper.read_text().rpartition('- extendedWaitUntil:')
    require(wait and 'home-screen' in home, 'connection helper changed')
    (work / helper.name).write_text(body + PRIMER + wait + home)
    with group('node', 'tools/qa-motion-ios.ts', stdin=sp.PIPE, stdout=sp.PIPE) as relay:
        password = secrets.token_hex(24)
        print('::add-mask::' + password)
        relay.stdin.write(password + '\n')
        relay.stdin.flush()
        probe = json.loads(relay.stdout.readline())
        origin = probe.pop('origin')
        save('relay.json', probe)
        flow('connect', CONNECT, variables={'APP_ID': APP, 'RELAY_URL': origin, 'RELAY_PASSWORD': password})
        process = pid()
        check_send(origin, sent=False)
        capture('new')
        capture('first-send', lambda: flow('send', SEND))
        check_send(origin)
        capture('active')
        # Background the real process, never simulate suspension with SIGSTOP.
        settings = 'com.apple.Preferences'
        with lifecycle():
            sim('launch', settings)
            capture('background')
            sim('launch', APP)
            capture('resumed')
        sim('launch', settings)
        try:
            flow('accessibility', MOTION, settings)
            screenshot('motion-before')
            flow('reduce', '- tapOn: Reduce Motion\n- assertVisible: Reduce Motion\n', settings)
        finally:
            screenshot('motion-settings')
        sim('launch', APP)
        capture('reduced')
        check_send(origin)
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
    app = Path(facts.pop('app'))
    identity(app)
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
        identity(Path(sim('get_app_container', APP, 'app')))
        save('identity.json', dict(run=53212896058, artifact=18430678574, source='72451d487eb4419544fa460ece8846f950e2ee94',
                                   archiveSha256=hashlib.sha256(archive.read_bytes()).hexdigest(),
                                   harness=os.environ['GITHUB_SHA'], runtime=runtime, device=device['name'],
                                   classification='unmodified Release simulator, Hermes -O0; not signed IPA', installed=facts))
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
