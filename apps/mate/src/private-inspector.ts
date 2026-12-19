import type { ToolCall } from './channel.ts';
import type { ContextInspector } from './context-size.ts';
import type { BaseTool } from './profiles.ts';

export type Decisions = {
  owner: string;
  memory: 'included' | 'not included' | 'unknown';
  excluded: BaseTool[];
};
const decisions = new WeakMap<ContextInspector, Decisions>();

export function rememberInspector(
  inspector: ContextInspector,
  details: Decisions,
) {
  decisions.set(inspector, details);
}

export function carryInspector(
  source?: readonly ToolCall[],
  stored?: readonly ToolCall[],
) {
  const from = source?.find((t) => t.id === 'context')?.context?.inspector;
  const to = stored?.find((t) => t.id === 'context')?.context?.inspector;
  const details = from && decisions.get(from);
  if (to && details) rememberInspector(to, details);
}

export function liveTool(call: ToolCall, viewer: string) {
  const inspector = call.context?.inspector;
  const details = inspector && decisions.get(inspector);
  if (call.id !== 'context' || !details || details.owner !== viewer)
    return call;
  return {
    ...call,
    snapshotDetails: {
      memory: details.memory,
      outsideBaseList: details.excluded,
    },
  };
}
