"""pHAT BEAT VU bars, clocked by the DAC rather than the decoder."""

import audioop
import json
import threading
import time
import urllib.request
from collections import deque
from http.client import HTTPException
from pathlib import Path

PCM = Path('/proc/asound/card0/pcm0p/sub0')
WINDOW = 44100 // 20
RMS_PER_LED = 900
COLORS = [(0, 200, 32)] * 5 + [(255, 150, 0)] * 2 + [(255, 32, 0)]


class Meter:
    def __init__(self, pid):
        self.pid = pid
        self.frames = 0
        self.history = deque(maxlen=40)
        self.previous = self.offset = 0
        self.reset = False
        self.restart_at = None
        self.clock = threading.Lock()

    def record(self, data, muted):
        for start in range(0, len(data), WINDOW * 2):
            part = data[start:start + WINDOW * 2]
            rms = 0 if muted else audioop.rms(part, 2)
            with self.clock:
                first = self.frames
                self.frames += len(part) // 2
                self.history.append((first, self.frames, rms))

    def bars(self, pcm=PCM):
        return min(len(COLORS), round(self.rms(pcm) / RMS_PER_LED))

    def level(self, pcm=PCM):
        return min(1, self.rms(pcm) / (len(COLORS) * RMS_PER_LED))

    def rms(self, pcm):
        with self.clock:
            try:
                return self.at_speaker(pcm)
            except (OSError, ValueError, KeyError, StopIteration):
                return 0

    def at_speaker(self, pcm):
        status = {}
        for line in (pcm / 'status').read_text().splitlines():
            key, _, value = line.partition(':')
            status[key.strip()] = value.strip()
        if int(status['owner_pid']) != self.pid:
            return 0
        applied = int(status.get('appl_ptr', -1))
        if status.get('state') == 'XRUN':
            self.reset = True
            self.restart_at = self.offset + applied if applied >= self.previous else None
        if status.get('state') != 'RUNNING':
            return 0
        frame = int(status['hw_ptr'])
        if frame < self.previous and not self.reset:
            try:
                params = (pcm / 'sw_params').read_text().splitlines()
                boundary = int(next(line.partition(':')[2] for line in params if line.startswith('boundary:')))
            except (OSError, StopIteration, ValueError):
                boundary = 0
            if self.previous < boundary and self.offset + boundary + frame <= self.frames:
                self.offset += boundary
            else:
                self.reset = True
        self.previous = frame
        if self.reset:
            self.reset = False
            origin, self.restart_at = self.restart_at, None
            if origin is None or origin + max(frame, applied) > self.frames:
                self.offset = self.frames - max(frame, applied)
                if applied <= frame:
                    self.history.clear()
                    return 0
            else:
                self.offset = origin
        if applied > frame:
            self.offset = min(self.offset, self.frames - applied)
        for start, end, rms in self.history:
            if start <= frame + self.offset < end:
                return rms
        return 0


def effect_active():
    request = urllib.request.Request('http://127.0.0.1:3000/', b'{"action":"status"}', {
        'Content-Type': 'application/json', 'ce-type': 'dev.pulsifer.radio.request',
        'ce-source': '/radio-folly', 'ce-specversion': '1.0', 'ce-id': str(time.monotonic_ns())})
    with urllib.request.urlopen(request, timeout=.25) as response:
        return json.load(response)['alive']


def pixels(bars):
    row = [(0xe3, b, g, r) if i < bars else (0xe3, 0, 0, 0)
           for i, (r, g, b) in enumerate(COLORS)]
    return bytes(4) + bytes(byte for pixel in row[::-1] + row for byte in pixel) + b'\xff' * 4


def display(player, done):
    import phatbeat as hat
    import RPi.GPIO as gpio

    gpio.setmode(gpio.BCM)
    gpio.setwarnings(False)
    gpio.setup([hat.DAT, hat.CLK], gpio.OUT)

    def show(bars):
        for byte in pixels(bars):
            for shift in range(7, -1, -1):
                gpio.output(hat.DAT, (byte >> shift) & 1)
                gpio.output(hat.CLK, 1)
                gpio.output(hat.CLK, 0)

    drive(player, done, show)


def drive(player, done, show):
    last = 0
    check = 0
    busy = True
    while not done.wait(.03 if player.meter and not busy else .1):
        if not player.meter and not last:
            continue
        if time.monotonic() >= check:
            try:
                busy = effect_active()
            except (OSError, HTTPException, ValueError, KeyError, TypeError):
                busy = True
            check = time.monotonic() + 1
        if busy:
            last = 0
            continue
        meter = player.meter
        bars = meter.bars() if meter else 0
        if bars != last:
            show(bars)
            last = bars
    if last:
        show(0)
