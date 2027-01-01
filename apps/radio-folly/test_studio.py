"""Offline rack release checks. No GPIO, network services or private media."""
import audioop
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

import content
import radio
import sync_radio
from test_content import AUDIO, manifest


class StudioTest(unittest.TestCase):
    def test_dedicated_touch_page(self):
        page = Path(__file__).with_name('studio.html').read_text(encoding='utf-8')
        for action in ('station/0', 'station/1', 'station/2', 'album/mack', 'album/vol2'):
            self.assertEqual(page.count('data-action="' + action + '"'), 1)
        for required in ('Pip', 'You Still On?', 'Mack’s First Shift', 'id="vu"',
                         "new EventSource('/levels')", "'/state'", "'/cmd/'", 'state.catalogue===2',
                         'CATALOGUE · PENDING', '#672ba2', '#caff71', 's.now_playing'):
            self.assertIn(required, page)
        for forbidden in ('<script src', '<link ', '<audio', 'new Audio(', 'innerHTML',
                          'showModal(', '<dialog', 'classic=', 'http://radiopi0', 'program.json'):
            self.assertNotIn(forbidden, page)

    def test_full_cache_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            program = content.validate(manifest())
            old = dict(version=1, songsPerBreak=4, stations=[[], [], []],
                       assets=[], ads=[], links={}, dayOnly=[])
            state = root / 'state.json'
            state.write_text(json.dumps([old, None]))
            self.assertIsNone(content.active(root))
            for item in program['assets']:
                content.location(root, item).write_bytes(AUDIO)
            for current in (None, old, {'version': 2}):
                state.write_text(json.dumps([current, program]))
                self.assertEqual(content.active(root), program)
            state.write_text(json.dumps([program, old]))
            before = state.read_bytes()
            with patch('sync_radio.download', side_effect=lambda k, n, w: w(json.dumps(old).encode())):
                for rollback in (True, False):
                    with self.assertRaises(ValueError):
                        sync_radio.update(root, rollback)
            self.assertEqual(before, state.read_bytes())
            content.location(root, program['assets'][0]).unlink()
            self.assertIsNone(content.active(root))

    def test_talk_button_during_album_does_not_disable_hardware_keys(self):
        from types import SimpleNamespace
        player = radio.Player()
        with patch('content.active', return_value=manifest()):
            player.command('album/vol2')
        hat = SimpleNamespace(BTN_PLAYPAUSE=1, BTN_FASTFWD=2, BTN_REWIND=3,
                              BTN_VOLUP=4, BTN_VOLDN=5, BTN_ONOFF=6)
        pins = iter([6, 4, 1])
        pressed = next(pins)
        gpio = Mock()
        gpio.input.side_effect = lambda pin: pin != pressed

        def tick(_):
            nonlocal pressed
            pressed = next(pins)

        modules = {'phatbeat': hat, 'RPi': SimpleNamespace(GPIO=gpio), 'RPi.GPIO': gpio}
        with patch.dict('sys.modules', modules), patch('radio.time.sleep', tick):
            with self.assertRaises(StopIteration):
                radio.buttons(player)
        self.assertEqual(player.volume, 35)
        self.assertFalse(player.playing)
        self.assertFalse(player.voice)

    def test_availability_and_controls(self):
        player = radio.Player()
        with patch('content.active', return_value=None):
            self.assertEqual(radio.rack_state(player.state())['volumes'], [])
            with self.assertRaises(ValueError):
                player.command('album/vol2')
            with self.assertRaises(radio.CatalogueUnavailable):
                player.refresh()
            self.assertFalse(player.playing)
        with patch('content.active', return_value=manifest()):
            state = radio.rack_state(player.state())
            self.assertEqual((state['catalogue'], state['songs']), (2, 1))
            self.assertEqual(state['volumes'], ['mack', 'vol2'])
            player.command('vol/28')
            player.command('album/vol2')
            self.assertTrue(player.playing)
            self.assertEqual(player.album, 'vol2')
            with self.assertRaises(ValueError):
                player.command('talk')
            player.command('station/1')
            self.assertEqual((player.station, player.album, player.volume), (1, '', 28))
            player.command('talk')
            self.assertTrue(player.voice)
            player.command('stop')
            self.assertFalse(player.voice)


class AlbumTest(unittest.TestCase):
    def setUp(self):
        self.release = manifest()
        self.volume = self.release['volumes'][1]
        self.order = ['comms', 'tuesday', 'typo', 'signoff']
        self.volume.update(order=self.order, pauseAfter={'comms': 2})
        self.player = radio.Player()
        self.opened = []
        self.sink = Mock()
        self.sink.wait.return_value = 0
        self.audio = {key: (4000 + 1000 * i).to_bytes(2, 'little') * (radio.CHUNK // 2 + 13 + i)
                      for i, key in enumerate(self.order)}
        self.status = 0

    def play(self, name, rotation):
        self.opened.append(name)
        if len(self.opened) > len(self.order):
            self.fail('unexpected station restart')
        self.player.observe_alerts(1 if len(self.opened) % 2 else 2)
        return Mock(stdout=io.BytesIO(self.audio[name[7:]]), wait=Mock(return_value=self.status))

    def stream(self):
        with patch('content.active', return_value=self.release), patch('radio.decoder', self.play), \
                patch('radio.subprocess.Popen', return_value=self.sink), patch('radio.Meter'):
            self.player.command('album/vol2')
            radio.stream(self.player, 'mock')

    def test_exact_tail_gap_order_and_drain_before_standby(self):
        def drained(timeout):
            self.sink.stdin.close.assert_called_once()
            self.assertEqual(self.player.album, 'vol2')
            self.assertTrue(self.player.playing)
            return 0
        self.sink.wait.side_effect = drained
        self.stream()
        self.assertEqual(self.opened, ['studio-' + name for name in self.order])
        self.assertFalse(self.player.playing)
        self.assertEqual(self.player.album, '')
        self.assertIsNone(self.player.meter)
        self.sink.wait.assert_called_once()
        self.sink.terminate.assert_not_called()
        pcm = self.audio['comms'] + bytes(2 * 44100 * 2) + b''.join(self.audio[k] for k in self.order[1:])
        gain = .18 * self.player.volume / 100
        actual = b''.join(c[0][0] for c in self.sink.stdin.write.call_args_list)
        self.assertEqual(actual, audioop.tostereo(pcm, 2, gain, gain))

    def test_pause_cannot_mask_empty_decoder(self):
        self.audio['tuesday'] = b''
        with self.assertRaisesRegex(OSError, 'decoder failed'):
            self.stream()
        self.assertEqual(self.opened, ['studio-comms', 'studio-tuesday'])

    def test_failure_after_audio_does_not_skip_a_cut(self):
        self.status = 1
        with self.assertRaisesRegex(OSError, 'decoder failed'):
            self.stream()
        self.assertEqual(self.opened, ['studio-comms'])

    def test_reselection_during_drain_wins(self):
        def retune(timeout):
            self.player.command('station/2')
            return 0
        self.sink.wait.side_effect = retune
        self.stream()
        self.assertTrue(self.player.playing)
        self.assertEqual(self.player.station, 2)

    def test_drain_failure_is_not_a_successful_ending(self):
        self.sink.wait.return_value = 1
        with self.assertRaisesRegex(OSError, 'drain failed'):
            self.stream()
