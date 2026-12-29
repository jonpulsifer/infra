import subprocess
import unittest

from render_household import render


SYNTHETIC_JS = """
const assert = require('node:assert/strict');
const local = false;
const s = {station: 1, playing: true, voice: false};
const rotations = [['a'], ['b'], ['c']], cuts = [0, 1, 0], setIndex = -1;
const shows = [[0, 'First'], [1, 'Second'], [2, 'Third']];
const spots = ['stock'], day = [], titles = {}, links = {}, music = {};
let air = 'b', spot = 0;
const document = {createElement(tag) {
  return {tag, style: {}, children: [], append(child) { this.children.push(child); }};
}};
const nodes = Object.fromEntries(['main', '#play', '#lamp'].map(k => [k, document.createElement(k)]));
const $ = k => nodes[k];
const program = {
  version: 1, stations: [[], ['theme'], []], dayOnly: ['theme'],
  ads: ['promo'], links: {theme: 'intro'}, songsPerBreak: 3,
  ui: {headline: 'Today', accent: 'gold'},
  assets: [
    {id: 'theme', title: 'Theme', kind: 'music', sha256: 'a'.repeat(64)},
    {id: 'intro', title: 'Intro', kind: 'dj', sha256: 'b'.repeat(64)},
    {id: 'promo', title: 'Promo', kind: 'ad', sha256: 'c'.repeat(64)}
  ]
};
const fetch = async (url, options) => {
  assert.equal(url, '/api/radio/program.json');
  assert.deepEqual(options, {cache: 'no-store', redirect: 'error'});
  return {ok: true, json: async () => program};
};
function title(n) { return titles[n]; }
function play(n) { music.src=('stock/' + n); }
function next(songs) { if(songs>=4) return spots[spot++%spots.length]; }
function draw() {
  $('#lamp').textContent = s.voice ? 'Pip' : s.playing ? 'Music' : 'Off';
}
let drag=null;
"""


class HouseholdTest(unittest.TestCase):
    def run_player(self, synthetic_js, assertions):
        subprocess.run(['node', '-'], input=render(synthetic_js) + assertions,
                       text=True, check=True, timeout=10)

    def test_program_and_pip_precedence(self):
        self.run_player(SYNTHETIC_JS, """
setImmediate(() => {
  assert.deepEqual(rotations, [['a'], ['studio:theme', 'b'], ['c']]);
  assert.deepEqual(cuts, [0, 2, 0]);
  assert.equal(s.station, 1);
  assert.equal(air, 'b');
  assert.deepEqual(day, ['studio:theme']);
  assert.equal(title('studio:theme'), 'Theme');
  play('studio:theme');
  assert.equal(music.src, `/api/radio/${'a'.repeat(64)}.mp3`);
  play('b');
  assert.equal(music.src, 'stock/b');
  assert.equal(next(2), undefined);
  assert.equal(next(3), 'studio:promo');
  assert.equal(next(3), 'stock');
  const [heading, row] = $('main').children[0].children;
  assert.equal(heading.textContent, 'Today');
  assert.equal(row.textContent, 'Second · Theme (day)');
  assert.equal($('#play').style.backgroundColor, '#ffdf97');
  draw();
  assert.equal($('#lamp').textContent, 'Music');
  air = links['studio:theme'];
  assert.equal(air, 'studio:intro');
  draw();
  assert.equal($('#lamp').textContent, '● DJ LIVE');
  s.voice = true;
  draw();
  assert.equal($('#lamp').textContent, 'Pip');
  s.voice = s.playing = false;
  draw();
  assert.equal($('#lamp').textContent, 'Off');
});
""")

    def test_local_or_invalid_program_keeps_stock(self):
        for before, after in [('local = false', 'local = true'), ("kind: 'dj'", "kind: 'music'")]:
            with self.subTest(before=before):
                self.run_player(SYNTHETIC_JS.replace(before, after), """
setImmediate(() => {
  assert.deepEqual(rotations, [['a'], ['b'], ['c']]);
  assert.deepEqual($('main').children, []);
  assert.equal(next(3), undefined);
  assert.equal(next(4), 'stock');
});
""")

    def test_requires_unique_hooks_and_unmodified_page(self):
        with self.assertRaises(ValueError):
            render(render(SYNTHETIC_JS))
        for hook in ('function title(', 'music.src=(', 'if(songs>=4)',
                     'spots[spot++%spots.length]', '\n}\nlet drag='):
            for count in (0, 2):
                with self.subTest(hook=hook, count=count), self.assertRaises(ValueError):
                    render(SYNTHETIC_JS.replace(hook, hook * count))


if __name__ == '__main__':
    unittest.main()
