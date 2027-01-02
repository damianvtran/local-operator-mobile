"""Branch-only proof. Only the disposable AVD is touched; no app instrumentation."""

import json
import os
import re
import secrets
import signal
import statistics
import subprocess as sp
import time
from contextlib import ExitStack, contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.request import urlopen

APP = 'com.localoperator.mobile'
MESSAGE = 'Orbit'
TEMP = Path(os.environ['RUNNER_TEMP'])
OUT = TEMP / 'motion-android'
SCALE = 'transition_animation_scale'  # AccessibilityInfoModule's Android source.


def check(ok, message):
    if not ok:
        raise RuntimeError(message)


def shell(*args):
    return sp.check_output(['adb', 'shell', *map(str, args)], text=True).strip()


def event(label, **data):
    row = json.dumps(dict(event=label, monotonic=time.monotonic(), **data))
    print(row)
    with (OUT / 'events.jsonl').open('a') as log:
        print(row, file=log)


def connection_receipt(port):
    # Never publish raw routes, query strings, headers, auth material or logs.
    # Empty lists distinguish a local UI/network failure from a relay refusal.
    with urlopen(f'http://127.0.0.1:{port}/__mock/record', timeout=5) as response:
        requests = json.load(response)['requests']
    def statuses(method, path):
        return [int(req['status']) for req in requests if req.get('method') == method
                and req.get('path', '').partition('?')[0] == path]
    event('connection', login=statuses('POST', '/login'), sessions=statuses('GET', '/api/sessions'))
    return len(requests)


@contextmanager
def fixture():
    password = secrets.token_hex(16)
    # As in e2e.yml, the relay binds loopback and only admits the emulator's
    # alias with the actual ephemeral port. Never archive login or driver logs.
    with TemporaryDirectory(dir=TEMP) as private:
        relay = sp.Popen(['node', 'tools/mock-relay/relay.ts', '--scenario', 'idle',
                          '--password', password, '--allow-android-emulator-origin',
                          '--record', private, '--print-port', '--quiet'], start_new_session=True,
                         stdout=sp.PIPE, stderr=sp.DEVNULL, text=True)
        try:
            port = int(relay.stdout.readline())
            try:
                yield port, password
            finally:
                try:
                    connection_receipt(port)
                except (OSError, ValueError, KeyError) as exc:
                    event('connection-unavailable', error=type(exc).__name__)
        finally:
            if relay.poll() is None:
                os.killpg(relay.pid, signal.SIGTERM)
            relay.wait()


def ledger(port, submitted):
    with urlopen(f'http://127.0.0.1:{port}/__mock/startup') as response:
        snapshot = json.load(response)
    starts, commands = snapshot['createdSessions'], snapshot['admissions']
    event('relay', starts=len(starts), admissions=len(commands))
    check(len(starts) == len(commands) == int(submitted), 'Unexpected start/admission count')
    if submitted:
        cmd = commands[0]
        check(cmd['sessionId'] == starts[0]['sessionId'] and cmd['op'] == 'prompt'
              and cmd['body']['text'] == MESSAGE, 'Wrong first send')


# ADR 0003 permits one reported re-run. Spend it only on driver startup,
# never on a failed assertion, interaction, or an already admitted login.
recovery_used = False


