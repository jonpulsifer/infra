"""Radio Folly: a local transport for the household station's /studio page."""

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
from http.client import HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from meter import Meter, display

HOST = 'radiopi0.lolwtf.ca'
KIOSK = 'homepi4-wifi.lolwtf.ca'
PORT = 8077
AUTHORITY = '{}:{}'.format(HOST, PORT)
ORIGIN = 'http://' + AUTHORITY
MEDIA = Path('air')
STATIONS = ('Kettle & Keys', 'Porch Lights', 'Sleepy Circuits')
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


class Player:
    def __init__(self):
        self.lock = threading.RLock()
        self.station = 0
        self.playing = False
        self.volume = 30
        self.voice = self.previous = self.error = ''
        self.reading = ('', '')
        self.level = 0
        self.meter = None
        self.hour = time.localtime().tm_hour

    def pick(self):
        if self.reading[1]:
            return self.reading[1]
        if 6 <= self.hour < 12:
            return 'morning'
        if 12 <= self.hour < 18:
            return 'afternoon'
        return 'evening'

    def state(self):
        with self.lock:
            return dict(station=self.station, playing=self.playing, volume=self.volume,
                        voice=self.voice, level=self.level, weather=self.reading[0],
                        pick=self.pick(), error=self.error)

    def command(self, action):
        with self.lock:
            if action == 'play':
                self.playing = not self.playing
            elif action == 'start':
                self.playing = True
            elif action in ('prev', 'next'):
                self.station = (self.station + (1 if action == 'next' else -1)) % len(STATIONS)
            elif action.startswith('station/') and action[8:] in map(str, range(len(STATIONS))):
                self.station = int(action[8:])
            elif action == 'talk':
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
            self.error = ''
            return self.state()

    def schedule(self, hour):
        with self.lock:
            changed = self.hour != hour
            self.hour = hour
            if changed and self.playing and not self.voice and 8 <= hour < 21:
                self.voice = self.previous = self.pick()


def close(proc):
    if proc:
        proc.terminate()
        try:
            proc.wait(timeout=1)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
        if proc.stdout:
            proc.stdout.close()
        if proc.stdin:
            proc.stdin.close()


def decoder(name, loop):
    args = ['mpg123', '-q', '-s', '-m', '-r', '44100']
    if loop:
        args.extend(['--loop', '-1'])
    return subprocess.Popen(args + [str(MEDIA / (name + '.mp3'))], stdout=subprocess.PIPE)


def stream(player, device):
    bed = speech = sink = None
    track = clip = None
    try:
        while True:
            player.schedule(time.localtime().tm_hour)
            state = player.state()
            if not (state['playing'] or state['voice']):
                return
            if not sink:
                sink = subprocess.Popen(['aplay', '-q', '-D', device, '-f', 'S16_LE',
                                         '-c', '2', '-r', '44100', '--buffer-time=150000'],
                                        stdin=subprocess.PIPE)
                player.meter = Meter(sink.pid)
            if state['voice'] != clip:
                close(speech)
                clip = state['voice']
                speech = decoder(clip, False) if clip else None
            data = bytes(CHUNK)
            if state['playing']:
                if track != state['station']:
                    close(bed)
                    track = state['station']
                    bed = decoder(str(track), True)
                data = bed.stdout.read(CHUNK)
                if not data:
                    raise OSError('track failed')
                if speech:
                    data = audioop.mul(data, 2, .16)
            if speech:
                voice = speech.stdout.read(CHUNK)
                if not voice:
                    if speech.wait() != 0:
                        raise OSError('voice failed')
                    with player.lock:
                        if player.voice == clip:
                            player.voice = ''
                data = audioop.add(data, voice.ljust(len(data), b'\0')[:len(data)], 2)
            gain = .18 * state['volume'] / 100
            player.level = min(1, audioop.rms(data, 2) / 4400) if gain else 0
            player.meter.record(data, muted=not gain)
            sink.stdin.write(audioop.tostereo(data, 2, gain, gain))
    finally:
        player.meter = None
        player.level = 0
        close(bed)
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
                player.error = 'Check speaker · tap to retry'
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
            player.command(keys[pin])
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
            return self.reply(json.dumps(self.server.player.state()).encode())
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
        self.reply(json.dumps(state).encode())


if __name__ == '__main__':
    os.environ['TZ'] = 'America/Halifax'
    time.tzset()
    server = Kiosk((socket.gethostbyname(HOST), PORT), Request)
    server.kiosk = socket.gethostbyname(KIOSK)
    server.page = (MEDIA / 'index.html').read_bytes()
    server.player = Player()
    for target in (weather, buttons):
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
