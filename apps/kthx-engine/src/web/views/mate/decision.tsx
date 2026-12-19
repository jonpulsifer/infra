import { Questionnaire as Q } from '@shadcn/react/questionnaire';
import {
  Confirmation,
  ConfirmationAction,
  ConfirmationActions,
  ConfirmationTitle,
} from '../../ui/ai-elements/confirmation.tsx';
import { buttonVariants } from '../../ui/button.tsx';

export function parseDecision(reply: string) {
  const paragraph =
    reply
      .trimEnd()
      .split(/\r?\n\r?\n/)
      .at(-1) ?? '';
  const [title, ...lines] = paragraph.split(/\r?\n/);
  const match = /^(Confirm|Question): (\S.*)$/.exec(title ?? '');
  if (
    !match ||
    (match[1] === 'Confirm' && lines.length) ||
    lines.some((line) => !/^- \S/.test(line))
  )
    return null;
  const choices = lines.map((line) => line.slice(2).trim());
  if (new Set(choices).size !== choices.length) return null;
  return {
    context: reply.trimEnd().slice(0, -paragraph.length).trimEnd(),
    confirm: match[1] === 'Confirm',
    question: match[2] ?? '',
    choices,
  };
}

export function Decision({
  decision,
  send,
}: {
  decision: NonNullable<ReturnType<typeof parseDecision>>;
  send: (text: string) => void;
}) {
  const { confirm, question, choices } = decision;
  if (confirm)
    return (
      <Confirmation>
        <ConfirmationTitle>{question}</ConfirmationTitle>
        <ConfirmationActions>
          <ConfirmationAction onClick={() => send(`No, decline: ${question}`)}>
            Decline
          </ConfirmationAction>
          <ConfirmationAction
            variant="default"
            onClick={() => send(`Yes, confirm: ${question}`)}
          >
            Confirm
          </ConfirmationAction>
        </ConfirmationActions>
      </Confirmation>
    );
  return (
    <Q.Root
      items={[
        {
          name: 'answer',
          required: true,
          choices: choices.map((value) => ({ value })),
        },
      ]}
      className="rounded-xl border p-4"
      onSubmit={(event) => {
        event.preventDefault();
        const answer = new FormData(event.currentTarget).get('answer');
        if (typeof answer === 'string' && answer.trim())
          send(`Answer: ${answer.trim()}`);
      }}
    >
      <Q.Item name="answer" required>
        <Q.Title className="mb-3 font-medium">{question}</Q.Title>
        {choices.length ? (
          <Q.Choices className="grid gap-2">
            {choices.map((choice) => (
              <Q.Choice
                key={choice}
                value={choice}
                className="flex cursor-pointer items-center gap-2 rounded-lg border p-3 hover:bg-muted has-checked:border-primary"
              >
                <Q.ChoiceInput />
                <Q.ChoiceLabel>{choice}</Q.ChoiceLabel>
              </Q.Choice>
            ))}
          </Q.Choices>
        ) : (
          <Q.Input
            aria-label={question}
            className="w-full rounded-md border bg-transparent p-2"
          />
        )}
      </Q.Item>
      <Q.Submit className={buttonVariants({ size: 'sm', className: 'mt-3' })}>
        Submit answer
      </Q.Submit>
    </Q.Root>
  );
}
