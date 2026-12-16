export interface DeckhandPort {
  open(options: { baudRate: number }): Promise<void>;
  setSignals(options: { dataTerminalReady: boolean }): Promise<void>;
  close(): Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
}

export function serialAPI() {
  return (
    navigator as Navigator & {
      serial?: { requestPort(): Promise<DeckhandPort> };
    }
  ).serial;
}

export async function runDeckhand(
  port: DeckhandPort,
  signal: AbortSignal,
  hooks: {
    ready(): void;
    press(index: number): void;
    frame(): string | null;
  },
) {
  if (signal.aborted) return;
  await port.open({ baudRate: 115200 });
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let writer: WritableStreamDefaultWriter<Uint8Array> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    void reader?.cancel().catch(() => {});
    void writer?.abort().catch(() => {});
  };
  try {
    if (signal.aborted) return;
    await port.setSignals({ dataTerminalReady: true });
    if (signal.aborted) return;
    if (!port.readable || !port.writable)
      throw new Error('No serial streams available.');
    reader = port.readable.getReader();
    writer = port.writable.getWriter();
    signal.addEventListener('abort', cancel);
    const encoder = new TextEncoder();
    let active = false;
    let line = '';
    timer = setTimeout(cancel, 4000);
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      for (const byte of value) {
        if (signal.aborted) return;
        if (byte !== 10) {
          if (line.length < 6) line += String.fromCharCode(byte);
          continue;
        }
        if (line === 'DECK1' || line === 'HELM1') {
          clearTimeout(timer);
          timer = setTimeout(cancel, 4000);
          if (!active) hooks.ready();
          active = true;
          const frame = hooks.frame();
          if (frame) await writer.write(encoder.encode(frame));
        } else if (active && /^K([0-9]|1[0-5])$/.test(line)) {
          hooks.press(Number(line.slice(1)));
        }
        line = '';
      }
    }
    if (!signal.aborted)
      throw new Error(
        active
          ? 'Keybow disconnected.'
          : 'No Deckhand signal. Check the firmware and serial port.',
      );
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
    reader?.releaseLock();
    writer?.releaseLock();
    await port.close();
  }
}
