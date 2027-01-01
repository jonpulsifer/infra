"""One authenticated pull, or an offline rollback. Never runs inside the player."""

import fcntl
import hashlib
import http.client
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

from content import (DIGEST, MAX_MANIFEST, ROOT, complete, decoder, intact, location,
                     parse, read_state, require, validate)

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
    require(intact(path, asset))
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


def published():
    raw = bytearray()
    download('manifest.json', MAX_MANIFEST, raw.extend)
    program = validate(parse(raw))
    require(program['version'] == 2)
    return program


def check(root=ROOT):
    # Compare the current slot, not a fallback, with a fresh authenticated read.
    with (root / 'lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_SH | fcntl.LOCK_NB)
        program = published()
        require(read_state(root)[0] == program and complete(root, program))
        for item in program['assets']:
            verify(location(root, item), item)
        raw = json.dumps(program, sort_keys=True, separators=(',', ':')).encode('utf-8')
        return dict(sha256=hashlib.sha256(raw).hexdigest(),
                    songs=sum(a['kind'] == 'music' for a in program['assets']),
                    wavs=sum(a['format'] == 'wav' for a in program['assets']),
                    ads=len(program['ads']), dj=sum(a['kind'] == 'dj' for a in program['assets']))


def update(root=ROOT, rollback=False):
    with (root / 'lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        current, previous = read_state(root)
        candidate = previous if rollback else published()
        require(candidate is not None and candidate['version'] == 2)
        unchanged = candidate == current
        if unchanged and complete(root, current):
            return False
        backup = next((p for p in (current, previous)
                       if p != candidate and complete(root, p)), None)
        pending = root / '.pending'
        if pending.exists():
            pending.unlink()
        for asset in candidate['assets']:
            path = location(root, asset)
            if intact(path, asset) or rollback:
                verify(path, asset)
            else:
                save(pending, lambda write: download(asset['sha256'], asset['bytes'], write))
                verify(pending, asset)
                if path.exists():
                    require(not path.is_symlink() and path.is_file())
                    archive = Path(tempfile.mkdtemp(prefix='.damaged-', dir=str(root)))
                    os.link(str(path), str(archive / path.name))
                pending.replace(path)
        require(complete(root, candidate))
        pair = json.dumps([candidate, backup], ensure_ascii=False, separators=(',', ':'))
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
    if sys.argv[1:] not in ([], ['--rollback'], ['--check']):
        sys.exit('usage: sync_radio.py [--rollback | --check]')
    try:
        if sys.argv[1:] == ['--check']:
            print(json.dumps(check(), sort_keys=True))
            sys.exit(0)
        changed = update(rollback=len(sys.argv) == 2)
    except (OSError, http.client.HTTPException, ValueError, RecursionError):
        sys.exit('Radio content update failed; check feed, audio and local storage')
    print('Radio content changed' if changed else 'Radio content already current')