def maestro(name, steps, *env, signin_port=None):
    global recovery_used
    # Both flows and private Maestro diagnostics live outside the artifact.
    # Do not echo argv even on failure.
    flow = TEMP / f'{name}.yaml'
    flow.write_text('appId: ${APP_ID}\n---\n' + steps)
    # 2.11.0 AndroidDriver.kt defaults to 15 s for instrumentation and
    # reachability. Runs 53219964765 / 53221999972: whole sign-in invocation
    # (upper bound on startup), n=2, median 61.76 s, max 98.25 s; inherit
    # await-emulator-ready.sh's 180 s budget. No UI wait is extended.
    driver_env = dict(os.environ, MAESTRO_DRIVER_STARTUP_TIMEOUT='180000')
    ids = re.findall(r'(?:id|text): "?([A-Za-z-]+)', steps + (TEMP / 'connect-relay.yaml').read_text())
    startup = ('AndroidDriverTimeoutException', 'AndroidInstrumentationSetupFailure',
               'driver did not start up in time', 'instrumentation could not be initialized',
               'DeviceServerDiedException', 'device offline', 'DeviceUnreachableException')
    assertions = ('Assertion is false', 'Element not found', 'AssertionError', 'AssertionFailed')
    markers = startup + assertions + ('StatusRuntimeException', 'INSTALL_FAILED', 'not installed',
                                     'No devices', 'Timed out', 'Flow failed', 'YAML', 'Invalid flow')
    for attempt in (1, 2):
        start = time.monotonic()
        event('driver-start', flow=name, attempt=attempt)
        argv = ['maestro', '--device', os.environ['ANDROID_SERIAL'], 'test',
                '--test-output-dir', str(TEMP / f'driver-{name}-{attempt}'),
                '-e', f'APP_ID={APP}', *env, str(flow)]
        result = sp.run(argv, stdout=sp.PIPE, stderr=sp.STDOUT, text=True, errors='replace',
                        start_new_session=True, env=driver_env)
        # Only publish fixed diagnostics. Raw output, screenshots and hierarchy
        # can contain a typed password, even if the client never reached login.
        controls = sorted({key for key in ids if key in result.stdout}, key=result.stdout.find)
        flags = [m for m in markers if m.lower() in result.stdout.lower()]
        event(name, driver_exit=result.returncode, attempt=attempt, seconds=time.monotonic() - start,
              controls=controls, signals=flags, output_lines=len(result.stdout.splitlines()))
        if result.returncode == 0:
            return
        # No raw device output in the receipt, including on a failed login.
        state = sp.run(['adb', 'get-state'], capture_output=True)
        online = state.returncode == 0 and state.stdout.strip() == b'device'
        running = online and sp.run(['adb', 'shell', 'pidof', APP], capture_output=True).returncode == 0
        event('driver-failure', flow=name, online=online, app_running=running)
        # R3 emitted no control, no relay traffic, and failed 25 s after
        # warm-up. Even if Maestro omits the exception, the clear-state
        # sign-in may restart only if the fixture saw zero requests.
        if recovery_used or controls or set(flags).intersection(assertions):
            break
        if signin_port is not None:
            if connection_receipt(signin_port):
                break
        elif not set(flags).intersection(startup):
            break
        recovery_used = True
        print('::warning::Maestro failed before any control; rechecking ADB before one driver restart')
        sp.run(['sh', 'scripts/ci/await-emulator-ready.sh'], check=True)
    raise RuntimeError(f'Maestro {name} failed')


def motion(enabled):
    shell('settings', 'put', 'global', SCALE, '1.0' if enabled else '0.0')
    actual = float(shell('settings', 'get', 'global', SCALE))
    event('transition_animation_scale', value=actual)
    check(actual == int(enabled), 'OS motion setting not applied')


def foreground(pid, expected=True):
    check(shell('pidof', '-s', APP) == pid, 'App process changed')
    state = shell('dumpsys', 'activity', 'activities')
    resumed = [s for s in state.splitlines()
               if s.strip().startswith(('ResumedActivity:', 'topResumedActivity='))]
    check(resumed and any(APP + '/' in s for s in resumed) == expected,
          'Unexpected resumed activity')
    # Publish the OS-reported activity state, not the raw task/intent dump.
    # A stopped activity need not be a frozen process.
    states = [m[1] for entry in re.split(r'\* Hist #\d+:', state)[1:]
              if APP + '/' in entry.split('\n', 1)[0]
              and (m := re.search(r'\bstate=([A-Z_]+)\b', entry))]
    event('lifecycle', foreground=expected, pid=pid, activity_states=states)


