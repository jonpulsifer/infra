"""Verified offline catalogue and WAV decoder. Python 3.7 on radiopi0."""

import audioop
import functools
import hashlib
import json
import stat
import sys
import re
import wave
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


def read_state(root, recover=False):
    try:
        with (root / 'state.json').open('rb') as handle:
            raw = handle.read(2 * MAX_MANIFEST + 1024)
    except FileNotFoundError:
        return [None, None]
    require(len(raw) < 2 * MAX_MANIFEST + 1024)
    pair = parse(raw)
    require(isinstance(pair, list) and len(pair) == 2)
    for index, program in enumerate(pair):
        if program is not None:
            try:
                validate(program)
            except ValueError:
                if not recover:
                    raise
                pair[index] = None
    return pair


def location(root, asset):
    return root / (asset['sha256'] + '.' + asset.get('format', 'mp3'))


def decoder(path, asset):
    if asset.get('format') == 'wav':
        return [sys.executable, '-EsB', str(Path(__file__).resolve()), str(path)]
    return ['mpg123', '-qy', '-s', '-m', '-r', '44100', str(path)]


@functools.lru_cache(maxsize=384)
def digest(path, identity):
    total = hashlib.sha256()
    with path.open('rb') as source:
        for part in iter(lambda: source.read(65536), b''):
            total.update(part)
    require(identity == fingerprint(path))
    return total.hexdigest()


def fingerprint(path):
    meta = path.lstat()
    require(stat.S_ISREG(meta.st_mode))
    return meta.st_dev, meta.st_ino, meta.st_ctime_ns, meta.st_mtime_ns, meta.st_size


def intact(path, asset):
    try:
        identity = fingerprint(path)
        return identity[-1] == asset['bytes'] and digest(path, identity) == asset['sha256']
    except (OSError, ValueError):
        return False


def complete(root, program):
    return bool(program and program['version'] == 2 and all(
        intact(location(root, item), item) for item in program['assets']))


def active(root=ROOT):
    try:
        for program in read_state(root, recover=True):
            if complete(root, program):
                return program
    except (OSError, ValueError, RecursionError):
        return None


def wav_pcm(path, block_size):
    pending = bytearray()
    with wave.open(str(path), 'rb') as source:
        channels, width, rate, frames = source.getparams()[:4]
        require(channels in (1, 2) and width in (1, 2, 3, 4) and 8000 <= rate <= 384000)
        require(frames > 0 and block_size > 0)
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
            pending.extend(data)
            while len(pending) >= block_size:
                yield bytes(pending[:block_size])
                del pending[:block_size]
            frames -= count
        if pending:
            yield bytes(pending)


if __name__ == '__main__':
    for block in wav_pcm(sys.argv[1], 8192):
        sys.stdout.buffer.write(block)
