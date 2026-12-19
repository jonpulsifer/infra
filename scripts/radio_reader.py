"""Owner-only bootstrap. Neither child output nor exception details are safe to log."""
import json
import os
import re
import secrets
import shlex
import subprocess
import sys

TITLE = 'radiopi0 radio reader'
MARK = 'Radio Folly: radiopi0 /etc/radio-folly/reader'
REMOTE = r'''
import grp, os, pwd, re, socket, stat, sys, tempfile

def require(ok):
    if not ok:
        sys.exit(1)

require(socket.gethostname().split('.')[0] == 'radiopi0' and os.geteuid() == 0)
name = 'radio-content'
user = pwd.getpwnam(name)
group = grp.getgrnam(name)
gid = group.gr_gid
require(gid and user.pw_uid and user.pw_gid == gid)
require(user.pw_shell in ('/usr/sbin/nologin', '/sbin/nologin', '/bin/false'))
require(set(os.getgrouplist(name, gid)) == {gid} and set(group.gr_mem) <= {name})
require(all(p.pw_name == name or p.pw_gid != gid for p in pwd.getpwall()))

def check(path, mode):
    s = os.lstat(path)
    require((s.st_uid, s.st_gid, s.st_mode) == (0, gid, mode))
    if stat.S_ISREG(mode):
        require(s.st_nlink == 1 and s.st_size == 64)

os.umask(0o077)
directory = '/etc/radio-folly'
path = directory + '/reader'
if not os.path.lexists(directory):
    os.mkdir(directory)
    os.chown(directory, 0, gid)
    os.chmod(directory, 0o750)
check(directory, stat.S_IFDIR | 0o750)
exists = os.path.lexists(path)
if exists:
    check(path, stat.S_IFREG | 0o640)
if sys.argv[1] == 'probe':
    print('present' if exists else 'absent')
    sys.exit()
token = sys.stdin.buffer.read(65)
require(re.fullmatch(b'[0-9a-f]{64}', token))
if not exists:
    with tempfile.NamedTemporaryFile(dir=directory) as f:
        f.write(token)
        f.flush()
        os.fchown(f.fileno(), 0, gid)
        os.fchmod(f.fileno(), 0o640)
        os.fsync(f.fileno())
        os.link(f.name, path)
check(path, stat.S_IFREG | 0o640)
with open(path, 'rb') as f:
    require(f.read(65) == token)
print('verified')
'''


def run(argv, data=b''):
    return subprocess.run(argv, input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          check=True, timeout=90).stdout


def pi(action, data=b''):
    ssh = ['ssh', '-T', '-oBatchMode=yes', '-oStrictHostKeyChecking=yes',
           '-oControlPath=none', '-oForwardAgent=no', '-oClearAllForwardings=yes']
    proxy = ' '.join(ssh + ['-W', '%h:%p', 'capsule.lolwtf.ca'])
    return run(ssh + ['-oProxyCommand=' + proxy, 'pi@radiopi0.lolwtf.ca',
                      'sudo -n /usr/bin/python3 -I -c ' + shlex.quote(REMOTE) + ' ' + action], data)


def op(*args, data=b''):
    return json.loads(run(['op', 'item', *args, '--vault', 'homelab', '--format=json'], data))


def lookup():
    items = op('list')
    if not isinstance(items, list):
        raise ValueError
    matches = [i for i in items if i['title'].casefold() == TITLE]
    if not matches:
        return None
    item, = matches
    if item['title'] != TITLE or not re.fullmatch('[a-z0-9]{26}', item['id']):
        raise ValueError
    return item['id']


def bootstrap():
    if len(sys.argv) != 1 or any(k.startswith(('OP_CONNECT_', 'OP_SERVICE_ACCOUNT', 'OP_DEBUG')) for k in os.environ):
        sys.exit('Use a signed-in owner workstation without automation credentials or debug mode.')
    stage = 'Pi identity, sudo and account preflight'
    try:
        state = pi('probe')
        if state not in (b'present\n', b'absent\n'):
            raise ValueError
        stage = 'homelab lookup'
        key = lookup()
        generated = None
        if not key:
            if state != b'absent\n':
                sys.exit('Pi reader exists without escrow; reconcile manually.')
            stage = 'escrow creation and unique item check'
            generated = secrets.token_hex(32)
            template = dict(title=TITLE, category='PASSWORD', fields=[
                dict(id='password', label='password', type='CONCEALED', purpose='PASSWORD', value=generated),
                dict(id='notesPlain', type='STRING', purpose='NOTES', value=MARK)])
            created = op('create', '-', data=json.dumps(template).encode())
            key = lookup()
            if not key or key != created['id']:
                raise ValueError
        stage = 'escrow identity and readback'
        item = op('get', key, '--reveal')
        if (item['id'], item['title'], item['category']) != (key, TITLE, 'PASSWORD'):
            raise ValueError
        field, = [f for f in item['fields'] if f.get('label') == 'password']
        note, = [f for f in item['fields'] if f['id'] == 'notesPlain']
        token = field['value']
        if (note['value'] != MARK or field['id'] != 'password' or field['type'] != 'CONCEALED'
                or not re.fullmatch('[0-9a-f]{64}', token) or generated and token != generated):
            raise ValueError
        stage = 'Pi delivery or comparison'
        if pi('install', token.encode('ascii')) != b'verified\n':
            raise ValueError
    except Exception:
        sys.exit('Stopped at ' + stage + '. Check state before retry; never replace an existing reader.')
    print('Reader verified on radiopi0. Enable the verifier separately through Git.')


if __name__ == '__main__':
    bootstrap()
