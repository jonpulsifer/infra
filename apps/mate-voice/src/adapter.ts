import type {
  DiscordGatewayAdapterCreator,
  DiscordGatewayAdapterLibraryMethods,
} from '@discordjs/voice';
import type { Log } from './log.ts';

type Dispatch = Record<string, unknown>;

export interface RelayAdapter {
  readonly creator: DiscordGatewayAdapterCreator;
  onVoiceStateUpdate(data: Dispatch): void;
  onVoiceServerUpdate(data: Dispatch): void;
  readonly attached: boolean;
  destroy(): void;
}

export function relayAdapter(
  send: (payload: Dispatch) => boolean,
  log: Log,
): RelayAdapter {
  let methods: DiscordGatewayAdapterLibraryMethods | null = null;
  let stateDelivered = false;
  let heldServer: Dispatch | null = null;
  let relayed = 0;

  const adapter: RelayAdapter = {
    creator: (library) => {
      methods = library;
      stateDelivered = false;
      heldServer = null;
      return {
        sendPayload: (payload: Dispatch) => {
          relayed++;
          return send(payload);
        },
        destroy: () => {
          methods = null;
          heldServer = null;
        },
      };
    },
    onVoiceStateUpdate: (data) => {
      if (!methods) return;
      stateDelivered = true;
      methods.onVoiceStateUpdate(data as never);
      if (heldServer) {
        const server = heldServer;
        heldServer = null;
        methods.onVoiceServerUpdate(server as never);
        log.info('released the held voice server update');
      }
    },
    onVoiceServerUpdate: (data) => {
      if (!methods) return;
      if (!stateDelivered) {
        heldServer = data;
        return;
      }
      methods.onVoiceServerUpdate(data as never);
    },
    get attached() {
      return methods !== null;
    },
    destroy: () => {
      const library = methods;
      methods = null;
      heldServer = null;
      library?.destroy();
      log.info('gateway adapter destroyed', { relayed });
    },
  };
  return adapter;
}
