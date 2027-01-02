"""Radio Folly: rack player and touchscreen controls."""

import audioop
import json
import os
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.request
import wave
from contextlib import closing
from http.client import HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import content
from meter import Meter, display
from programming import CUES, Rotation, alert_level, cue_for

HOST = 'radiopi0.lolwtf.ca'
KIOSK = 'homepi4-wifi.lolwtf.ca'
PORT = 8077
AUTHORITY = '{}:{}'.format(HOST, PORT)
ORIGIN = 'http://' + AUTHORITY
MEDIA = Path('air')
STATIONS = ('Kettle & Keys', 'Porch Lights', 'Sleepy Circuits')
ALERTS = 'https://am.lolwtf.ca/api/v2/alerts'
CHUNK = 4410 * 2


def observation(snapshot, now, last_total):
    obs = next(s['observation'] for s in snapshot['stations'] if s['name'] == 'Folly Mountain')
    if not 0 <= now - obs['timestamp'] <= 600:
        return ('', ''), None
    temp = obs['temperature']
    tag = '{:.1f}°C · {:.0f}% RH'.format(temp, obs['humidity'])
    total = obs.get('rainTotal')
    if last_total is not None and total is not None and total > last_total:
        return (tag, 'rain'), total
    if temp <= 0:
        return (tag, 'cold'), total
    if obs['windSpeed'] >= 6:
        return (tag, 'wind'), total
    return (tag, ''), total


def weather(player):
    last_total = None
    while True:
        try:
            with urllib.request.urlopen('https://hub.lolwtf.ca/api/weather', timeout=5) as r:
                reading, last_total = observation(json.load(r), time.time(), last_total)
        except (OSError, HTTPException, ValueError, KeyError, TypeError, StopIteration):
            reading, last_total = ('', ''), None
        with player.lock:
            player.reading = reading
        time.sleep(60)


def alerts(player):
    while True:
        try:
            with urllib.request.urlopen(ALERTS, timeout=5) as r:
                level = alert_level(json.loads(r.read(1024 * 1024)))
            player.observe_alerts(level)
        except (OSError, HTTPException, ValueError, KeyError, TypeError, AttributeError):
            player.alerts_unavailable()
        time.sleep(30)


class CatalogueUnavailable(OSError):
    pass


def rack_state(state):
    program = content.active()
    if not program:
        return dict(state, catalogue=0, volumes=[], songs=0)
    return dict(state, catalogue=2, volumes=[v['id'] for v in program['volumes']],
                songs=sum(a['kind'] == 'music' for a in program['assets']))


