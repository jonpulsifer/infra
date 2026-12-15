import argparse
import asyncio
import contextlib
import io
import json
import unittest

import aiohttp

from mate_call import ButtonGate, PlaybackGate, check_call, endpoint


class CheckSocket:
    def __init__(self, events):
        self.events = iter(events)
        self.sent = []

    def __aiter__(self):
        return self

    async def __anext__(self):
        event = next(self.events, None)
        if event is None:
            raise StopAsyncIteration
        return aiohttp.WSMessage(aiohttp.WSMsgType.TEXT, json.dumps(event), '')

    async def send_json(self, event):
        self.sent.append(event)


class CallTest(unittest.TestCase):
    def test_button_bounce_does_not_cancel_or_extend_lockout(self):
        gate = ButtonGate()
        self.assertTrue(gate.accept(1))
        self.assertFalse(gate.accept(1.02))
        self.assertFalse(gate.accept(1.45))
        self.assertTrue(gate.accept(1.5))
        self.assertFalse(gate.accept(1.51))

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

    def test_check_waits_for_ready_then_sends_only_hangup(self):
        loop = asyncio.new_event_loop()
        self.addCleanup(loop.close)
        ws = CheckSocket([{'type': 'ready'}, {'type': 'status'},
                          {'type': 'ended', 'reason': 'hangup'}])
        with contextlib.redirect_stdout(io.StringIO()):
            loop.run_until_complete(check_call(ws))
        self.assertEqual(ws.sent, [{'type': 'hangup'}])

        refused = CheckSocket([{'type': 'ended', 'reason': 'failed'}])
        with self.assertRaises(RuntimeError):
            loop.run_until_complete(check_call(refused))
        self.assertEqual(refused.sent, [])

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
