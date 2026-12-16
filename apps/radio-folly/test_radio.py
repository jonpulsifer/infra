import contextlib
import unittest.mock
import http.client
import json
import tempfile
import threading
import unittest
from pathlib import Path

import meter
import radio
import render_meter
from programming import ADS, DAY_ONLY, LINKS, STATIONS, Rotation, alert_level


class MeterTest(unittest.TestCase):
    def test_follows_dac_not_decoder(self):
        vu = meter.Meter(42)
        quiet = (1800).to_bytes(2, 'little') * meter.WINDOW
        loud = (12000).to_bytes(2, 'little') * meter.WINDOW
        vu.record(quiet + loud, muted=False)
        vu.record(loud, muted=True)
        vu.record(bytes(len(loud)), muted=False)
        with tempfile.TemporaryDirectory() as directory:
            pcm = Path(directory)
            status = pcm / 'status'
            status.write_text('closed\n')
            self.assertEqual(vu.bars(pcm), 0)

            def at(frame, pid=42):
                status.write_text('state: RUNNING\nowner_pid   : {}\nhw_ptr      : {}\n'.format(pid, frame))
                return vu.bars(pcm)

            self.assertEqual(at(0, pid=99), 0)
            self.assertEqual(at(meter.WINDOW - 1), 2)
            self.assertEqual(at(meter.WINDOW), 8)
            (pcm / 'sw_params').write_text('boundary: {}\n'.format(2 * meter.WINDOW))
            self.assertEqual(at(0), 0)
            self.assertEqual(at(meter.WINDOW), 0)

    def test_web_level_keeps_detail_between_led_steps(self):
        vu = meter.Meter(42)
        for value in (1800, 2160, 12000, 0):
            vu.record(value.to_bytes(2, 'little') * meter.WINDOW, muted=False)
        vu.record((1800).to_bytes(2, 'little') * meter.WINDOW, muted=True)
        with tempfile.TemporaryDirectory() as directory:
            pcm = Path(directory)
            self.assertEqual(vu.level(pcm), 0)
            for i, level in enumerate((.25, .3, 1, 0, 0)):
                (pcm / 'status').write_text('state: RUNNING\nowner_pid: 42\nhw_ptr: {}\n'.format(i * meter.WINDOW))
                self.assertEqual(vu.level(pcm), level)
                if i < 2:
                    self.assertEqual(vu.bars(pcm), 2)

    def test_meter_release_preserves_controls(self):
        page = '<script>controls();\n' + render_meter.LEGACY + '},66);\n</script>\n'
        updated = render_meter.render(page)
        self.assertTrue(updated.startswith('<script>controls();\n'))
        self.assertIn("new EventSource('/levels')", updated)
        self.assertEqual(render_meter.render(updated), updated)
        with self.assertRaises(ValueError):
            render_meter.render(page.replace('</script>', 'other();</script>'))

    def test_phat_beat_frame(self):
        frame = meter.pixels(8)
        self.assertEqual(frame[:4], bytes(4))
        self.assertEqual(frame[-4:], b'\xff' * 4)
        self.assertEqual(frame[4:8], bytes([0xe3, 0, 32, 255]))
        self.assertEqual(frame[32:40], bytes([0xe3, 32, 200, 0]) * 2)
        self.assertEqual(frame[-8:-4], frame[4:8])

    def test_mirrored_bars(self):
        frame = meter.pixels(3)
        self.assertEqual(len(frame), 72)
        lit = [i for i in range(16) if any(frame[5 + i * 4:8 + i * 4])]
        self.assertEqual(lit, [5, 6, 7, 8, 9, 10])

    @unittest.mock.patch('meter.effect_active', side_effect=[False, True, False])
    @unittest.mock.patch('meter.time.monotonic', side_effect=[1, 1, 3, 3, 5, 5, 5.1])
    def test_yields_to_effect_and_clears_on_stop(self, clock, active):
        player = radio.Player()
        player.meter = unittest.mock.Mock()
        player.meter.bars.return_value = 4
        shown = []

        def wait(delay):
            if len(shown) == 2:
                player.meter = None
            return len(shown) == 3

        done = unittest.mock.Mock()
        done.wait.side_effect = wait
        meter.drive(player, done, shown.append)
        self.assertEqual(shown, [4, 4, 0])


