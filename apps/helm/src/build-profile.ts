import { defaults, keyFor, ledFrame, profile } from './deckhand.ts';
import base from './default.json';

const initial = profile(defaults(), base.brightness, base.games.join(','));
await Bun.write('dist/default.json', JSON.stringify(initial));
await Bun.write(
  'dist/expected.txt',
  ledFrame(
    initial.decks.Desktop.map((b) => keyFor(b, [])),
    initial.brightness,
  ),
);
