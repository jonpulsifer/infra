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
