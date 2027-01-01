"""Branch-only proof. Only the disposable AVD is touched; no app instrumentation."""

import json
import os
import re
import secrets
import signal
import statistics
import subprocess as sp
import time
from contextlib import contextmanager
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


def maestro(name, steps, *env):
    # Both flows and private Maestro diagnostics live outside the artifact.
    # Do not echo argv even on failure.
    flow = TEMP / f'{name}.yaml'
    flow.write_text('appId: ${APP_ID}\n---\n' + steps)
    argv = ['maestro', 'test', '--test-output-dir', str(TEMP / 'driver'),
            '-e', f'APP_ID={APP}', *env, str(flow)]
    result = sp.run(argv, stdout=sp.PIPE, stderr=sp.STDOUT, text=True, start_new_session=True)
    # Only expose control names reached, never the command's text or values.
    ids = re.findall(r'(?:id|text): "?([A-Za-z-]+)', steps + (TEMP / 'connect-relay.yaml').read_text())
    controls = sorted({key for key in ids if key in result.stdout}, key=result.stdout.find)
    event(name, driver_exit=result.returncode, controls=controls)
    check(result.returncode == 0, f'Maestro {name} failed')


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
    event('lifecycle', foreground=expected, pid=pid)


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
            check(recorder.poll() is None, 'screenrecord stopped before end of clip')
            shell('kill', '-INT', pid)
            check(recorder.wait() == 0, 'screenrecord failed')
            clip = OUT / f'{name}.mp4'
            sp.run(['adb', 'pull', path, str(clip)], check=True)
            video = clip.read_bytes()
            check(video[4:8] == b'ftyp' and b'mdat' in video and b'moov' in video,
                  'Native recording incomplete')
            event(name + '-saved', bytes=len(video))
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


def sample(name, pid, enabled=True, visible=True):
    # No encoder or input driver running in these comparable windows. The
    # PNG pair brackets top; the last four 1 s deltas exclude its first read.
    foreground(pid, visible)
    check(float(shell('settings', 'get', 'global', SCALE)) == int(enabled), 'Motion changed')
    def shot(suffix):
        png = sp.check_output(['adb', 'exec-out', 'screencap', '-p'])
        check(png.startswith(b'\x89PNG') and b'IEND' in png, 'Incomplete screenshot')
        (OUT / f'{name}-{suffix}.png').write_bytes(png)
    shot('before')
    shell('dumpsys', 'gfxinfo', APP, 'reset')
    start = time.monotonic()
    top = shell('top', '-b', '-n', 5, '-d', 1, '-p', pid)
    elapsed = time.monotonic() - start
    gfx = shell('dumpsys', 'gfxinfo', APP, 'framestats')
    shot('after')
    mem = shell('dumpsys', 'meminfo', pid)
    for key, text in [('top', top), ('meminfo', mem), ('gfxinfo', gfx)]:
        (OUT / f'{name}-{key}.txt').write_text(text + '\n')
    check(re.search(rf'\b{pid}\b', top) and 'TOTAL' in mem, 'No process metrics')
    foreground(pid, visible)
    metrics = cadence(gfx)
    if metrics['rendered'] is not None:
        metrics['rendered_per_second_approx'] = metrics['rendered'] / elapsed
    pss = re.search(r'TOTAL PSS:\s*(\d+)', mem)
    event(name, sample_seconds=elapsed, pss_kb=int(pss[1]) if pss else None, **metrics)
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
''', '-e', f'RELAY_URL=http://10.0.2.2:{port}', '-e', f'RELAY_PASSWORD={password}')
    ledger(port, False)
    pid = shell('pidof', '-s', APP)
    motion(True)
    new = sample('new', pid)
    with recording('first-send'):
        # Six seconds is a quarter of the default Contours animation cycle.
        time.sleep(6)
        shell('dumpsys', 'gfxinfo', APP, 'reset')
        event('first-send-start')
        maestro('send', f'''- tapOn:
    id: composer-input
- inputText: {MESSAGE}
- hideKeyboard
- tapOn:
    id: composer-send
    enabled: true
- extendedWaitUntil:
    visible:
      id: startup-transcript
    timeout: 15000
- assertVisible: ".*{MESSAGE}.*"
''')
        ledger(port, True)
        # Keep driver + recording overhead distinct from the idle measurements.
        gfx = shell('dumpsys', 'gfxinfo', APP, 'framestats')
        (OUT / 'send-recorded-gfxinfo.txt').write_text(gfx + '\n')
        event('send-recorded', **cadence(gfx))
        time.sleep(6)
    active = sample('active', pid)
    with recording('reduce-motion'):
        time.sleep(3)
        motion(False)
        time.sleep(6)
    reduced = sample('reduced', pid, enabled=False)
    with recording('suspend'):
        motion(True)
        time.sleep(6)
        shell('input', 'keyevent', 'KEYCODE_HOME')
        time.sleep(3)
    sample('suspended', pid, visible=False)
    with recording('resume'):
        component = shell('cmd', 'package', 'resolve-activity', '--brief', APP).splitlines()[-1]
        check(component.startswith(APP + '/'), 'Missing launcher activity')
        shell('am', 'start', '-W', '-a', 'android.intent.action.MAIN', '-c',
              'android.intent.category.LAUNCHER', '-f', '0x10200000', '-n', component)
        time.sleep(6)
    resumed = sample('resumed', pid)
    maestro('verify-return', f'''- assertVisible:
    id: startup-transcript
- assertVisible: ".*{MESSAGE}.*"
''')
    ledger(port, True)
    for window in [new, active, resumed]:
        check(window['rendered'] and window['median_interval_ms'] is not None,
              'No measurable foreground cadence')
    check(reduced['rendered'] is not None, 'Missing negative control frame count')
    check(reduced['rendered_per_second_approx'] < active['rendered_per_second_approx'],
          'Reduced motion did not lower the active chat render rate')


if __name__ == '__main__':
    check(os.getenv('GITHUB_ACTIONS') == 'true' and os.getenv('RUNNER_OS') == 'Linux' and
          os.getenv('RUNNER_ENVIRONMENT') == 'github-hosted' and
          os.getenv('GITHUB_REF') == 'refs/heads/qa/chat-motion-2644', 'Hosted QA branch only')
    os.umask(0o077)
    with fixture() as relay:
        run(*relay)
