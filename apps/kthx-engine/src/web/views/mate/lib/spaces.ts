export const defaultSpaces = ['ops', 'household'];
export function spaceOptions(ids: readonly string[]) {
  return ids.map((value) => ({ value, label: `#${value}` }));
}
