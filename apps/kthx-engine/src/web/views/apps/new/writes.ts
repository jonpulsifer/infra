export interface DraftWrites<Draft> {
  edit(draft: Draft): void;
  flush(): Promise<void>;
  discard(): void;
}

export const WRITE_DELAY = 350;

export function draftWrites<Draft>({
  save,
  onWriting,
  delay = WRITE_DELAY,
}: {
  save: (draft: Draft) => Promise<void>;
  onWriting?: (writing: boolean) => void;
  delay?: number;
}): DraftWrites<Draft> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let scheduled: { draft: Draft } | null = null;
  let chain = Promise.resolve();
  let inFlight = 0;
  let run = 0;

  const send = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (scheduled === null) return;
    const { draft } = scheduled;
    const sending = run;
    scheduled = null;
    inFlight += 1;
    onWriting?.(true);
    const settle = () => {
      inFlight -= 1;
      if (inFlight === 0) onWriting?.(false);
    };
    chain = chain
      .then(() => (sending === run ? save(draft) : undefined))
      .then(settle, settle);
  };

  return {
    edit(draft) {
      scheduled = { draft };
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(send, delay);
    },
    async flush() {
      send();
      await chain;
    },
    discard() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      scheduled = null;
      run += 1;
    },
  };
}
