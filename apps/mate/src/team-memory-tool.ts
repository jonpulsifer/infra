import {
  ROOT_CONVERSATION_ID,
  type ToolRegistration,
} from '@earendil-works/pi-durable';
import { Type } from 'typebox';
import { SCOPED_MEMORY_MAX } from './scoped-memory.ts';

const parameters = Type.Object(
  {
    text: Type.String({
      maxLength: SCOPED_MEMORY_MAX,
      description:
        'The full proposed Team note. Keep unrelated facts. Use an empty note to propose removal.',
    }),
  },
  { additionalProperties: false },
);

export function teamMemoryTool(
  propose: (text: string) => Promise<boolean>,
): ToolRegistration<typeof parameters> {
  return {
    name: 'team_memory_propose',
    description:
      'Propose an edit to this Team’s shared facts for human review. Never include secrets or personal information. Only approval in Team Builder changes the note.',
    parameters,
    replay: 'unsafe',
    async execute({ text }, api) {
      const accepted =
        api.conversationId === ROOT_CONVERSATION_ID &&
        (await propose(text).catch(() => false));
      return {
        isError: !accepted,
        output: [
          {
            type: 'text',
            text: accepted
              ? 'Team memory proposal awaits human approval.'
              : 'Proposal unavailable. Check Team access and the latest note before proposing again.',
          },
        ],
      };
    },
  };
}
