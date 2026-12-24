import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from './api.ts';
import type { SubagentSummary, Thread } from './types.ts';

type StopState = 'Requesting stop…' | 'Stopping' | 'Stop unconfirmed';

type Target = Pick<SubagentSummary, 'id' | 'title' | 'createdAt' | 'run'>;

export type Steering = {
  target: Target;
  active: boolean;
  allowFollowUp: boolean;
  pending: boolean;
  error: string | null;
  cancel(): void;
  send(text: string, action: 'steer' | 'follow-up'): void;
};

export type AssignmentActions = {
  canDrive: boolean;
  canSteer(worker: SubagentSummary): boolean;
  steer(worker: SubagentSummary): void;
  canStop(worker: SubagentSummary): boolean;
  stop(worker: SubagentSummary): void;
  stopState(worker: SubagentSummary): StopState | undefined;
};

export type ChatControls = AssignmentActions & {
  assignments: readonly SubagentSummary[];
  steering: Steering | null;
  inspect(id?: string): void;
  context(): void;
  audio?(): void;
  canStopTurn: boolean;
  turnStop?: StopState;
  stopTurn(): void;
};

export function chatAccess(thread: Thread | undefined) {
  if (!thread || thread.archived || thread.role === 'viewer')
    return { canDrive: false, canReply: false, canStop: false };
  const legacyWeb =
    !thread.source &&
    thread.canReply === undefined &&
    thread.canStop === undefined;
  const {
    canDrive = legacyWeb,
    canReply = canDrive,
    canStop = canDrive,
  } = thread;
  return {
    canDrive: canDrive === true,
    canReply: canReply === true,
    canStop: canStop === true,
  };
}

export function assignmentRun(item: SubagentSummary) {
  return item.run ?? item.toolGate?.run;
}

export function assignmentKey(item: SubagentSummary) {
  return JSON.stringify([item.id, item.createdAt, assignmentRun(item)]);
}

export function acceptsMessages(item: SubagentSummary) {
  return (
    item.mode === 'background' &&
    !item.stopping &&
    !item.toolGate?.held &&
    (item.status === 'running' || item.status === 'idle')
  );
}

