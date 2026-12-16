import time
import usb_cdc
from pmk import PMK
from pmk.platform.keybow2040 import Keybow2040

pad = PMK(Keybow2040())
port = usb_cdc.data
port.timeout = 0
port.write_timeout = 0
order = (3, 7, 11, 15, 2, 6, 10, 14, 1, 5, 9, 13, 0, 4, 8, 12)
frame = None
pending = bytearray()
last_frame = last_draw = last_ping = -10


def press(key):
    if port.connected and frame is not None:
        port.write(('K%d\n' % order.index(key.number)).encode())


def release(key):
    if port.connected and frame is not None:
        port.write(('U%d\n' % order.index(key.number)).encode())


for switch in pad.keys:
    pad.on_press(switch, press)
    pad.on_release(switch, release)


def parse(line):
    if len(line) != 113 or line[:1] != b'L':
        return None
    pixels = []
    for i in range(1, 113, 7):
        rgb = line[i + 1:i + 7]
        if line[i] not in (83, 80) or any(not (48 <= c <= 57 or 97 <= c <= 102) for c in rgb):
            return None
        pixels.append((line[i] == ord('P'), tuple(int(rgb[j:j + 2], 16) for j in (0, 2, 4))))
    return pixels


pad.set_all(0, 0, 0)
while True:
    pad.update()
    now = time.monotonic()
    if port.connected:
        if now - last_ping >= 0.4:
            port.write(b'DECK1\n')
            last_ping = now
        if port.in_waiting:
            for byte in port.read(128) or b'':
                if byte == 10:
                    pixels = parse(bytes(pending))
                    pending = bytearray()
                    if pixels is not None:
                        frame = pixels
                        last_frame = now
                elif len(pending) < 114:
                    pending.append(byte)
    elif pending:
        pending = bytearray()

    if frame is not None:
        if not port.connected or now - last_frame > 2:
            pad.set_all(0, 0, 0)
            frame = None
        elif now - last_draw >= 0.05:
            last_draw = now
            wave = 0.3 + 0.7 * abs(now % 2 - 1)
            for index, (pulse, rgb) in enumerate(frame):
                key = pad.keys[order[index]]
                color = [int(c * wave) for c in rgb] if pulse else list(rgb)
                if key.pressed:
                    color = [75, 75, 75]
                if (key.rgb if key.lit else [0, 0, 0]) != color:
                    key.set_led(*color)
    time.sleep(0.005)
