#!/usr/bin/env python3
import argparse
import asyncio
import json
import os
import re
import signal
import sys
import tempfile
from urllib.parse import urlsplit

import aiohttp


FRAME_BYTES = 1920
CAPTURE = ('parec', '--raw', '--format=s16le', '--rate=48000', '--channels=1', '--latency-msec=60')
SPEAKER = ('pacat', '--playback', '--raw', '--format=s16le', '--rate=24000', '--channels=1', '--latency-msec=80')


def endpoint(value):
    url = urlsplit(value)
    if (url.scheme != 'wss' or not url.hostname or url.username is not None
            or url.password is not None or url.query or url.fragment
            or url.path != '/talk/device'):
        raise argparse.ArgumentTypeError('expected a wss:// host with path /talk/device')
    return value


def read_token(path):
    with open(path) as file:
        token = file.read().strip()
    if not re.fullmatch('[A-Za-z0-9_-]{43}', token):
        raise RuntimeError('invalid device voice credential')
    return token


class PlaybackGate:
    def __init__(self, now):
        self.now = now
        self.until = 0

    def played(self, size):
        self.until = max(self.now(), self.until) + size / 48000

    def hush(self):
        self.until = self.now()

    def muted(self):
        return self.now() < self.until + 0.3


async def stop_process(proc):
    if proc is None or proc.returncode is not None:
        return
    try:
        proc.terminate()
    except ProcessLookupError:
        pass
    try:
        await asyncio.wait_for(proc.communicate(), 1)
    except asyncio.TimeoutError:
        try:
            proc.kill()
        except ProcessLookupError:
            pass
        await proc.communicate()


def event_type(message):
    if message.type == aiohttp.WSMsgType.TEXT:
        obj = json.loads(message.data)
        if isinstance(obj, dict):
            return obj.get('type')
    return None


async def wait_ready(ws):
    async for message in ws:
        kind = event_type(message)
        if kind == 'ready':
            return
        if kind == 'ended':
            break
    raise RuntimeError('voice session closed before it was ready')


async def send_mic(ws, capture, gate):
    while True:
        frame = await capture.stdout.readexactly(FRAME_BYTES)
        if not gate.muted():
            await ws.send_bytes(frame)


class Speaker:
    def __init__(self, gate):
        self.gate = gate
        self.proc = None

    async def write(self, data):
        if len(data) % 2:
            raise RuntimeError('odd-length PCM frame')
        if self.proc is None:
            self.proc = await asyncio.create_subprocess_exec(
                *SPEAKER, stdin=asyncio.subprocess.PIPE,
            )
        self.gate.played(len(data))
        self.proc.stdin.write(data)
        await asyncio.wait_for(self.proc.stdin.drain(), 3)

    async def close(self):
        proc, self.proc = self.proc, None
        await stop_process(proc)
        self.gate.hush()

    async def receive(self, ws):
        async for message in ws:
            if message.type == aiohttp.WSMsgType.BINARY:
                await self.write(message.data)
            else:
                kind = event_type(message)
                if kind == 'hush':
                    await self.close()
                elif kind == 'ended':
                    return


async def audio(ws, board, led):
    gate = PlaybackGate(asyncio.get_event_loop().time)
    speaker = Speaker(gate)
    capture = None
    tasks = []
    board.led.state = led.ON
    try:
        capture = await asyncio.create_subprocess_exec(
            *CAPTURE, stdout=asyncio.subprocess.PIPE,
        )
        tasks = [asyncio.ensure_future(send_mic(ws, capture, gate)),
                 asyncio.ensure_future(speaker.receive(ws))]
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            task.result()
    finally:
        try:
            for task in tasks:
                task.cancel()
            if tasks:
                await asyncio.gather(*tasks, return_exceptions=True)
            await stop_process(capture)
        finally:
            board.led.state = led.OFF
            await speaker.close()


async def websocket(url, headers, connector, handle):
    async with aiohttp.ClientSession(connector=connector) as session:
        ws = await asyncio.wait_for(session.ws_connect(
            url, headers=headers, heartbeat=20, max_msg_size=65536,
        ), 10)
        try:
            await handle(ws)
        finally:
            await ws.close()