export function useChatControls({
  thread,
  assignments,
  running,
  canDrive,
  canStop: allowStop,
  inspect,
  context,
  audio,
  showChat,
  refreshSubagents,
}: {
  thread: string | null;
  assignments: readonly SubagentSummary[];
  running: boolean;
  canDrive: boolean;
  canStop: boolean;
  inspect(id?: string): void;
  context(): void;
  audio?(): void;
  showChat(): void;
  refreshSubagents(): void;
}): ChatControls {
  const [stops, setStops] = useState<Record<string, StopState>>({});
  const [target, setTarget] = useState<Target | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(new Map<string, symbol>());
  const turnActive =
    running || assignments.some((item) => item.status === 'running');
  const turnStop = turnActive ? stops.turn : undefined;
  const canStopTurn =
    allowStop && turnActive && (!turnStop || turnStop === 'Stop unconfirmed');
  const stopState = (item: SubagentSummary) =>
    item.status !== 'running'
      ? undefined
      : item.stopping || turnStop === 'Stopping'
        ? 'Stopping'
        : (stops[assignmentKey(item)] ?? turnStop);
  const canStop = (item: SubagentSummary) =>
    allowStop &&
    item.status === 'running' &&
    (!stopState(item) || stopState(item) === 'Stop unconfirmed');
  const steerable = (item: SubagentSummary) =>
    canDrive &&
    !turnStop &&
    !stopState(item) &&
    item.status === 'running' &&
    acceptsMessages(item);
  const canSteer = (item: SubagentSummary) => !target && steerable(item);
  const current =
    target &&
    assignments.find(
      (item) => item.id === target.id && item.createdAt === target.createdAt,
    );
  const active = Boolean(
    current && steerable(current) && assignmentRun(current) === target?.run,
  );
  const allowFollowUp = Boolean(
    canDrive &&
      !turnStop &&
      current &&
      current.status === 'idle' &&
      acceptsMessages(current) &&
      (current.run === undefined || current.run === target?.run),
  );

  const latest = useRef<(ChatControls & { thread: string | null }) | null>(
    null,
  );
  useLayoutEffect(() => {
    const requests = new Map<string, symbol>();
    inFlight.current = requests;
    setStops({});
    setTarget(null);
    setPending(false);
    setError(null);
    return () => requests.clear();
  }, [thread]);
  useLayoutEffect(() => {
    if (!canDrive) setTarget(null);
  }, [canDrive]);
  useEffect(() => {
    if (!Object.keys(stops).length) return;
    const keys = new Set(
      assignments
        .filter((item) => item.status === 'running')
        .map(assignmentKey),
    );
    if (turnActive) keys.add('turn');
    const expired = Object.keys(stops).filter((key) => !keys.has(key));
    if (expired.length) {
      for (const key of expired) inFlight.current.delete(key);
      setStops((prev) =>
        Object.fromEntries(
          Object.entries(prev).filter(([key]) => keys.has(key)),
        ),
      );
    }
  }, [assignments, stops, turnActive]);

  function resolve(worker: SubagentSummary) {
    if (latest.current?.thread !== thread) return;
    return latest.current.assignments.find(
      (item) => assignmentKey(item) === assignmentKey(worker),
    );
  }

  async function stop(worker?: SubagentSummary) {
    const controls = latest.current;
    const requests = inFlight.current;
    const key = worker ? assignmentKey(worker) : 'turn';
    if (!thread || controls?.thread !== thread || requests.has(key)) return;
    if (worker) {
      const live = resolve(worker);
      if (!live || !controls.canStop(live)) return;
    } else if (!controls.canStopTurn) return;
    const request = Symbol();
    requests.set(key, request);
    setStops((prev) => ({ ...prev, [key]: 'Requesting stop…' }));
    let accepted = false;
    try {
      const result = worker
        ? await api.stopSubagent(thread, worker.id)
        : await api.stop(thread);
      accepted =
        result.stopping === true ||
        result.stopped === true ||
        (!worker && result.stopped !== false && result.stopping !== false);
    } catch {
      accepted = false;
    } finally {
      if (requests.get(key) === request) {
        requests.delete(key);
        setStops((prev) => ({
          ...prev,
          [key]: accepted ? 'Stopping' : 'Stop unconfirmed',
        }));
        refreshSubagents();
      }
    }
  }

  function steer(worker: SubagentSummary) {
    const live = resolve(worker);
    if (!live || !latest.current?.canSteer(live)) return;
    setTarget({
      id: live.id,
      title: live.title,
      createdAt: live.createdAt,
      run: assignmentRun(live),
    });
    setError(null);
    showChat();
  }

  async function send(text: string, action: 'steer' | 'follow-up') {
    const steering = latest.current?.steering;
    const requests = inFlight.current;
    if (
      !thread ||
      !target ||
      steering?.target !== target ||
      !text.trim() ||
      requests.has('message') ||
      requests.has('turn') ||
      (current && requests.has(assignmentKey(current))) ||
      !(action === 'steer' ? steering.active : steering.allowFollowUp)
    )
      return;
    requests.set('message', Symbol());
    setPending(true);
    setError(null);
    try {
      const { sent } = await api.messageSubagent(
        thread,
        target.id,
        action === 'steer'
          ? {
              text: text.trim(),
              steer: true,
              ...(target.run !== undefined ? { steerRun: target.run } : {}),
              ...(target.createdAt ? { steerCreatedAt: target.createdAt } : {}),
            }
          : { text: text.trim(), steer: false },
      );
      if (!sent)
        throw new Error('Message not accepted. Check the assignment status.');
      if (requests.has('message')) setTarget(null);
    } catch (err) {
      if (requests.has('message'))
        setError(err instanceof Error ? err.message : 'Message not accepted.');
    } finally {
      if (requests.delete('message')) {
        setPending(false);
        refreshSubagents();
      }
    }
  }

  const controls: ChatControls = {
    assignments,
    canDrive,
    context,
    audio,
    inspect,
    canSteer,
    steer,
    canStop,
    stop,
    stopState,
    canStopTurn,
    turnStop,
    stopTurn: () => void stop(),
    steering: target
      ? {
          target,
          active,
          allowFollowUp,
          pending,
          error,
          send,
          cancel: () => {
            if (
              latest.current?.steering?.target === target &&
              !inFlight.current.has('message')
            )
              setTarget(null);
          },
        }
      : null,
  };
  useLayoutEffect(() => {
    latest.current = { ...controls, thread };
    return () => {
      latest.current = null;
    };
  });
  return controls;
}
