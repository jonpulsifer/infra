"""Track rotation and short musical cues for the rack speaker."""

import math
from array import array

STATIONS = (
    ('0', 'quiet-blocks', 'overworld'),
    ('1', 'midnight', 'boom-bap', 'dub-room'),
    ('2', 'pixel'),
)
ADS = ('folly-mutual', 'five-nines')
SONGS_PER_BREAK = 4


class Rotation:
    def __init__(self, available):
        self.stations = tuple(tuple(name for name in station if available(name)) or
                              (station[0],) for station in STATIONS)
        self.ads = tuple(name for name in ADS if available(name))
        self.cuts = [0] * len(STATIONS)
        self.songs = self.spot = 0

    def current(self, station):
        return self.stations[station][self.cuts[station]], False

    def advance(self, station, was_ad, defer_ad=False):
        if not was_ad:
            self.cuts[station] = (self.cuts[station] + 1) % len(self.stations[station])
            self.songs += 1
            if self.ads and self.songs >= SONGS_PER_BREAK and not defer_ad:
                spot = self.ads[self.spot]
                self.spot = (self.spot + 1) % len(self.ads)
                self.songs = 0
                return spot, True
        return self.current(station)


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