class Player:
    def __init__(self):
        self.lock = threading.RLock()
        self.station = 0
        self.album = ''
        self.selection = 0
        self.playing = False
        self.volume = 30
        self.voice = self.previous = self.error = ''
        self.reading = ('', '')
        self.alert_level = None
        self.alert_feed = False
        self.pending_cue = ''
        self.on_air = ''
        self.rotation = None
        self.level = 0
        self.meter = None
        self.hour = time.localtime().tm_hour

    def observe_alerts(self, level):
        with self.lock:
            cue = cue_for(self.alert_level, level)
            self.alert_level = level
            self.alert_feed = True
            if self.playing and not self.album and self.volume and cue:
                self.pending_cue = cue

    def alerts_unavailable(self):
        with self.lock:
            self.alert_feed = False
            self.pending_cue = ''

    def take_cue(self):
        with self.lock:
            cue, self.pending_cue = self.pending_cue, ''
            return CUES.get(cue, b'') if self.playing and self.volume else b''

    def pick(self):
        if self.reading[1]:
            return self.reading[1]
        if 6 <= self.hour < 12:
            return 'morning'
        if 12 <= self.hour < 18:
            return 'afternoon'
        return 'evening'

    def refresh(self):
        program = content.active()
        if not program or program['version'] != 2:
            raise CatalogueUnavailable('no complete household catalogue')
        if self.rotation is not None and self.rotation.program == program:
            return False
        self.rotation = Rotation(program)
        return True

    def state(self):
        with self.lock:
            asset = self.rotation and self.rotation.assets.get(self.on_air)
            return dict(station=self.station, album=self.album, selection=self.selection, playing=self.playing, volume=self.volume,
                        voice=self.voice, level=self.level, weather=self.reading[0],
                        pick=self.pick(), error=self.error, on_air=self.on_air,
                        now_playing=asset['title'] if asset else '',
                        alert=('clear', 'warning', 'critical')[self.alert_level]
                        if self.alert_feed else 'unavailable')

    def command(self, action):
        with self.lock:
            if action in ('prev', 'next', 'stop', 'station/0', 'station/1', 'station/2'):
                self.album = ''
            if action in ('album/mack', 'album/vol2'):
                album = action.split('/')[1]
                if self.voice or not any(v['id'] == album for v in (content.active() or {}).get('volumes', [])):
                    raise ValueError('volume unavailable')
                self.pending_cue = ''
                self.album = album
                self.selection += 1
                self.playing = True
            elif action == 'play':
                self.playing = not self.playing
                self.album = ''
            elif action == 'start':
                self.playing = True
            elif action in ('prev', 'next'):
                self.station = (self.station + (1 if action == 'next' else -1)) % len(STATIONS)
            elif action.startswith('station/') and action[8:] in map(str, range(len(STATIONS))):
                self.station = int(action[8:])
            elif action == 'talk':
                if self.album:
                    raise ValueError('volume in progress')
                if self.voice:
                    self.voice = ''
                else:
                    pick = self.pick()
                    self.voice = self.previous = 'pip' if pick == self.previous else pick
            elif action in ('up', 'down'):
                self.volume = max(0, min(100, self.volume + (5 if action == 'up' else -5)))
            elif action.startswith('vol/') and action[4:] in map(str, range(101)):
                self.volume = int(action[4:])
            elif action == 'stop':
                self.playing = False
                self.voice = ''
            else:
                raise ValueError('unknown control')
            if not self.playing or not self.volume:
                self.pending_cue = ''
            self.error = ''
            return self.state()

    def schedule(self, hour):
        with self.lock:
            changed = self.hour != hour
            self.hour = hour
            if changed and not self.album and self.playing and not self.voice and 8 <= hour < 21:
                self.voice = self.previous = self.pick()


def close(proc):
    if proc:
        if proc.stdout:
            proc.stdout.close()
        proc.terminate()
        try:
            proc.wait(timeout=1)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
        if proc.stdin:
            proc.stdin.close()


def decoder(name, rotation=None):
    args = ['mpg123', '-q', '-s', '-m', '-r', '44100']
    asset = rotation and rotation.assets.get(name)
    if asset:
        return subprocess.Popen(content.decoder(content.location(content.ROOT, asset), asset), stdout=subprocess.PIPE)
    if rotation is not None or name not in ('pip', 'morning', 'afternoon', 'evening', 'wind', 'rain', 'cold'):
        raise CatalogueUnavailable('missing catalogue cut')
    path = MEDIA / (name + '.mp3')
    return subprocess.Popen(args + [str(path)], stdout=subprocess.PIPE)


def track_pcm(name, rotation):
    asset = rotation.assets.get(name)
    if asset and asset['format'] == 'wav':
        try:
            yield from content.wav_pcm(content.location(content.ROOT, asset), CHUNK)
        except (ValueError, EOFError, wave.Error) as exc:
            raise OSError('invalid catalogue WAV') from exc
        return
    source = decoder(name, rotation)
    try:
        played = False
        for block in iter(lambda: source.stdout.read(CHUNK), b''):
            if len(block) % 2:
                raise OSError('incomplete PCM sample')
            played = True
            yield block
        if source.wait() != 0 or not played:
            raise OSError('catalogue decoder failed')
    finally:
        close(source)