@contextmanager
def recording(name):
    # The remote shell execs the recorder: its exact PID is the only SIGINT
    # target. Android flushes the MP4 on SIGINT. Retain even a failed send.
    path = f'/sdcard/{name}.mp4'
    recorder = sp.Popen(['adb', 'shell', f'echo $$; exec screenrecord --bit-rate 12000000 {path}'],
                        stdout=sp.PIPE, text=True, start_new_session=True)
    try:
        pid = int(recorder.stdout.readline())
        event(name + '-recording')
        try:
            yield
        finally:
            # Android finalizes at its time limit too. Pull BEFORE judging the
            # exit so a truncated interval remains available for diagnosis.
            early = recorder.poll() is not None
            stop = None if early else sp.run(['adb', 'shell', 'kill', '-INT', str(pid)]).returncode
            code = recorder.wait()
            clip = OUT / f'{name}.mp4'
            pull = sp.run(['adb', 'pull', path, str(clip)]).returncode
            event(name + '-recorder', early=early, stop=stop, exit=code, pull=pull)
            check(pull == 0, 'Recording pull failed')
            video = clip.read_bytes()
            check(video[4:8] == b'ftyp' and b'mdat' in video and b'moov' in video,
                  'Native recording incomplete')
            event(name + '-saved', bytes=len(video))
            check(not early and stop == 0 and code == 0, 'Recorder did not cover the full interval')
    finally:
        if recorder.poll() is None:
            os.killpg(recorder.pid, signal.SIGTERM)
        recorder.wait()


def cadence(report):
    # gfxinfo retains only a tail of individual frames. Keep lifetime totals
    # since reset separate; these are app HWUI timings, NOT MP4 frame counts.
    total = re.search(r'Total frames rendered:\s*(\d+)', report)
    times = set()
    for section in report.split('---PROFILEDATA---')[1::2]:
        rows = [row.strip() for row in section.strip().splitlines()]
        for line in rows[1:]:
            frame = dict(zip(rows[0].split(','), line.split(',')))
            # API 36 FrameInfo.h: RTAnimation (2) is valid motion, unlike
            # visibility changes, SurfaceCanvas draws and skipped frames.
            if frame.get('Flags') in ('0', '2'):
                start, end = int(frame['IntendedVsync']), int(frame['FrameCompleted'])
                if 0 < start <= end < 2**63 - 1:
                    times.add(start)
    seq = sorted(times)
    gaps = [(b - a) / 1e6 for a, b in zip(seq, seq[1:])]
    return dict(rendered=int(total[1]) if total else None, tail_frames=len(seq),
                median_interval_ms=statistics.median(gaps) if gaps else None,
                max_interval_ms=max(gaps, default=None))


def shot(name):
    png = sp.check_output(['adb', 'exec-out', 'screencap', '-p'])
    check(png.startswith(b'\x89PNG') and b'IEND' in png, 'Incomplete screenshot')
    (OUT / f'{name}.png').write_bytes(png)
    return tuple(int.from_bytes(png[i:i + 4], 'big') for i in (16, 20))


