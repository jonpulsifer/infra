import audioop
import copy
import hashlib
import io
import json
from contextlib import closing
from pathlib import Path
import subprocess
import tempfile
import wave
import unittest
from unittest.mock import Mock, patch

import content
import radio
import sync_radio


SILENT_MP3_FRAME = b'\xff\xfb\x90\x64' + bytes(413)
AUDIO = SILENT_MP3_FRAME * 40


def asset(key, kind, data=AUDIO):
    return dict(id=key, kind=kind, format='mp3', title=key.title(), bytes=len(data),
                sha256=hashlib.sha256(data).hexdigest())


def manifest():
    return dict(version=2, songsPerBreak=2, songsBetweenLinks=2, stations=[['song']] * 3,
                volumes=[dict(id=v, title=v, order=['song'], pauseAfter={})
                         for v in ('mack', 'vol2')],
                ads=['spot'], dayOnly=[], links={'song': 'intro'},
                assets=[asset('song', 'music'), asset('spot', 'ad'), asset('intro', 'dj')])


class ContentTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.program = manifest()
        self.audio = AUDIO

    def download(self, key, limit, write):
        if key == 'manifest.json':
            write(json.dumps(self.program).encode())
        else:
            self.assertRegex(key, r'^[0-9a-f]{64}$')
            write(self.audio)

    def pull(self):
        with patch('sync_radio.download', self.download):
            return sync_radio.update(self.root)

    def test_release_check_requires_authenticated_current_and_decodable_blobs(self):
        self.pull()
        with patch('sync_radio.download', self.download):
            summary = sync_radio.check(self.root)
            self.assertEqual((summary['songs'], summary['ads'], summary['dj']), (1, 1, 1))
            self.assertEqual(len(summary['sha256']), 64)
            self.program['songsPerBreak'] += 1
            with self.assertRaises(ValueError):
                sync_radio.check(self.root)
            self.program['songsPerBreak'] -= 1
            path = content.location(self.root, self.program['assets'][0])
            path.write_bytes(bytes(len(AUDIO)))
            with self.assertRaises(ValueError):
                sync_radio.check(self.root)
        with patch('sync_radio.download', side_effect=OSError), self.assertRaises(OSError):
            sync_radio.check(self.root)

    def test_storage_pressure_preserves_cache_and_other_media(self):
        other = self.root / ('a' * 64 + '.wav')
        other.write_bytes(b'unchanged')
        self.pull()
        current = (self.root / 'state.json').read_bytes()
        self.program['assets'][0] = asset('song', 'music', AUDIO + AUDIO)
        with patch('sync_radio.shutil.disk_usage', return_value=Mock(free=0)):
            with self.assertRaises(ValueError):
                self.pull()
        self.assertEqual((self.root / 'state.json').read_bytes(), current)
        self.assertEqual(content.active(self.root), manifest())
        self.assertEqual(other.read_bytes(), b'unchanged')

    def test_strict_schema(self):
        for changes in [dict(version=True), dict(stations=[[]]), dict(stations=[['spot'], [], []]),
                        dict(songsPerBreak=0), dict(songsPerBreak=4.0), dict(links={'song': 'spot'}),
                        dict(ads=['missing']), dict(ads=[]), dict(dayOnly=['../song']),
                        dict(command='start'), dict(url='https://example.org'), dict(assets=None)]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                content.validate(dict(self.program, **changes))
        for changes in [dict(id='../pip'), dict(id='--help'), dict(id='spot'), dict(kind='script'),
                        dict(title='<script>'), dict(title='hi\nthere'), dict(sha256='x' * 64),
                        dict(bytes=True), dict(bytes=content.MAX_TRACK + 1), dict(path='/tmp/music')]:
            bad = manifest()
            bad['assets'][0].update(changes)
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                content.validate(bad)
        with self.assertRaises(ValueError):
            content.parse(b'{"ads":[],"ads":[]}')

    @patch('sync_radio.TOKEN_FILE')
    @patch('sync_radio.http.client.HTTPSConnection')
    def test_fixed_authenticated_source_no_redirects_or_overflow(self, connect, token):
        token.read_text.return_value = 'x' * 32
        client = connect.return_value
        response = client.getresponse.return_value.__enter__.return_value
        response.status = 302
        with self.assertRaises(ValueError):
            sync_radio.download('manifest.json', 42, self.fail)
        connect.assert_called_once_with(sync_radio.HOST, timeout=15)
        client.request.assert_called_once_with('GET', sync_radio.PREFIX + 'manifest.json',
                                               headers={'Authorization': 'Bearer ' + 'x' * 32})
        client.close.assert_called_once()
        response.status = 200
        response.read.return_value = b'123'
        with self.assertRaises(ValueError):
            sync_radio.download('0' * 64, 2, self.fail)
        with self.assertRaises(ValueError):
            sync_radio.download('https://example.org', 2, self.fail)
        self.assertEqual(connect.call_count, 2)

    def test_partial_corrupt_and_undecodable_audio_never_switch(self):
        self.assertTrue(self.pull())
        before = (self.root / 'state.json').read_bytes()
        self.program['assets'][0] = asset('song', 'music', AUDIO + AUDIO)
        for bad in (AUDIO, bytes(len(AUDIO) * 2)):
            self.audio = bad
            with self.assertRaises(ValueError):
                self.pull()
            self.assertEqual((self.root / 'state.json').read_bytes(), before)
        self.audio = b'not audio'
        self.program['assets'][0] = asset('song', 'music', self.audio)
        with self.assertRaises(ValueError):
            self.pull()
        self.assertEqual(content.active(self.root), manifest())

    def test_atomic_activation_repeat_and_offline_rollback(self):
        self.assertIsNone(content.active(self.root))
        self.assertTrue(self.pull())
        self.assertFalse(self.pull())
        with self.assertRaises(ValueError):
            sync_radio.update(self.root, rollback=True)
        self.assertEqual(content.active(self.root), self.program)
        first = copy.deepcopy(self.program)
        self.audio = AUDIO + AUDIO
        self.program['assets'][0] = asset('song', 'music', self.audio)
        self.assertTrue(self.pull())
        self.assertEqual(content.active(self.root), self.program)
        self.assertTrue(sync_radio.update(self.root, rollback=True))
        self.assertEqual(content.active(self.root), first)
        (self.root / 'state.json').write_bytes(b'broken')
        self.assertIsNone(content.active(self.root))

    def test_incomplete_cache_falls_back_and_retries_without_losing_rollback(self):
        self.pull()
        path = next(self.root.glob('*.mp3'))
        path.write_bytes(b'')
        self.assertIsNone(content.active(self.root))
        self.pull()
        self.assertEqual(content.active(self.root), self.program)
        with self.assertRaises(ValueError):
            sync_radio.update(self.root, rollback=True)
        self.assertEqual(content.active(self.root), self.program)

    def test_corrupt_current_uses_previous_and_survives_failed_repair(self):
        self.pull()
        first = copy.deepcopy(self.program)
        self.audio = AUDIO + AUDIO
        item = asset('song', 'music', self.audio)
        self.program['assets'][0] = item
        self.pull()
        self.assertEqual(content.active(self.root), self.program)
        path = content.location(self.root, item)
        path.write_bytes(bytes(len(self.audio)))
        before = (self.root / 'state.json').read_bytes()
        self.assertEqual(content.active(self.root), first)
        with patch('sync_radio.download', side_effect=OSError('offline')), self.assertRaises(OSError):
            sync_radio.update(self.root)
        self.assertEqual((self.root / 'state.json').read_bytes(), before)
        self.assertEqual(content.active(self.root), first)
        self.assertTrue(self.pull())
        self.assertEqual(content.read_state(self.root), [self.program, first])
        self.assertEqual(path.read_bytes(), self.audio)
        self.assertTrue(sync_radio.update(self.root, rollback=True))
        self.assertEqual(content.active(self.root), first)

    def test_rotation_updates_preserve_controls(self):
        player = radio.Player()
        player.command('start')
        player.command('vol/25')
        with patch('content.active', return_value=self.program), patch('radio.MEDIA', self.root):
            self.assertTrue(player.refresh())
            rotation = player.rotation
            self.assertEqual(rotation.tune(0, 8), ('studio-intro', True))
            self.assertEqual(rotation.advance(0, True), ('studio-song', False))
            self.assertFalse(player.refresh())
            self.assertEqual(rotation.advance(0, False), ('studio-song', False))
            self.assertEqual(rotation.advance(0, False), ('studio-spot', True))
            player.on_air = 'studio-spot'
            self.assertEqual(player.state()['now_playing'], 'Spot')
            self.assertEqual(rotation.tune(2, 8), ('studio-intro', True))
        with patch('content.active', return_value=None):
            with self.assertRaises(radio.CatalogueUnavailable):
                player.refresh()
        self.assertTrue(player.playing)
        self.assertEqual(player.volume, 25)

    def test_switch_after_announced_song_not_between_intro_and_song(self):
        player = radio.Player()
        player.command('start')
        tracks = []

        def decoder(name, rotation):
            tracks.append(name)
            if len(tracks) == 3:
                player.command('stop')
            return Mock(stdout=io.BytesIO(bytes(radio.CHUNK)), wait=Mock(return_value=0))

        with patch('content.active', side_effect=[self.program, None]), patch('radio.MEDIA', self.root), \
                patch('radio.subprocess.Popen'), patch('radio.decoder', decoder), patch('radio.Meter'):
            with self.assertRaises(radio.CatalogueUnavailable):
                radio.stream(player, 'mock')
        self.assertEqual(tracks, ['studio-intro', 'studio-song'])

    def test_wav_path_needs_no_process_and_preserves_resampled_tail(self):
        buf = io.BytesIO()
        raw = b'\x00\x10\x00\x30' * 32017
        with wave.open(buf, 'wb') as output:
            output.setparams((2, 2, 32000, 0, 'NONE', ''))
            output.writeframes(raw)
        wav = buf.getvalue()
        item = dict(asset('song', 'music', wav), format='wav')
        self.program['assets'][0] = item
        path = content.location(self.root, item)
        path.write_bytes(wav)
        expected, _ = audioop.ratecv(audioop.tomono(raw, 2, .5, .5), 2, 1, 32000, 44100, None)
        self.assertNotEqual(len(expected) % radio.CHUNK, 0)
        self.assertEqual(subprocess.check_output(content.decoder(path, item)), expected)
        with patch('content.ROOT', self.root), patch('radio.subprocess.Popen', side_effect=AssertionError('cold start')):
            rotation = radio.Rotation(self.program)
            blocks = list(radio.volume_pcm(rotation, 'vol2'))
            self.assertTrue(all(k == 'studio-song' and len(b) <= radio.CHUNK for k, b in blocks))
            self.assertEqual(b''.join(b for k, b in blocks), expected)
            station, _ = rotation.tune(0, 8, defer_break=True)
            with closing(radio.track_pcm(station, rotation)) as stream:
                self.assertEqual(next(stream), expected[:radio.CHUNK])
            path.write_bytes(wav[:-4])
            with self.assertRaises(OSError):
                list(radio.volume_pcm(rotation, 'vol2'))

    def test_catalogue_wav_and_album(self):
        buf = io.BytesIO()
        with wave.open(buf, 'wb') as output:
            output.setparams((2, 2, 32000, 0, 'NONE', ''))
            output.writeframes(bytes(32000 * 4))
        wav = buf.getvalue()
        song = dict(asset('0', 'music', wav), format='wav', title='Keys & Kettle')
        self.program.update(version=2, songsBetweenLinks=2, stations=[['0']] * 3,
                            links={}, assets=[song, dict(asset('spot', 'ad'), format='mp3')],
                            volumes=[dict(id=k, title=k, order=['spot', '0'], pauseAfter={'spot': 2})
                                     for k in ('mack', 'vol2')])
        def download(key, limit, write):
            if key == song['sha256']:
                write(wav)
            else:
                self.download(key, limit, write)
        with patch('sync_radio.download', download):
            self.assertTrue(sync_radio.update(self.root))
        player = radio.Player()
        tracks = []
        def decoder(name, rotation):
            tracks.append(name)
            if len(tracks) == 3:
                player.command('stop')
            return Mock(stdout=io.BytesIO(bytes(radio.CHUNK)), wait=Mock(return_value=0))
        with patch('content.ROOT', self.root), patch('content.active', return_value=content.active(self.root)), \
                patch('radio.subprocess.Popen'), patch('radio.decoder', decoder), patch('radio.Meter'):
            radio.subprocess.Popen.return_value.wait.return_value = 0
            player.command('album/vol2')
            radio.stream(player, 'mock')
        self.assertEqual(tracks, ['studio-spot'])
        self.assertFalse(player.playing)
        self.assertEqual(player.album, '')
        self.assertEqual(player.rotation.ads, ['studio-spot'])
        self.assertEqual(player.rotation.stations, [['studio-0']] * 3)
        self.assertIsNone(player.meter)