def volume_pcm(rotation, volume_id):
    volume = rotation.volumes.get(volume_id)
    if not volume:
        raise CatalogueUnavailable('missing volume')
    for key in volume['order']:
        name = 'studio-' + key
        with closing(track_pcm(name, rotation)) as blocks:
            for block in blocks:
                yield name, block
        remaining = 88200 * volume['pauseAfter'].get(key, 0)
        while remaining:
            size = min(remaining, CHUNK)
            yield '', bytes(size)
            remaining -= size


def drain(sink):
    sink.stdin.close()
    try:
        result = sink.wait(timeout=10)
    except subprocess.TimeoutExpired as exc:
        raise OSError('speaker drain timed out') from exc
    if result != 0:
        raise OSError('speaker drain failed')


def stream(player, device):
    bed = speech = sink = album = None
    track = clip = selection = None
    in_break = False
    cue = b''
    try:
        while True:
            hour = time.localtime().tm_hour
            if not in_break:
                player.schedule(hour)
            state = player.state()
            if not (state['playing'] or state['voice']):
                return
            if not sink:
                sink = subprocess.Popen(['aplay', '-q', '-D', device, '-t', 'raw', '-f', 'S16_LE',
                                         '-c', '2', '-r', '44100', '--buffer-time=150000'],
                                        stdin=subprocess.PIPE)
                player.meter = Meter(sink.pid)
            if state['voice'] != clip:
                close(speech)
                clip = state['voice']
                speech = decoder(clip) if clip else None
            requested = state['album'], state['selection']
            if selection != requested:
                if album:
                    album.close()
                    album = None
                if bed:
                    bed.close()
                    bed = None
                in_break = False
                cue = b''
                selection = requested
                if state['album']:
                    player.refresh()
                    album = volume_pcm(player.rotation, state['album'])
            data = bytes(CHUNK)
            if album:
                try:
                    player.on_air, data = next(album)
                except StopIteration:
                    drain(sink)
                    sink = None
                    with player.lock:
                        if (player.album, player.selection) == selection:
                            player.command('stop')
                    return
            elif state['playing']:
                defer = bool(speech or cue or player.pending_cue or not state['volume'])
                if track != state['station'] or bed is None or (speech and in_break):
                    if bed:
                        bed.close()
                    track = state['station']
                    player.refresh()
                    player.on_air, in_break = player.rotation.tune(track, hour, defer)
                    bed = track_pcm(player.on_air, player.rotation)
                data = next(bed, None)
                if data is None:
                    if not in_break and player.refresh():
                        player.on_air, in_break = player.rotation.tune(track, hour, defer)
                    else:
                        player.on_air, in_break = player.rotation.advance(track, in_break, defer, hour)
                    bed = track_pcm(player.on_air, player.rotation)
                    continue
                if not in_break and not speech and state['volume'] and not cue:
                    cue = player.take_cue()
                if speech or cue:
                    data = audioop.mul(data, 2, .16 if speech else .32)
                if cue and not speech and not in_break and state['volume']:
                    size = len(data)
                    data = audioop.add(data, cue[:size].ljust(size, b'\0'), 2)
                    cue = cue[size:]
            else:
                if bed:
                    bed.close()
                    bed = None
                in_break = False
                cue = b''
                player.on_air = ''
            if speech:
                voice = speech.stdout.read(len(data))
                if not voice:
                    if speech.wait() != 0:
                        raise OSError('voice failed')
                    with player.lock:
                        if player.voice == clip:
                            player.voice = ''
                    if not state['playing']:
                        drain(sink)
                        sink = None
                        return
                data = audioop.add(data, voice.ljust(len(data), b'\0'), 2)
            gain = .18 * state['volume'] / 100
            player.level = min(1, audioop.rms(data, 2) / 4400) if gain else 0
            player.meter.record(data, muted=not gain)
            sink.stdin.write(audioop.tostereo(data, 2, gain, gain))
    finally:
        player.on_air = ''
        player.meter = None
        player.level = 0
        if album:
            album.close()
        if bed:
            bed.close()
        close(speech)
        close(sink)


