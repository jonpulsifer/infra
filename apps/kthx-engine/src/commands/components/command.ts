import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { components } from '../../db/schema.ts';
import { targetRowLabel } from '../../domain/target.ts';
import { type Command, failed, ok } from '../types.ts';

export const argv = z.array(z.string().min(1)).min(1);

export const setComponentCommandInput = z
  .object({
    componentId: z.uuid(),
    command: argv.nullable(),
    args: argv.nullable(),
  })
  .strict();

export type SetComponentCommandInput = z.infer<typeof setComponentCommandInput>;

export interface SetComponentCommandResult {
  readonly componentId: string;
  readonly command: readonly string[] | null;
  readonly args: readonly string[] | null;
  readonly pendingRelease: readonly string[];
}

export const setComponentCommand: Command<
  SetComponentCommandInput,
  SetComponentCommandResult
> = async (input, context) => {
  const [row] = await context.db
    .update(components)
    .set({
      command: input.command,
      args: input.args,
      updatedAt: context.clock.now(),
    })
    .where(eq(components.id, input.componentId))
    .returning();
  if (row === undefined) {
    return failed(
      'NOT_FOUND',
      `there is no Component with id ${input.componentId}`,
    );
  }

  const placed = await context.db.query.componentTargetDesired.findMany({
    where: (desired, { eq }) => eq(desired.componentId, row.id),
    with: {
      target: {
        columns: { adapter: true },
        with: { vessel: { columns: { name: true } } },
      },
      desiredDeploy: { columns: { desired: true } },
    },
  });

  return ok({
    componentId: row.id,
    command: row.command,
    args: row.args,
    pendingRelease: placed
      .filter(
        ({ desiredDeploy }) =>
          desiredDeploy !== null &&
          (!sameArgv(desiredDeploy.desired.command, input.command) ||
            !sameArgv(desiredDeploy.desired.args, input.args)),
      )
      .map(({ target }) => targetRowLabel(target))
      .sort(),
  });
};

function sameArgv(
  pinned: readonly string[] | undefined,
  asked: readonly string[] | null,
): boolean {
  return JSON.stringify(pinned ?? null) === JSON.stringify(asked);
}
