"""One authenticated pull, or an offline rollback. Never runs inside the player."""

import fcntl
import hashlib
import http.client
import json
import os
import re
import subprocess
import sys
from pathlib import Path

from content import DIGEST, MAX_MANIFEST, ROOT, decoder, location, parse, present, read_state, require, validate

HOST = 'crew.kthx.dev'
PREFIX = '/api/mate/radio-folly/'
TOKEN_FILE = Path('/etc/radio-folly/reader')


def download(key, limit, write):
    require(key == 'manifest.json' or DIGEST.fullmatch(key))
    path = PREFIX + (key if key == 'manifest.json' else 'blobs/' + key)
    token = TOKEN_FILE.read_text('ascii').strip()
    require(re.fullmatch('[a-zA-Z0-9._~-]{32,256}', token))
    connection = http.client.HTTPSConnection(HOST, timeout=15)
    try:
        connection.request('GET', path, headers={'Authorization': 'Bearer ' + token})
        with connection.getresponse() as response:
            require(response.status == 200)
            while True:
                chunk = response.read(min(65536, limit + 1))
                if not chunk:
                    return
                limit -= len(chunk)
                require(limit >= 0)
                write(chunk)
    finally:
        connection.close()


def verify(path, asset):
    require(not path.is_symlink() and path.is_file() and path.stat().st_size == asset['bytes'])
    digest = hashlib.sha256()
    with path.open('rb') as data:
        for chunk in iter(lambda: data.read(65536), b''):
            digest.update(chunk)
    require(digest.hexdigest() == asset['sha256'])
    pcm = 0
    limit = 600 if asset['kind'] == 'music' else 120
    with subprocess.Popen(decoder(path, asset),
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
        for chunk in iter(lambda: proc.stdout.read(65536), b''):
            pcm += len(chunk)
            if pcm > limit * 88200:
                proc.kill()
                raise ValueError('track too long')
        require(proc.wait() == 0 and pcm >= 8820)


def save(path, fill):
    with path.open('xb') as handle:
        fill(handle.write)
        handle.flush()
        os.fsync(handle.fileno())


def update(root=ROOT, rollback=False):
    with (root / 'lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        current, previous = read_state(root)
        candidate = previous
        if not rollback:
            raw = bytearray()
            download('manifest.json', MAX_MANIFEST, raw.extend)
            candidate = validate(parse(raw))
        unchanged = candidate == current
        if unchanged and (not candidate or all(present(root, item) for item in candidate['assets'])):
            return False

        keep = {a['sha256'] for p in (current, previous) if p for a in p['assets']}
        for path in list(root.glob('*.mp3')) + list(root.glob('*.wav')):
            if DIGEST.fullmatch(path.stem) and path.stem not in keep:
                path.unlink()
        pending = root / '.pending'
        if pending.exists():
            pending.unlink()
        for asset in candidate['assets'] if candidate else ():
            key = asset['sha256']
            path = location(root, asset)
            if present(root, asset) or rollback:
                verify(path, asset)
            else:
                save(pending, lambda write: download(key, asset['bytes'], write))
                verify(pending, asset)
                pending.replace(path)
        pair = json.dumps([candidate, previous if unchanged else current], ensure_ascii=False, separators=(',', ':'))
        save(pending, lambda write: write(pair.encode('utf-8')))
        directory = os.open(str(root), os.O_DIRECTORY)
        try:
            os.fsync(directory)
            pending.replace(root / 'state.json')
            os.fsync(directory)
        finally:
            os.close(directory)
        return True


if __name__ == '__main__':
    if sys.argv[1:] not in ([], ['--rollback']):
        sys.exit('usage: sync_radio.py [--rollback]')
    try:
        changed = update(rollback=len(sys.argv) == 2)
    except (OSError, http.client.HTTPException, ValueError, RecursionError):
        sys.exit('Radio content update failed; check feed, audio and local storage')
    print('Radio content changed' if changed else 'Radio content already current')
