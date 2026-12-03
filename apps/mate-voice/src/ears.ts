import type { Readable } from 'node:stream';
import { EndBehaviorType } from '@discordjs/voice';
import type { Log } from './log.ts';

export interface Receiver {
  subscribe(
    userId: string,
    options?: { end: { behavior: EndBehaviorType.Manual } },
  ): Readable;
  speaking?: {
    on(event: 'start' | 'end', listener: (userId: string) => void): unknown;
  };
}

export interface EarsOptions {
  receiver: Receiver;
  ownerId: string;
  log: Log;
  resubscribeCap: number;
  onFrame(userId: string, opus: Buffer): void;
  onStall(): void;
}

interface Subscription {
  stream: Readable | null;
  resubscribes: number;
  frames: number;
}

export class Ears {
  frames = 0;
  otherFrames = 0;
  resubscribes = 0;
  private readonly streams = new Map<string, Subscription>();
  private listening = false;

  constructor(private readonly options: EarsOptions) {}

  get speakers(): number {
    return this.streams.size;
  }

  start(): void {
    if (this.listening) return;
    this.listening = true;
    this.subscribe(this.options.ownerId);
    this.options.receiver.speaking?.on('start', (userId) => {
      if (this.listening && !this.streams.has(userId)) this.subscribe(userId);
    });
  }

  stop(): void {
    this.listening = false;
    for (const [userId, subscription] of this.streams) {
      const { stream } = subscription;
      subscription.stream = null;
      this.streams.delete(userId);
      if (stream && !stream.destroyed) stream.destroy();
    }
  }

  private subscribe(userId: string): void {
    const { receiver, ownerId, log } = this.options;
    const owner = userId === ownerId;
    const subscription: Subscription = this.streams.get(userId) ?? {
      stream: null,
      resubscribes: 0,
      frames: 0,
    };
    this.streams.set(userId, subscription);
    const stream = receiver.subscribe(userId, {
      end: { behavior: EndBehaviorType.Manual },
    });
    subscription.stream = stream;
    stream.on('data', (opus: Buffer) => {
      subscription.frames++;
      if (owner) this.frames++;
      else this.otherFrames++;
      this.options.onFrame(userId, opus);
    });
    stream.on('error', (error: Error) => {
      log.warn('receive stream failed', { owner, error: error.message });
    });
    stream.once('close', () => {
      if (subscription.stream !== stream) return;
      subscription.stream = null;
      if (!this.listening) return;
      if (subscription.resubscribes >= this.options.resubscribeCap) {
        if (owner) {
          log.warn('owner receive stream ended past the cap', {
            resubscribes: subscription.resubscribes,
          });
          this.listening = false;
          this.options.onStall();
        } else {
          log.warn('a receive stream ended past the cap; not rebuilt', {
            resubscribes: subscription.resubscribes,
          });
          this.streams.delete(userId);
        }
        return;
      }
      subscription.resubscribes++;
      if (owner) this.resubscribes = subscription.resubscribes;
      log.info('receive stream ended; resubscribing', {
        owner,
        resubscribes: subscription.resubscribes,
      });
      this.subscribe(userId);
    });
  }
}
