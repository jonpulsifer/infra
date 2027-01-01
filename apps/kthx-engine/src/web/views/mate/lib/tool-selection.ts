export const publishTool = 'radio_publish';

export function inheritedTools(offered: readonly string[]) {
  return offered.filter((name) => name !== publishTool);
}

export function publicationChoice(
  configured: boolean | undefined,
  tier: 'owner' | 'member',
  scoped: boolean,
  selected: readonly string[],
) {
  // Only the installation owner receives this catalogue field.
  if (configured === undefined || (!scoped && tier !== 'owner')) return;
  return {
    name: publishTool,
    disabled:
      !selected.includes(publishTool) &&
      (!configured || selected.includes('radio_folly')),
  };
}

export function toggleTool(
  selected: readonly string[],
  name: string,
  checked: boolean,
) {
  return checked
    ? [...selected, name]
    : selected.filter((item) => item !== name);
}
