import { act } from 'react';
import type { FakeNode } from './dom.ts';

function all(node: FakeNode): FakeNode[] {
  return [node, ...node.childNodes.flatMap(all)];
}

function reactProps(node: FakeNode): Record<string, (event: unknown) => void> {
  const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'))!;
  return Reflect.get(node, key);
}

export async function chooseMenuOption(
  trigger: FakeNode,
  body: FakeNode,
  label: string,
) {
  await act(async () =>
    reactProps(trigger).onPointerDown?.({
      button: 0,
      ctrlKey: false,
      pointerType: 'mouse',
      preventDefault() {},
    }),
  );
  const item = all(body).find(
    (n) =>
      /^menuitem(?:radio)?$/.test(n.getAttribute('role') ?? '') &&
      n.textContent === label,
  );
  if (!item) throw new Error(`No menu item named ${label}`);
  await act(async () =>
    reactProps(item).onClick?.({ currentTarget: item, preventDefault() {} }),
  );
}
