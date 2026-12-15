import contextlib
import unittest.mock
import http.client
import json
import threading
import unittest

import radio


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

            def send(method, path, origin=radio.ORIGIN):
                thread = threading.Thread(target=server.handle_request)
                thread.start()
                with contextlib.closing(http.client.HTTPConnection(*server.server_address, timeout=3)) as conn:
                    conn.request(method, path, headers={'Host': radio.AUTHORITY, 'Origin': origin})
                    res = conn.getresponse()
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
