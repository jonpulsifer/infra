import { defaults, keyFor, ledFrame, profile } from './deckhand.ts';

const initial = profile(defaults(), 25, 'cs2');
await Bun.write('dist/default.json', JSON.stringify(initial));
await Bun.write(
  'dist/expected.txt',
  ledFrame(
    initial.decks.Desktop.map((b) => keyFor(b, [])),
    initial.brightness,
  ),
);