async def call(url, token_file, tls_helper, handle):
    headers = {'Authorization': 'Bearer ' + read_token(token_file)}
    if tls_helper is None:
        await websocket(url, headers, None, handle)
        return

    target = urlsplit(url)
    with tempfile.TemporaryDirectory(prefix='mate-voice-') as directory:
        path = os.path.join(directory, 'relay.sock')
        relay = await asyncio.create_subprocess_exec(
            tls_helper, path, target.hostname, str(target.port or 443),
            stdout=asyncio.subprocess.PIPE,
        )
        try:
            if await asyncio.wait_for(relay.stdout.readline(), 10) != b'ready\n':
                raise RuntimeError('Mate TLS helper did not connect')
            await websocket(target._replace(scheme='ws').geturl(), headers,
                            aiohttp.UnixConnector(path), handle)
        finally:
            await stop_process(relay)


async def wait_hangup(ws):
    async for reply in ws:
        if event_type(reply) == 'ended':
            if json.loads(reply.data).get('reason') == 'hangup':
                return
            break
    raise RuntimeError('Mate did not acknowledge hangup')


async def check_call(ws):
    await asyncio.wait_for(wait_ready(ws), 15)
    await ws.send_json({'type': 'hangup'})
    await asyncio.wait_for(wait_hangup(ws), 5)
    print('Mate reported ready and acknowledged hangup; no audio was sent')


class ButtonGate:
    def __init__(self):
        self.next_press = 0

    def accept(self, now):
        if now < self.next_press:
            return False
        self.next_press = now + 0.5
        return True


async def button_calls(url, token_file, tls_helper, board, led, loop):
    presses = asyncio.Queue(maxsize=1)

    gate = ButtonGate()

    def queue_press(when):
        if not presses.full() and gate.accept(when):
            presses.put_nowait(when)

    async def voice(ws):
        await asyncio.wait_for(wait_ready(ws), 15)
        print('Mate voice ready in {:.0f} ms'.format((loop.time() - started) * 1000),
              file=sys.stderr, flush=True)
        await asyncio.wait_for(audio(ws, board, led), 305)

    board.button.when_pressed = lambda: loop.call_soon_threadsafe(queue_press, loop.time())
    while True:
        started = await presses.get()
        board.led.state = led.BLINK
        print('Mate voice button pressed', file=sys.stderr, flush=True)
        active = asyncio.ensure_future(call(url, token_file, tls_helper, voice))
        hangup = asyncio.ensure_future(presses.get())
        try:
            done, _ = await asyncio.wait((active, hangup), return_when=asyncio.FIRST_COMPLETED)
            if active in done:
                try:
                    active.result()
                except (aiohttp.ClientError, asyncio.TimeoutError, EOFError, OSError, RuntimeError, ValueError) as exc:
                    print('Mate voice call ended: {}'.format(type(exc).__name__), file=sys.stderr)
        finally:
            board.led.state = led.OFF
            active.cancel()
            hangup.cancel()
            await asyncio.gather(active, hangup, return_exceptions=True)


def main():
    parser = argparse.ArgumentParser(description='Call Mate with the AIY Voice HAT button.')
    parser.add_argument('--url', required=True, type=endpoint)
    parser.add_argument('--token-file', required=True)
    parser.add_argument('--tls-helper', help='Use verified TLS over a private Unix socket')
    parser.add_argument('--check', action='store_true', help='Check a call without GPIO or audio')
    args = parser.parse_args()
    loop = asyncio.get_event_loop()
    if args.check:
        try:
            loop.run_until_complete(call(args.url, args.token_file, args.tls_helper, check_call))
        finally:
            loop.close()
        return

    read_token(args.token_file)
    if args.tls_helper and not os.access(args.tls_helper, os.X_OK):
        parser.error('the Mate voice TLS helper is not executable')
    os.environ.setdefault('PULSE_SERVER', 'unix:/run/user/{}/pulse/native'.format(os.getuid()))
    os.environ.setdefault('PULSE_SOURCE', 'alsa_input.platform-soc_sound.analog-stereo')
    os.environ.setdefault('PULSE_SINK', 'alsa_output.platform-soc_sound.analog-stereo')

    from aiy.board import Board, Led

    with Board() as board:
        board.led.state = Led.OFF
        main_task = asyncio.ensure_future(button_calls(
            args.url, args.token_file, args.tls_helper, board, Led, loop,
        ))
        for sig in (signal.SIGINT, signal.SIGTERM):
            loop.add_signal_handler(sig, main_task.cancel)
        try:
            loop.run_until_complete(main_task)
        except asyncio.CancelledError:
            pass
        finally:
            board.led.state = Led.OFF
    loop.close()


if __name__ == '__main__':
    main()
