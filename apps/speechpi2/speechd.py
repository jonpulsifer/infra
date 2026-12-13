#!/usr/bin/env python3
import argparse
import os
import signal
import subprocess
import time


READY = 'The speech Pi is ready.'


def wav_path(path):
    path = os.path.abspath(path)
    if not os.path.isfile(path) or not path.lower().endswith('.wav'):
        raise argparse.ArgumentTypeError('expected a local WAV file: {}'.format(path))
    return path


def handle_press(board, led, clips, index, speak, play, now=time.monotonic):
    board.button.wait_for_press()
    board.led.state = led.ON
    try:
        started = now()
        board.button.wait_for_release()
        held = now() - started
        if held >= 2 or not clips:
            speak(READY)
        else:
            if held >= 1:
                index = (index + 1) % len(clips)
            play(clips[index])
        return index
    finally:
        board.led.state = led.OFF


def play_wav(path):
    subprocess.check_call(['aplay', '-q', path])


def stop(_signum, _frame):
    raise SystemExit(0)


def main():
    parser = argparse.ArgumentParser(description='Play a sound with the AIY Voice HAT button.')
    parser.add_argument('clips', nargs='*', type=wav_path, help='local WAV files')
    clips = parser.parse_args().clips

    from aiy.board import Board, Led
    from aiy.voice.tts import say

    signal.signal(signal.SIGTERM, stop)
    index = 0
    with Board() as board:
        while True:
            index = handle_press(board, Led, clips, index, say, play_wav)


if __name__ == '__main__':
    main()
