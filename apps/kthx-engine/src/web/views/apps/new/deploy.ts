import type {
  ClientResult,
  OutputOf,
  TransportFailure,
} from '../../../client.ts';

type Completion = OutputOf<'completeCreationDraft'>;

export const UNSAVED_TITLE = 'Nothing was created — this draft is not saved';

export const LOST_TITLE = 'kthx did not hear back';

export type DeployOutcome =
  | {
      readonly act: 'unsaved';
      readonly failure: TransportFailure;
      readonly title: string;
    }
  | { readonly act: 'stale' }
  | { readonly act: 'refused'; readonly failure: TransportFailure }
  | {
      readonly act: 'lost';
      readonly failure: TransportFailure;
      readonly title: string;
    }
  | { readonly act: 'completed'; readonly result: Completion };

export async function deployDraft(steps: {
  flush(): Promise<void>;
  unsaved(): TransportFailure | null;
  complete(): Promise<ClientResult<Completion>>;
}): Promise<DeployOutcome> {
  await steps.flush();
  const failure = steps.unsaved();
  if (failure !== null) {
    return { act: 'unsaved', failure, title: UNSAVED_TITLE };
  }
  let result: ClientResult<Completion>;
  try {
    result = await steps.complete();
  } catch (cause) {
    return {
      act: 'lost',
      failure: {
        code: 'INTERNAL',
        message: `${cause instanceof Error ? cause.message : 'the request did not complete'} — nothing here knows whether the App was created. Check Apps before pressing Deploy again.`,
      },
      title: LOST_TITLE,
    };
  }
  if (result.ok) return { act: 'completed', result: result.value };
  return result.failure.code === 'STALE_EDIT'
    ? { act: 'stale' }
    : { act: 'refused', failure: result.failure };
}
