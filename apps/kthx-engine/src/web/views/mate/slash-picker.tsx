import {
  type ChangeEvent,
  type KeyboardEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { assignmentKey, type ChatControls } from './lib/chat-controls.ts';

type Page = 'commands' | 'steer' | 'stop';
type Choice = { id: string; label: string; run?: () => void; detail?: string };
const commands = ['/steer', '/stop', '/inspect', '/context', '/audio'] as const;

export function useSlashPicker(
  controls: ChatControls | undefined,
  text: string,
  update: (value: string) => void,
  focus: () => void,
) {
  const [page, setPage] = useState<Page | null>(null);
  const [selected, select] = useState<string | null>(null);
  const pasting = useRef(false);
  const close = () => {
    setPage(null);
    select(null);
  };
  const targets = (action: 'stop' | 'steer') => {
    setPage(action);
    select(null);
    update(`/${action}`);
    focus();
  };

  function options(): Choice[] {
    if (!controls || !page) return [];
    const steer = controls.assignments.filter(controls.canSteer);
    const stop = controls.assignments.filter(controls.canStop);
    const stopTurn = controls.canStopTurn;
    if (page === 'commands') {
      const menu: Choice[] = [
        {
          id: '/steer',
          label: '/steer',
          detail: steer.length
            ? 'Redirect a running assignment'
            : 'No assignments available to steer',
          run: steer.length ? () => targets('steer') : undefined,
        },
        {
          id: '/stop',
          label: '/stop',
          detail:
            stop.length || stopTurn
              ? 'Choose work to stop'
              : 'No active work to stop',
          run: stop.length || stopTurn ? () => targets('stop') : undefined,
        },
        {
          id: '/inspect',
          label: '/inspect',
          detail: 'Open the Inspector',
          run: () => controls.inspect(),
        },
        {
          id: '/context',
          label: '/context',
          detail: 'View conversation context',
          run: controls.context,
        },
      ];
      if (controls.audio)
        menu.push({
          id: '/audio',
          label: '/audio',
          detail: 'Upload an MP3 or open your private library',
          run: controls.audio,
        });
      return menu.filter((choice) => choice.id.startsWith(text));
    }
    const rows: Choice[] = (page === 'steer' ? steer : stop).map((item) => ({
      id: assignmentKey(item),
      label: item.title,
      detail: `${item.agent || item.role} · ${item.id}`,
      run: () => controls[page](item),
    }));
    if (page === 'stop' && stopTurn)
      rows.push({
        id: 'turn',
        label: 'Stop entire Turn',
        detail: 'Includes background work and the pending wake',
        run: controls.stopTurn,
      });
    return rows;
  }
  const choices = options();
  const highlighted = useRef<HTMLButtonElement>(null);
  const position = choices.findIndex((choice) => choice.id === selected);
  useLayoutEffect(() => {
    if (selected && position >= 0)
      highlighted.current?.scrollIntoView?.({
        block: 'nearest',
        behavior: 'instant',
      });
  }, [selected, position]);
  function choose(choice: Choice) {
    if (!choice.run) return;
    if (
      page === 'commands' &&
      (choice.id === '/steer' || choice.id === '/stop')
    ) {
      choice.run();
      return;
    }
    close();
    update('');
    choice.run();
  }
  function submit() {
    if (!page) return false;
    const choice = choices.find(
      (item) =>
        item.id === selected ||
        (!selected && page === 'commands' && item.id === text),
    );
    if (choice) choose(choice);
    return Boolean(choice) || page !== 'commands' || text === '/';
  }
  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!page) return false;
    if (event.key === 'Escape') {
      close();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const enabled = choices.filter((choice) => choice.run);
      const at = enabled.findIndex((choice) => choice.id === selected);
      const next =
        event.key === 'ArrowDown'
          ? at + 1
          : at <= 0
            ? enabled.length - 1
            : at - 1;
      if (enabled.length) select(enabled[next % enabled.length]?.id ?? null);
    } else if (event.key !== 'Enter' || event.shiftKey || !submit()) {
      return false;
    }
    event.preventDefault();
    return true;
  }
  function change(event: ChangeEvent<HTMLTextAreaElement>) {
    const value = event.currentTarget.value;
    const input = event.nativeEvent as InputEvent | undefined;
    const literal =
      pasting.current ||
      input?.isComposing ||
      input?.inputType?.startsWith('insertFrom') ||
      input?.inputType === 'insertCompositionText';
    pasting.current = false;
    select(null);
    if (
      !controls ||
      literal ||
      !value.startsWith('/') ||
      !commands.some((cmd) => cmd.startsWith(value))
    ) {
      setPage(null);
    } else if (page || (value === '/' && text === '')) {
      setPage('commands');
    }
    update(value);
  }
  const picker = page && (
    <div
      role="group"
      aria-label={
        page === 'commands'
          ? 'Chat commands'
          : `Choose an assignment to ${page}`
      }
      className="w-full max-h-[30dvh] overflow-y-auto border-b p-1 text-xs"
    >
      {page !== 'commands' && (
        <p className="px-2 py-1 font-medium">Choose what to {page}</p>
      )}
      {choices.length === 0 && <p role="status">No active targets</p>}
      {choices.map((choice) => (
        <button
          type="button"
          key={choice.id}
          ref={selected === choice.id ? highlighted : undefined}
          disabled={!choice.run}
          className={`flex w-full flex-wrap items-center gap-x-2 rounded px-2 py-2 text-left hover:bg-muted disabled:opacity-50 aria-current:bg-secondary ${choice.id === 'turn' ? 'mt-1 border-t text-destructive' : ''}`}
          aria-current={selected === choice.id ? 'true' : undefined}
          onClick={() => choose(choice)}
        >
          <strong>{choice.label}</strong>{' '}
          <span className="text-muted-foreground">{choice.detail}</span>
        </button>
      ))}
    </div>
  );
  return {
    picker,
    change,
    close,
    keyDown,
    submit,
    paste: () => {
      pasting.current = true;
      close();
    },
  };
}