class ControlTest(unittest.TestCase):
    def setUp(self):
        self.player = radio.Player()

    def test_controls(self):
        p = self.player
        self.assertFalse(p.state()['playing'])
        self.assertEqual(p.command('prev')['station'], 2)
        self.assertEqual(p.command('next')['station'], 0)
        self.assertTrue(p.command('play')['playing'])
        p.command('vol/100')
        self.assertEqual(p.command('up')['volume'], 100)
        p.command('vol/0')
        self.assertEqual(p.command('down')['volume'], 0)
        for bad in ['vol/101', 'vol/-1', 'play/1', '../track']:
            with self.assertRaises(ValueError):
                p.command(bad)
        p.command('talk')
        self.assertFalse(p.command('stop')['playing'])
        self.assertFalse(p.voice)

    def test_absolute_controls_are_retry_safe(self):
        p = self.player
        self.assertFalse(p.command('station/1')['playing'])
        for _ in range(2):
            self.assertTrue(p.command('start')['playing'])
            self.assertEqual(p.command('station/2')['station'], 2)
        for action in ('station/', 'station/3', 'station/01', 'station/-1', 'station/1/2'):
            with self.assertRaises(ValueError):
                p.command(action)
        self.assertEqual(p.state()['station'], 2)
        self.assertTrue(p.state()['playing'])

    def test_hourly_break(self):
        p = self.player
        p.schedule(7)
        p.schedule(8)
        self.assertFalse(p.voice)
        p.command('play')
        p.schedule(9)
        self.assertEqual(p.voice, 'morning')
        p.command('talk')
        p.schedule(9)
        self.assertFalse(p.voice)
        p.schedule(21)
        self.assertFalse(p.voice)
        p.schedule(0)
        self.assertFalse(p.voice)
        self.assertEqual(p.command('talk')['voice'], 'evening')

    def test_weather(self):
        obs = dict(timestamp=1000, temperature=-2, humidity=60, rainTotal=5, windSpeed=1)
        snapshot = {'stations': [{'name': 'Folly Mountain', 'observation': obs}]}
        self.assertEqual(radio.observation(snapshot, 1001, 5)[0][1], 'cold')
        self.assertEqual(radio.observation(snapshot, 1001, 4)[0][1], 'rain')
        self.assertEqual(radio.observation(snapshot, 1601, 5)[0], ('', ''))
        obs.update(temperature=7, windSpeed=8)
        self.assertEqual(radio.observation(snapshot, 1001, None)[0][1], 'wind')

    def test_kiosk(self):
        with radio.Kiosk(('127.0.0.1', 0), radio.Request) as server:
            server.player = self.player
            server.kiosk = '127.0.0.1'
            server.page = b'page'
            self.assertFalse(server.verify_request(unittest.mock.Mock(), ('other', 123)))

            def send(method, path, origin=radio.ORIGIN, host=radio.AUTHORITY):
                thread = threading.Thread(target=server.handle_request)
                thread.start()
                with contextlib.closing(http.client.HTTPConnection(*server.server_address, timeout=3)) as conn:
                    conn.request(method, path, headers={'Host': host, 'Origin': origin})
                    with conn.getresponse() as res:
                        if res.getheader('Content-Type') == 'text/event-stream':
                            body = res.readline() + res.readline()
                        else:
                            body = res.read()
                thread.join(3)
                return res.status, body

            self.assertEqual(send('GET', '/studio'), (200, b'page'))
            self.assertEqual(send('POST', '/cmd/play', 'null')[0], 403)
            self.assertEqual(send('POST', '/cmd/invalid')[0], 400)
            self.assertEqual(send('GET', '/cmd/play')[0], 404)
            self.assertFalse(self.player.playing)
            self.assertTrue(json.loads(send('POST', '/cmd/play')[1])['playing'])
            self.assertTrue(json.loads(send('GET', '/state')[1])['playing'])
            stations = json.loads(send('GET', '/stations')[1])
            self.assertEqual([station['id'] for station in stations], [0, 1, 2])
            self.assertEqual(send('POST', '/cmd/station/1', 'null')[0], 403)
            self.assertEqual(send('POST', '/cmd/station/1', host='other')[0], 403)
            self.assertEqual(send('POST', '/cmd/station/3')[0], 400)
            self.assertEqual(self.player.station, 0)
            self.assertEqual(json.loads(send('POST', '/cmd/station/1')[1])['station'], 1)
            self.assertTrue(json.loads(send('POST', '/cmd/start')[1])['playing'])
            self.assertEqual(send('GET', '/levels', 'null')[0], 403)
            self.assertEqual(send('GET', '/levels', host='other')[0], 403)
            self.assertEqual(send('GET', '/levels'), (200, b'data: 0.0000\n\n'))
            self.player.meter = unittest.mock.Mock()
            self.player.meter.level.return_value = .25
            self.assertEqual(send('GET', '/levels'), (200, b'data: 0.2500\n\n'))