def audio(player, device):
    while True:
        try:
            stream(player, device)
        except (OSError, audioop.error) as exc:
            print('audio:', exc, flush=True)
            with player.lock:
                player.command('stop')
                player.error = ('Check catalogue' if isinstance(exc, CatalogueUnavailable)
                                else 'Check speaker · tap to retry')
        time.sleep(.15)


def buttons(player):
    import phatbeat as hat
    import RPi.GPIO as gpio
    keys = {hat.BTN_PLAYPAUSE: 'play', hat.BTN_FASTFWD: 'next', hat.BTN_REWIND: 'prev',
            hat.BTN_VOLUP: 'up', hat.BTN_VOLDN: 'down', hat.BTN_ONOFF: 'talk'}
    gpio.setmode(gpio.BCM)
    gpio.setup(list(keys), gpio.IN, pull_up_down=gpio.PUD_UP)
    held = set(keys)
    while True:
        down = {pin for pin in keys if not gpio.input(pin)}
        for pin in down - held:
            try:
                player.command(keys[pin])
            except ValueError:
                continue
        held = down
        time.sleep(.075)


class Kiosk(ThreadingHTTPServer):
    def verify_request(self, request, client_address):
        request.settimeout(3)
        return client_address[0] == self.kiosk


class Request(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def headers_for(self, mime):
        self.send_response(200)
        self.send_header('Content-Type', mime)
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Frame-Options', 'DENY')
        self.send_header("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; "
                         "style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'")

    def reply(self, content, mime='application/json'):
        self.headers_for(mime)
        self.send_header('Content-Length', str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    def levels(self):
        if self.headers.get('Origin', ORIGIN) != ORIGIN:
            return self.send_error(403)
        self.headers_for('text/event-stream')
        self.end_headers()
        player = self.server.player
        try:
            while True:
                meter = player.meter
                level = meter.level() if meter else 0
                self.wfile.write('data: {:.4f}\n\n'.format(level).encode())
                time.sleep(.05 if meter else .25)
        except OSError:
            return

    def do_GET(self):
        if self.headers.get('Host') != AUTHORITY:
            return self.send_error(403)
        if self.path == '/studio':
            return self.reply(self.server.page, 'text/html; charset=utf-8')
        if self.path == '/levels':
            return self.levels()
        if self.path == '/stations':
            stations = [dict(id=i, name=name) for i, name in enumerate(STATIONS)]
            return self.reply(json.dumps(stations).encode())
        if self.path == '/state':
            return self.reply(json.dumps(rack_state(self.server.player.state())).encode())
        self.send_error(404)

    def do_POST(self):
        if self.headers.get('Host') != AUTHORITY or self.headers.get('Origin') != ORIGIN:
            return self.send_error(403)
        if not self.path.startswith('/cmd/'):
            return self.send_error(404)
        try:
            state = self.server.player.command(self.path[5:])
        except ValueError:
            return self.send_error(400)
        self.reply(json.dumps(rack_state(state)).encode())


if __name__ == '__main__':
    os.environ['TZ'] = 'America/Halifax'
    time.tzset()
    server = Kiosk((socket.gethostbyname(HOST), PORT), Request)
    server.kiosk = socket.gethostbyname(KIOSK)
    server.page = (MEDIA / 'index.html').read_bytes()
    server.player = Player()
    if content.active() and not Path('/run/radio-folly-standby').exists():
        server.player.command('start')
    for target in (weather, alerts, buttons):
        threading.Thread(target=target, args=(server.player,), daemon=True).start()
    threading.Thread(target=audio, args=(server.player, 'hw:0,0'), daemon=True).start()
    done = threading.Event()
    leds = threading.Thread(target=display, args=(server.player, done), daemon=True)
    leds.start()
    signal.signal(signal.SIGTERM, lambda *_: sys.exit())
    try:
        server.serve_forever()
    finally:
        done.set()
        leds.join(timeout=1)
