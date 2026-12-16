"""Render a private Radio Folly page for release, leaving its media and controls intact."""

import sys
from pathlib import Path

LEGACY = 'setInterval(()=>{if(meter)meter.getByteFrequencyData(bars);'
START = '(function radioMeter() {'


def render(page):
    body, end, tail = page.rpartition('</script>')
    for marker, closing in ((START, '\n})();'), (LEGACY, '},66);')):
        before, found, old = body.partition('\n' + marker)
        meter, closed, extra = old.partition(closing)
        if not end or not found or not closed or extra.strip() or '</script>' in meter:
            continue
        if marker == LEGACY and '\n' in meter:
            continue
        before = before.replace('msg||s.error||desc;', 'msg||s.error||s.now_playing||desc;')
        return before + '\n' + Path(__file__).with_name('meter.js').read_text() + end + tail
    raise ValueError('Expected the final Radio Folly meter; check the page before release')


if __name__ == '__main__':
    sys.stdout.write(render(sys.stdin.read()))
