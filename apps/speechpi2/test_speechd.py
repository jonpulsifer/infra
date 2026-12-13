import unittest
from types import SimpleNamespace

from speechd import READY, handle_press


class SoundboardTest(unittest.TestCase):
    def setUp(self):
        self.led = SimpleNamespace(OFF=0, ON=1)
        self.board = SimpleNamespace(
            button=SimpleNamespace(wait_for_press=lambda: None, wait_for_release=lambda: None),
            led=SimpleNamespace(state=self.led.OFF),
        )
        self.played = []
        self.spoken = []

    def press(self, seconds, clips=(), index=0, play=None):
        clock = iter((20, 20 + seconds))
        return handle_press(
            self.board, self.led, clips, index, self.spoken.append,
            play if play is not None else self.played.append, lambda: next(clock),
        )

    def test_without_clips_it_speaks(self):
        self.assertEqual(self.press(0.25), 0)
        self.assertEqual(self.spoken, [READY])
        self.assertEqual(self.board.led.state, self.led.OFF)

    def test_short_press_replays_the_selected_clip(self):
        self.assertEqual(self.press(0.25, ('a.wav', 'b.wav'), 1), 1)
        self.assertEqual(self.played, ['b.wav'])

    def test_medium_press_wraps_from_last_to_first(self):
        self.assertEqual(self.press(1.25, ('a.wav', 'b.wav'), 1), 0)
        self.assertEqual(self.played, ['a.wav'])

    def test_long_press_speaks_without_changing_the_clip(self):
        self.assertEqual(self.press(2, ('a.wav', 'b.wav'), 1), 1)
        self.assertEqual(self.spoken, [READY])
        self.assertEqual(self.played, [])

    def test_playback_failure_turns_the_light_off(self):
        def broken_play(_path):
            self.assertEqual(self.board.led.state, self.led.ON)
            raise OSError('audio unavailable')

        with self.assertRaises(OSError):
            self.press(0.25, ('a.wav',), play=broken_play)
        self.assertEqual(self.board.led.state, self.led.OFF)


if __name__ == '__main__':
    unittest.main()
