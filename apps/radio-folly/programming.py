"""Track rotation and short musical cues for the rack speaker."""

import math
from array import array


class Rotation:
    def __init__(self, program):
        if not program or program.get('version') != 2:
            raise ValueError('full catalogue required')

        def studio(name):
            return 'studio-' + name

        self.program = program
        self.assets = {studio(item['id']): item for item in program['assets']}
        self.stations = [list(map(studio, s)) for s in program['stations']]
        self.ads = list(map(studio, program['ads']))
        self.links = {studio(k): studio(v) for k, v in program['links'].items()}
        self.songs_per_break = program['songsPerBreak']
        self.day_only = set(map(studio, program['dayOnly']))
        self.cadence = program['songsBetweenLinks']
        self.volumes = {v['id']: v for v in program['volumes']}
        self.cuts = [0] * len(self.stations)
        self.opened = set()
        self.songs = self.spot = self.since_link = 0

    def step(self, station):
        self.cuts[station] = (self.cuts[station] + 1) % len(self.stations[station])

    def current(self, station):
        return self.stations[station][self.cuts[station]], False

    def tune(self, station, hour, defer_break=False):
        cuts = self.stations[station]
        if not 8 <= hour < 21:
            while cuts[self.cuts[station]] in self.day_only:
                self.step(station)
        song = cuts[self.cuts[station]]
        opening = station not in self.opened
        self.opened.add(station)
        if defer_break:
            return song, False
        if self.ads and self.songs >= self.songs_per_break:
            spot = self.ads[self.spot]
            self.spot = (self.spot + 1) % len(self.ads)
            self.songs = 0
            return spot, True
        if song in self.links and (opening or self.since_link >= self.cadence):
            self.since_link = 0
            return self.links[song], True
        return song, False

    def advance(self, station, was_break, defer_break=False, hour=12):
        if was_break:
            return self.current(station)
        self.step(station)
        self.songs += 1
        self.since_link += 1
        return self.tune(station, hour, defer_break)


def alert_level(alerts):
    if not isinstance(alerts, list):
        raise ValueError('expected an alert list')
    level = 0
    for alert in alerts:
        if alert['status']['state'] == 'active':
            severity = alert['labels'].get('severity')
            level = max(level, {'warning': 1, 'critical': 2}.get(severity, 0))
    return level


def cue_for(previous, current):
    if previous is None or previous == current:
        return ''
    return ('recovery', 'warning', 'critical')[current]


def make_cue(notes):
    samples = array('h')
    for note in notes:
        f = 440 * 2 ** ((note - 69) / 12)
        for i in range(8820):
            t = i / 44100
            envelope = min(1, i / 440, (8819 - i) / 2200)
            tone = math.sin(2 * math.pi * f * t) + .22 * math.sin(4 * math.pi * f * t)
            samples.append(int(10500 * envelope * tone))
    return samples.tobytes()


CUES = {name: make_cue(notes) for name, notes in (
    ('warning', (69, 65, 62)),
    ('critical', (69, 63, 69, 63)),
    ('recovery', (60, 64, 67, 72)),
)}
