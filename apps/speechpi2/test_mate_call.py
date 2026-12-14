import argparse
import unittest

from mate_call import PlaybackGate, endpoint


class CallTest(unittest.TestCase):
    def test_endpoint_requires_tls_and_the_device_path(self):
        self.assertEqual(endpoint('wss://crew.test/talk/device'), 'wss://crew.test/talk/device')
        for url in ('ws://crew.test/talk/device', 'wss://crew.test/talk',
                    'wss://crew.test/talk/device?token=secret'):
            with self.assertRaises(argparse.ArgumentTypeError):
                endpoint(url)

    def test_playout_mutes_mic_until_echo_guard_expires(self):
        now = [100.0]
        gate = PlaybackGate(lambda: now[0])
        self.assertFalse(gate.muted())
        gate.played(48000)
        gate.played(4800)
        now[0] = 101.3
        self.assertTrue(gate.muted())
        now[0] = 101.5
        self.assertFalse(gate.muted())

    def test_hush_clears_pending_playback_but_keeps_echo_guard(self):
        now = [100.0]
        gate = PlaybackGate(lambda: now[0])
        gate.played(480000)
        gate.hush()
        self.assertTrue(gate.muted())
        now[0] = 100.4
        self.assertFalse(gate.muted())


if __name__ == '__main__':
    unittest.main()