def sample(name, pid, enabled=True, visible=True):
    # No encoder or input driver running in these comparable windows. The
    # PNG pair brackets top; the last four 1 s deltas exclude its first read.
    foreground(pid, visible)
    check(float(shell('settings', 'get', 'global', SCALE)) == int(enabled), 'Motion changed')
    shot(name + '-before')
    shell('dumpsys', 'gfxinfo', APP, 'reset')
    start = time.monotonic()
    top = shell('top', '-b', '-n', 5, '-d', 1, '-p', pid)
    elapsed = time.monotonic() - start
    (OUT / f'{name}-top.txt').write_text(top + '\n')
    gfx = shell('dumpsys', 'gfxinfo', APP, 'framestats')
    (OUT / f'{name}-gfxinfo.txt').write_text(gfx + '\n')
    shot(name + '-after')
    mem = shell('dumpsys', 'meminfo', pid)
    (OUT / f'{name}-meminfo.txt').write_text(mem + '\n')
    check(re.search(rf'\b{pid}\b', top) and 'TOTAL' in mem, 'No process metrics')
    foreground(pid, visible)
    metrics = cadence(gfx)
    if metrics['rendered'] is not None:
        metrics['rendered_per_second_approx'] = metrics['rendered'] / elapsed
    pss = re.search(r'TOTAL PSS:\s*(\d+)', mem)
    # API 36 toybox top: PID USER PR NI VIRT RES SHR S[%CPU] %MEM TIME+ ARGS.
    cpu = [float(row[8]) for line in top.splitlines()
           if len(row := line.split()) > 8 and row[0] == pid][1:]
    event(name, sample_seconds=elapsed, pss_kb=int(pss[1]) if pss else None,
          mean_cpu_percent=statistics.mean(cpu) if cpu else None, **metrics)
    return metrics


def run(port, password):
    # The disposable AVD cold boots without prior preferences. Keep a phone
    # aspect ratio with a codec-friendly size.
    shell('wm', 'size', '720x1440')
    shell('wm', 'density', 320)
    motion(True)
    sp.run(['adb', 'install', str(TEMP / 'app.apk')], check=True)
    installed = shell('pm', 'path', APP).removeprefix('package:')
    check(shell('sha256sum', installed).split()[0] == json.loads((OUT / 'source.json').read_text())['apk'],
          'Installed APK differs from signed artifact')
    sp.run(['sh', 'scripts/ci/await-emulator-ready.sh', APP], check=True)
    # Before any credentials reach the app, witness a real native launch on
    # the serial the driver will use. Keep only this clean pre-login frame.
    serial = sp.check_output(['adb', 'get-serialno'], text=True).strip()
    check(serial == os.environ['ANDROID_SERIAL'] and serial.startswith('emulator-'), 'Unexpected AVD')
    component = shell('cmd', 'package', 'resolve-activity', '--brief', APP).splitlines()[-1]
    check(component.startswith(APP + '/'), 'Missing launcher activity')
    started = shell('am', 'start', '-W', '-n', component)
    check('Status: ok' in started, 'Launch failed before driver startup')
    foreground(shell('pidof', '-s', APP))
    event('preflight', geometry=shot('preflight-uncredentialed'))
    # First-arrival notification consent is a native Modal, which can hide
    # Home's root from Android accessibility. Handle it before the helper's
    # terminal Home check, not after a check that may never be satisfied.
    helper = Path('e2e/maestro/helpers/connect-relay.yaml').read_text()
    body, wait, home = helper.rpartition('- extendedWaitUntil:')
    check(wait and 'home-screen' in home, 'Unexpected helper ending')
    (TEMP / 'connect-relay.yaml').write_text(body + '''- extendedWaitUntil:
    visible:
      id: "(home-screen|notification-primer-not-now)"
    timeout: 15000
- runFlow:
    when:
      visible:
        id: notification-primer-not-now
    commands:
      - tapOn:
          id: notification-primer-not-now
''' + wait + home)
    maestro('signin', '''- launchApp:
    clearState: true
- runFlow: connect-relay.yaml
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
''', '-e', f'RELAY_URL=http://10.0.2.2:{port}', '-e', f'RELAY_PASSWORD={password}', signin_port=port)
    ledger(port, False)
    pid = shell('pidof', '-s', APP)
    motion(True)
    measure(port, pid)


