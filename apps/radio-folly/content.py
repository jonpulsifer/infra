"""Radio Folly's optional, read-only studio rotation. Python 3.7 on radiopi0."""

import json
import sys
import re
from pathlib import Path

ROOT = Path('/var/lib/radio-folly')
MAX_MANIFEST = 64 * 1024
MAX_TRACK = 32 * 1024 * 1024
MAX_TOTAL = 256 * 1024 * 1024
DIGEST = re.compile('[0-9a-f]{64}')


def require(condition):
    if not condition:
        raise ValueError('invalid radio content')


def parse(raw):
    def unique(pairs):
        obj = dict(pairs)
        require(len(obj) == len(pairs))
        return obj
    return json.loads(raw.decode('utf-8'), object_pairs_hook=unique)


def validate(program):
    require(isinstance(program, dict) and type(program.get('version')) is int and program['version'] in (1, 2))
    full = program['version'] == 2
    extra = {'volumes', 'songsBetweenLinks'} if full else set()
    require(set(program) == extra | {
        'version', 'assets', 'stations', 'ads', 'links', 'dayOnly', 'songsPerBreak'})
    limit = 128 if full else 64
    require(type(program['songsPerBreak']) is int and 2 <= program['songsPerBreak'] <= 12)
    assets = program['assets']
    require(isinstance(assets, list) and len(assets) <= limit)
    kinds = {}
    total = 0
    for asset in assets:
        require(isinstance(asset, dict) and set(asset) == ({'format'} if full else set()) | {'id', 'kind', 'title', 'bytes', 'sha256'})
        key, title = asset['id'], asset['title']
        require(isinstance(key, str) and re.fullmatch('(?:[012]|[a-z][a-z0-9-]{0,47})' if full else '[a-z][a-z0-9-]{0,47}', key) and key not in kinds)
        require(isinstance(title, str) and 1 <= len(title) <= 96 and title.strip() == title
                and title.isprintable() and not any(c in title for c in '<>"`'))
        require(asset['kind'] in ('music', 'ad', 'dj'))
        require(isinstance(asset['sha256'], str) and DIGEST.fullmatch(asset['sha256']))
        require(type(asset['bytes']) is int and 0 < asset['bytes'] <= MAX_TRACK)
        require(asset.get('format', 'mp3') in ('mp3', 'wav'))
        kinds[key] = asset['kind']
        total += asset['bytes']
    require(total <= MAX_TOTAL)

    def references(names, kind):
        require(isinstance(names, list) and len(names) <= limit)
        require(all(isinstance(name, str) and kinds.get(name) == kind for name in names))
        require(len(names) == len(set(names)))
        return set(names)

    require(isinstance(program['stations'], list) and len(program['stations']) == 3)
    songs = set()
    for station in program['stations']:
        songs.update(references(station, 'music'))
    require(references(program['dayOnly'], 'music') <= songs)
    ads = references(program['ads'], 'ad')
    links = program['links']
    require(isinstance(links, dict) and set(links) <= songs)
    require(all(isinstance(name, str) and kinds.get(name) == 'dj' for name in links.values()))
    used = songs | ads | set(links.values())
    if full:
        cadence = program['songsBetweenLinks']
        require(type(cadence) is int and 1 <= cadence <= 12)
        require(all(set(s) - set(program['dayOnly']) for s in program['stations']))
        volumes = program['volumes']
        require(isinstance(volumes, list) and len(volumes) == 2)
        remaining = ['mack', 'vol2']
        for volume in volumes:
            require(isinstance(volume, dict) and set(volume) == {'id', 'title', 'order', 'pauseAfter'})
            remaining.remove(volume['id'])
            require(isinstance(volume['title'], str) and 1 <= len(volume['title']) <= 96)
            order = volume['order']
            require(isinstance(order, list) and 1 <= len(order) <= limit)
            require(all(isinstance(k, str) and k in kinds for k in order))
            used.update(order)
            pauses = volume['pauseAfter']
            require(isinstance(pauses, dict) and set(pauses) <= set(order))
            require(all(type(n) is int and 1 <= n <= 10 for n in pauses.values()))
    require(used == set(kinds))
    return program


def read_state(root):
    try:
        with (root / 'state.json').open('rb') as handle:
            raw = handle.read(2 * MAX_MANIFEST + 1024)
    except FileNotFoundError:
        return [None, None]
    require(len(raw) < 2 * MAX_MANIFEST + 1024)
    pair = parse(raw)
    require(isinstance(pair, list) and len(pair) == 2)
    return [validate(p) if p is not None else None for p in pair]


def location(root, asset):
    return root / (asset['sha256'] + '.' + asset.get('format', 'mp3'))


def decoder(path, asset):
    if asset.get('format') == 'wav':
        return [sys.executable, '-EsB', str(Path(__file__).resolve()), str(path)]
    return ['mpg123', '-qy', '-s', '-m', '-r', '44100', str(path)]


def present(root, asset):
    path = location(root, asset)
    return not path.is_symlink() and path.is_file() and path.stat().st_size == asset['bytes']


def active(root=ROOT):
    try:
        current, previous = read_state(root)
        for program in (current, previous):
            if program is None:
                return None
            if all(present(root, item) for item in program['assets']):
                return program
    except (OSError, ValueError, RecursionError):
        return None


if __name__ == '__main__':
    # Stream PCM WAV through the same mono pipe as mpg123 on Raspbian 3.7.
    import audioop
    import wave
    with wave.open(sys.argv[1], 'rb') as source:
        channels, width, rate, frames = source.getparams()[:4]
        require(channels in (1, 2) and width in (1, 2, 3, 4) and 8000 <= rate <= 384000)
        state = None
        while frames:
            count = min(frames, 4096)
            data = source.readframes(count)
            require(len(data) == count * channels * width)
            if width == 1:
                data = audioop.bias(data, 1, -128)
            data = audioop.lin2lin(data, width, 2)
            if channels == 2:
                data = audioop.tomono(data, 2, .5, .5)
            data, state = audioop.ratecv(data, 2, 1, rate, 44100, state)
            sys.stdout.buffer.write(data)
            frames -= count
