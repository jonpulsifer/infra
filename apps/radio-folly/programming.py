"""Track rotation and short musical cues for the rack speaker."""

import math
from array import array

STATIONS = (
    ('side-b', 'last-plow', 'fan-duet', '0', 'spare-change', 'quiet-blocks',
     'tin-roof', 'overworld', 'ferry-cart', 'salt-window', 'porch-signs'),
    ('one-good-cable', 'midnight', 'kitchen-kick', 'spare-change', 'boom-bap',
     'error-budget', 'last-plow', 'dub-room', 'three-votes', '1', 'switchyard',
     'tin-roof', 'porch-signs', 'salt-window', 'fan-duet'),
    ('three-votes', 'half-heart', 'save-point', 'switchyard', '2', 'spare-change',
     'ferry-cart', 'pixel', 'kitchen-kick', 'porch-signs', 'side-b', 'error-budget',
     'fan-duet'),
)
DAY_ONLY = ('one-good-cable', 'kitchen-kick', 'error-budget', 'three-votes', 'switchyard', 'pixel')
LINKS = {
    'side-b': 'mic-side-b', 'fan-duet': 'mic-fan', 'one-good-cable': 'mic-cable',
    'kitchen-kick': 'mic-kitchen', 'three-votes': 'mic-votes', 'save-point': 'mic-town',
    'switchyard': 'mic-elbow', 'tin-roof': 'mic-driveway', 'porch-signs': 'mic-pip',
}
ADS = ('donairs', 'rack-pinion', 'bring-the-graph', 'folly-mutual', 'five-nines')
SONGS_PER_BREAK = 4
TITLES = {
    'side-b': 'Quiet Blocks · Side B', 'fan-duet': 'Fan Duet in B-flat',
    'save-point': 'Save Point by the Lake', 'half-heart': 'Half a Heart',
    'ferry-cart': 'Ferry Cartridge', 'tin-roof': 'Tin Roof Receiver',
    'salt-window': 'Salt on the Windows', 'last-plow': 'Last Plow to Truro',
    'switchyard': 'Switchyard Shuffle', 'donairs': 'Kubernetes Family Restaurant',
    'rack-pinion': 'Folly Rack & Pinion', 'bring-the-graph': 'Bring the Graph',
    'midnight': 'Midnight FM', 'pixel': 'Pixel Relay', 'overworld': 'First Light on the Ridge',
}


def title(name):
    if name.isdigit():
        return ''
    if name.startswith('mic-'):
        return 'Mack on the mic'
    return TITLES.get(name, name.replace('-', ' ').title())


class Rotation:
    def __init__(self, available, program=None):
        self.program = program
        self.assets = {}
        self.songs_per_break = SONGS_PER_BREAK
        self.day_only = set(DAY_ONLY)
        self.stations = []
        for index, station in enumerate(STATIONS):
            cuts = [name for name in station if available(name)]
            if not any(name not in DAY_ONLY for name in cuts):
                cuts.append(str(index))
            self.stations.append(cuts)
        self.ads = [name for name in ADS if available(name)]
        self.links = {song: link for song, link in LINKS.items() if available(link)}
        if program:
            def studio(name):
                return 'studio-' + name
            self.assets = {studio(item['id']): item for item in program['assets']}
            for cuts, additions in zip(self.stations, program['stations']):
                cuts[:0] = map(studio, additions)
            self.day_only.update(map(studio, program['dayOnly']))
            self.ads[:0] = map(studio, program['ads'])
            self.links.update({studio(k): studio(v) for k, v in program['links'].items()})
            self.songs_per_break = program['songsPerBreak']
            if program['version'] == 2:
                self.stations = [list(map(studio, station)) for station in program['stations']]
                self.ads = list(map(studio, program['ads']))
        self.cadence = (program or {}).get('songsBetweenLinks', 2)
        self.volumes = {v['id']: v for v in (program or {}).get('volumes', [])}
        self.cuts = [0] * len(STATIONS)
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