def measure(port, pid):
    failures = []
    windows = {}

    @contextmanager
    def phase(label):
        # Continue collecting independent evidence, but never turn a missed
        # assertion or truncated recording into a passing run.
        try:
            yield
        except Exception as exc:
            event('failed', phase=label, error=type(exc).__name__)
            exc.add_note(label)
            failures.append(exc)

    @contextmanager
    def clip(name):
        with phase(name + '-save'), ExitStack() as stack:
            with phase(name + '-open'):
                stack.enter_context(recording(name))
            with phase(name + '-action'):
                yield

    def collect(name, **kwargs):
        with phase(name + '-sample'):
            windows[name] = sample(name, pid, **kwargs)

    # Run 53219964765: the successful Maestro send flow took 204.94 s,
    # exceeding screenrecord's 180 s limit. Keep ALL driver work outside
    # recordings. Six seconds samples one quarter of the Contours cycle.
    collect('new')
    with clip('new'):
        time.sleep(6)
    ready = False
    with phase('draft'):
        maestro('draft', f'''- tapOn:
    id: composer-input
- inputText: {MESSAGE}
- hideKeyboard
- assertVisible:
    id: composer-send
    enabled: true
''')
        ledger(port, False)
        foreground(pid)
        check(shot('draft') == (720, 1440), 'Unexpected tap geometry')
        ready = True
    with clip('first-send'):
        check(ready, 'Draft not ready for Send')
        time.sleep(3)
        shell('dumpsys', 'gfxinfo', APP, 'reset')
        event('first-send-start')
        # Observed 720x1440 handset at density 320: glyph x607–632, y1287–1312
        # in both new-chat PNGs of the same build. Tap once; never retry a write.
        shell('input', 'tap', 620, 1300)
        time.sleep(6)
        gfx = shell('dumpsys', 'gfxinfo', APP, 'framestats')
        (OUT / 'send-recorded-gfxinfo.txt').write_text(gfx + '\n')
        event('send-recorded', **cadence(gfx))
    collect('active')
    with phase('send'):
        maestro('send', f'''- extendedWaitUntil:
    visible:
      id: startup-transcript
    timeout: 15000
- assertVisible: ".*{MESSAGE}.*"
''')
    with phase('send-receipt'):
        ledger(port, True)
    with clip('reduce-motion'):
        time.sleep(3)
        motion(False)
        time.sleep(6)
    collect('reduced', enabled=False)
    with phase('restore-motion'):
        motion(True)
    with clip('suspend'):
        time.sleep(6)
        shell('input', 'keyevent', 'KEYCODE_HOME')
        time.sleep(3)
    collect('suspended', visible=False)
    with clip('resume'):
        time.sleep(3)
        component = shell('cmd', 'package', 'resolve-activity', '--brief', APP).splitlines()[-1]
        check(component.startswith(APP + '/'), 'Missing launcher activity')
        shell('am', 'start', '-W', '-a', 'android.intent.action.MAIN', '-c',
              'android.intent.category.LAUNCHER', '-f', '0x10200000', '-n', component)
        time.sleep(6)
    collect('resumed')
    with phase('verify-return'):
        maestro('verify-return', f'''- assertVisible:
    id: startup-transcript
- assertVisible: ".*{MESSAGE}.*"
''')
    with phase('return-receipt'):
        ledger(port, True)
    for name in ('new', 'active', 'resumed'):
        with phase(name + '-cadence'):
            check(windows[name]['rendered'] and windows[name]['median_interval_ms'] is not None,
                  'No measurable foreground cadence')
    with phase('negative-control'):
        check(windows['reduced']['rendered'] is not None, 'Missing negative control frame count')
        check(windows['reduced']['rendered_per_second_approx'] < windows['active']['rendered_per_second_approx'],
              'Reduced motion did not lower the active chat render rate')
    if failures:
        raise ExceptionGroup('Android motion proof incomplete', failures)


if __name__ == '__main__':
    check(os.getenv('GITHUB_ACTIONS') == 'true' and os.getenv('RUNNER_OS') == 'Linux' and
          os.getenv('RUNNER_ENVIRONMENT') == 'github-hosted' and
          os.getenv('GITHUB_REF') == 'refs/heads/qa/chat-motion-2644', 'Hosted QA branch only')
    os.umask(0o077)
    with fixture() as relay:
        run(*relay)