class ProgrammingTest(unittest.TestCase):
    def test_rotation_keeps_originals_and_places_ads_at_boundaries(self):
        originals = {'0', '1', '2', 'quiet-blocks', 'overworld', 'folly-mutual', 'five-nines'}
        r = Rotation(originals.__contains__)
        self.assertEqual(r.current(0), ('0', False))
        self.assertEqual(r.advance(0, False), ('quiet-blocks', False))
        self.assertEqual(r.advance(0, False), ('overworld', False))
        self.assertEqual(r.advance(0, False), ('0', False))
        self.assertEqual(r.advance(0, False, defer_break=True), ('quiet-blocks', False))
        self.assertEqual(r.advance(0, False), ('folly-mutual', True))
        self.assertEqual(r.advance(0, True), ('overworld', False))
        for _ in range(3):
            self.assertFalse(r.advance(1, False)[1])
        self.assertEqual(r.advance(1, False), ('five-nines', True))

    def test_missing_optional_media(self):
        r = Rotation(lambda _: False)
        self.assertEqual(r.current(2), ('2', False))
        self.assertEqual(r.advance(2, False), ('2', False))

    def test_host_announces_the_queued_song_once_even_across_close(self):
        r = Rotation(lambda _: True)
        self.assertEqual(r.tune(1, 20), ('mic-cable', True))
        self.assertEqual(r.advance(1, True, hour=21), ('one-good-cable', False))
        self.assertEqual(r.tune(1, 20), ('one-good-cable', False))
        self.assertEqual(r.advance(1, False, hour=21), ('midnight', False))
        self.assertEqual(r.advance(1, False, hour=21), ('spare-change', False))

    def test_breaks_yield_to_voice_and_cues(self):
        r = Rotation(lambda _: True)
        self.assertEqual(r.tune(0, 8, defer_break=True), ('side-b', False))
        for song in ('last-plow', 'fan-duet', '0', 'spare-change'):
            self.assertEqual(r.advance(0, False, defer_break=True), (song, False))
        self.assertEqual(r.advance(0, False), ('donairs', True))
        self.assertEqual(r.advance(0, True), ('quiet-blocks', False))

    def test_partial_media_never_announces_an_absent_record(self):
        r = Rotation({'three-votes', 'mic-town'}.__contains__)
        self.assertEqual(r.tune(2, 23), ('2', False))
        self.assertEqual(r.advance(2, False, hour=8), ('three-votes', False))

    def test_full_rotations_and_spot_spacing(self):
        heard = set()
        for hour in (7, 8, 20, 21):
            for station, cuts in enumerate(STATIONS):
                r = Rotation(lambda _: True)
                expected = [n for n in cuts if 8 <= hour < 21 or n not in DAY_ONLY]
                songs, spots = [], []
                name, in_break = r.tune(station, hour)
                while len(songs) < 25:
                    if in_break:
                        prior = name
                        name, in_break = r.advance(station, True, hour=hour)
                        self.assertFalse(in_break)
                        if prior in ADS:
                            self.assertEqual(len(songs), 4 * (len(spots) + 1))
                            spots.append(prior)
                        else:
                            self.assertEqual(LINKS[name], prior)
                            heard.add(prior)
                    songs.append(name)
                    name, in_break = r.advance(station, False, hour=hour)
                self.assertEqual(songs, (expected * 25)[:25])
                self.assertEqual(spots, list(ADS) + [ADS[0]])
        self.assertEqual(heard, set(LINKS.values()))

    def test_kiosk_displays_the_on_air_title(self):
        p = radio.Player()
        p.on_air = 'mic-cable'
        self.assertEqual(p.state()['now_playing'], 'Mack on the mic')
        p.on_air = 'one-good-cable'
        self.assertEqual(p.state()['now_playing'], 'One Good Cable')
        page = '<script>by=msg||s.error||desc;\n' + render_meter.LEGACY + '},66);\n</script>'
        self.assertIn('s.error||s.now_playing||desc', render_meter.render(page))

    def test_alert_level_filters_non_audible_alerts(self):
        def item(severity, state='active'):
            return dict(labels={'severity': severity}, status={'state': state})
        self.assertEqual(alert_level([item('info'), item('critical', 'suppressed')]), 0)
        self.assertEqual(alert_level([item('warning'), item('critical')]), 2)
        with self.assertRaises(ValueError):
            alert_level({'alerts': []})

    def test_alert_transitions_are_one_shot_and_never_wake_speaker(self):
        p = radio.Player()
        p.observe_alerts(1)
        p.observe_alerts(2)
        self.assertFalse(p.take_cue())
        p.command('play')
        p.observe_alerts(2)
        self.assertFalse(p.take_cue())
        p.alerts_unavailable()
        self.assertEqual(p.state()['alert'], 'unavailable')
        self.assertFalse(p.take_cue())
        p.observe_alerts(0)
        self.assertEqual(p.take_cue(), radio.CUES['recovery'])
        self.assertFalse(p.take_cue())
        p.observe_alerts(1)
        self.assertEqual(p.take_cue(), radio.CUES['warning'])
        p.observe_alerts(2)
        self.assertEqual(p.take_cue(), radio.CUES['critical'])
        p.observe_alerts(1)
        p.command('vol/0')
        self.assertFalse(p.take_cue())
