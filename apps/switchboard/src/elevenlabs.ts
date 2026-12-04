const OUTBOUND_CALL_URL =
  'https://api.elevenlabs.io/v1/convai/sip-trunk/outbound-call';
const CALL_TIMEOUT_MS = 75_000;
const TIMEOUT_MS = 10_000;

export type OutboundCallFailure =
  | 'timeout'
  | 'network'
  | 'http-error'
  | 'bad-response';

export class OutboundCallError extends Error {
  readonly reason: OutboundCallFailure;
  readonly httpStatus?: number;

  constructor(reason: OutboundCallFailure, httpStatus?: number) {
    super(`elevenlabs outbound-call failed: ${reason}`);
    this.name = 'OutboundCallError';
    this.reason = reason;
    this.httpStatus = httpStatus;
  }
}

export interface PlaceCallOptions {
  readonly apiKey: string;
  readonly agentId: string;
  readonly agentPhoneNumberId: string;
  readonly toNumber: string;
  readonly dynamicVariables: Record<string, string>;
  readonly conversationConfigOverride?: Record<string, unknown>;
}

export interface OutboundCallResult {
  readonly conversationId: string;
  readonly sipCallId?: string;
}

interface OutboundCallResponse {
  success?: boolean;
  message?: string;
  conversation_id?: string;
  sip_call_id?: string;
}

export async function placeOutboundCall(
  opts: PlaceCallOptions,
): Promise<OutboundCallResult> {
  let res: Response;
  try {
    res = await fetch(OUTBOUND_CALL_URL, {
      method: 'POST',
      headers: {
        'xi-api-key': opts.apiKey,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        agent_id: opts.agentId,
        agent_phone_number_id: opts.agentPhoneNumberId,
        to_number: opts.toNumber.replace(/^\+/, ''),
        conversation_initiation_client_data: {
          dynamic_variables: opts.dynamicVariables,
          ...(opts.conversationConfigOverride && {
            conversation_config_override: opts.conversationConfigOverride,
          }),
        },
      }),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  } catch (cause) {
    const timedOut = cause instanceof Error && cause.name === 'TimeoutError';
    throw new OutboundCallError(timedOut ? 'timeout' : 'network');
  }
  if (!res.ok) throw new OutboundCallError('http-error', res.status);
  const body = (await res
    .json()
    .catch(() => null)) as OutboundCallResponse | null;
  if (!body?.success || !body.conversation_id) {
    throw new OutboundCallError('bad-response');
  }
  return { conversationId: body.conversation_id, sipCallId: body.sip_call_id };
}

const CONVERSATION_URL = 'https://api.elevenlabs.io/v1/convai/conversations';

export interface ConversationTurn {
  readonly role?: string;
  readonly message?: string | null;
  readonly time_in_call_secs?: number;
}

export interface Conversation {
  readonly status?: string;
  readonly transcript?: readonly ConversationTurn[];
  readonly metadata?: { readonly call_duration_secs?: number };
  readonly analysis?: {
    readonly evaluation_criteria_results?: Record<
      string,
      { readonly result?: string } | undefined
    >;
    readonly data_collection_results?: Record<
      string,
      { readonly value?: unknown } | undefined
    >;
  };
}

export async function fetchConversation(
  apiKey: string,
  conversationId: string,
): Promise<Conversation | null> {
  try {
    const res = await fetch(
      `${CONVERSATION_URL}/${encodeURIComponent(conversationId)}`,
      {
        headers: { 'xi-api-key': apiKey },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );
    if (!res.ok) return null;
    return (await res.json()) as Conversation;
  } catch {
    return null;
  }
}

const AGENTS_URL = 'https://api.elevenlabs.io/v1/convai/agents';

export async function fetchAgent(
  apiKey: string,
  agentId: string,
): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(`${AGENTS_URL}/${encodeURIComponent(agentId)}`, {
      headers: { 'xi-api-key': apiKey },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as unknown;
    return body && typeof body === 'object'
      ? (body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export async function patchAgent(
  apiKey: string,
  agentId: string,
  body: Record<string, unknown>,
): Promise<boolean> {
  try {
    const res = await fetch(`${AGENTS_URL}/${encodeURIComponent(agentId)}`, {
      method: 'PATCH',
      headers: {
        'xi-api-key': apiKey,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await res.text().catch(() => '');
    return res.ok;
  } catch {
    return false;
  }
}

const SIMULATE_TIMEOUT_MS = 240_000;

export interface SimulateOptions {
  readonly apiKey: string;
  readonly agentId: string;
  readonly dynamicVariables: Record<string, string>;
  readonly calleePrompt: string;
  readonly calleeFirstMessage: string;
  readonly turns: number;
}

interface SimulateResponse {
  simulated_conversation?: readonly ConversationTurn[];
}

export async function simulateConversation(
  opts: SimulateOptions,
): Promise<Conversation | null> {
  try {
    const res = await fetch(
      `https://api.elevenlabs.io/v1/convai/agents/${encodeURIComponent(opts.agentId)}/simulate-conversation`,
      {
        method: 'POST',
        headers: {
          'xi-api-key': opts.apiKey,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          simulation_specification: {
            simulated_user_config: {
              first_message: opts.calleeFirstMessage,
              language: 'en',
              prompt: { prompt: opts.calleePrompt },
            },
            dynamic_variables: opts.dynamicVariables,
          },
          new_turns_limit: opts.turns,
        }),
        signal: AbortSignal.timeout(SIMULATE_TIMEOUT_MS),
      },
    );
    if (!res.ok) return null;
    const body = (await res.json()) as SimulateResponse;
    if (!Array.isArray(body.simulated_conversation)) return null;
    return { status: 'done', transcript: body.simulated_conversation };
  } catch {
    return null;
  }
}
