"""Radio Folly's optional, read-only studio rotation. Python 3.7 on radiopi0."""

import json
import re
from pathlib import Path

ROOT = Path('/var/lib/radio-folly')
MAX_MANIFEST = 64 * 1024
MAX_TRACK = 2 * 1024 * 1024
MAX_TOTAL = 32 * 1024 * 1024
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
    require(isinstance(program, dict) and set(program) == {
        'version', 'assets', 'stations', 'ads', 'links', 'dayOnly', 'songsPerBreak'})
    require(type(program['version']) is int and program['version'] == 1)
    require(type(program['songsPerBreak']) is int and 2 <= program['songsPerBreak'] <= 12)
    assets = program['assets']
    require(isinstance(assets, list) and len(assets) <= 64)
    kinds = {}
    total = 0
    for asset in assets:
        require(isinstance(asset, dict) and set(asset) == {'id', 'kind', 'title', 'bytes', 'sha256'})
        key, title = asset['id'], asset['title']
        require(isinstance(key, str) and re.fullmatch('[a-z][a-z0-9-]{0,47}', key) and key not in kinds)
        require(isinstance(title, str) and 1 <= len(title) <= 96 and title.strip() == title
                and title.isprintable() and not any(c in title for c in '<>&"`'))
        require(asset['kind'] in ('music', 'ad', 'dj'))
        require(isinstance(asset['sha256'], str) and DIGEST.fullmatch(asset['sha256']))
        require(type(asset['bytes']) is int and 0 < asset['bytes'] <= MAX_TRACK)
        kinds[key] = asset['kind']
        total += asset['bytes']
    require(total <= MAX_TOTAL)

    def references(names, kind):
        require(isinstance(names, list) and len(names) <= 64)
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
    require(songs | ads | set(links.values()) == set(kinds))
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


def present(root, asset):
    path = root / (asset['sha256'] + '.mp3')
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
