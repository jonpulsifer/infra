"""Clock discontinuities at the same aplay PID affect both meter readers."""
import tempfile
import unittest
from pathlib import Path

import meter


class MeterClockTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.pcm = Path(tmp.name)
        self.vu = meter.Meter(42)
        self.record(9000, count=2)
        self.position(meter.WINDOW)
        self.assertEqual(self.vu.bars(self.pcm), 8)

    def position(self, frame, state='RUNNING', applied=None):
        text = 'state: {}\nowner_pid: 42\nhw_ptr: {}\n'.format(state, frame)
        if applied is not None:
            text += 'appl_ptr: {}\n'.format(applied)
        (self.pcm / 'status').write_text(text)

    def record(self, rms, count=1, muted=False):
        self.vu.record(rms.to_bytes(2, 'little') * meter.WINDOW * count, muted)

    def test_same_process_reset_and_retunes(self):
        (self.pcm / 'sw_params').write_text('boundary: 1073741824\n')
        for _ in range(4):
            self.position(17)
            self.assertEqual(self.vu.bars(self.pcm), 0)
            self.assertEqual(self.vu.level(self.pcm), 0)
            self.record(1800)
            self.position(18)
            self.assertEqual(self.vu.bars(self.pcm), 2)
            self.assertEqual(self.vu.level(self.pcm), .25)
            self.record(1800, muted=True)
            self.position(17 + meter.WINDOW)
            self.assertEqual(self.vu.level(self.pcm), 0)

    def test_real_rollover_keeps_queued_windows(self):
        self.record(2700)
        boundary = 2 * meter.WINDOW
        (self.pcm / 'sw_params').write_text('boundary: {}\n'.format(boundary))
        self.position(0)
        self.assertEqual(self.vu.level(self.pcm), .375)
        self.assertEqual(self.vu.bars(self.pcm), 3)
        self.assertEqual(self.vu.offset, boundary)

    def test_xrun_then_reset_without_params(self):
        self.position(0, 'XRUN')
        self.assertEqual(self.vu.level(self.pcm), 0)
        self.position(0)
        self.assertEqual(self.vu.level(self.pcm), 0)
        self.record(3600)
        self.position(100)
        self.assertEqual(self.vu.level(self.pcm), .5)
        self.assertEqual(self.vu.bars(self.pcm), 4)

    def test_xrun_preserves_newly_queued_audio_after_pipe_refills(self):
        boundary = 2 * meter.WINDOW
        self.position(boundary + 8, 'XRUN', applied=boundary)
        self.assertEqual(self.vu.bars(self.pcm), 0)
        self.record(1800)
        self.record(3600, count=5)
        self.position(18, applied=boundary)
        self.assertEqual(self.vu.bars(self.pcm), 2)
        self.assertEqual(self.vu.level(self.pcm), .25)
        self.position(3 * meter.WINDOW, applied=5 * meter.WINDOW)
        self.assertEqual(self.vu.bars(self.pcm), 4)
        self.assertEqual(self.vu.level(self.pcm), .5)

    def test_missed_xrun_does_not_run_ahead_of_the_alsa_queue(self):
        self.record(3600, count=8)
        self.position(10, applied=2 * meter.WINDOW)
        self.vu.level(self.pcm)
        self.record(3600, count=2)
        self.position(4 * meter.WINDOW, applied=6 * meter.WINDOW)
        self.assertEqual(self.vu.bars(self.pcm), 4)
        self.assertEqual(self.vu.level(self.pcm), .5)
