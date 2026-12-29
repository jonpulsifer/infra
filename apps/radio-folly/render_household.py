import sys
from pathlib import Path


def render(page):
    if 'const householdRadio' in page:
        raise ValueError('Household radio already installed')
    changes = [
        ('function title(', Path(__file__).with_name('household.js').read_text() + '\nfunction title('),
        ('music.src=(', 'music.src=householdRadio.url(n)||('),
        ('if(songs>=4)', 'if(songs>=householdRadio.interval)'),
        ('spots[spot++%spots.length]', 'householdRadio.spots[spot++%householdRadio.spots.length]'),
        ('\n}\nlet drag=', '\n householdRadio.display();\n}\nlet drag='),
    ]
    for before, after in changes:
        if page.count(before) != 1:
            raise ValueError(f'Expected one household player hook: {before!r}')
        page = page.replace(before, after)
    return page


if __name__ == '__main__':
    sys.stdout.write(render(sys.stdin.read()))
