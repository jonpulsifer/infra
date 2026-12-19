import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import radio_reader as reader


class Bootstrap(unittest.TestCase):
    def setUp(self):
        self.items = []
        self.file = b''
        self.fail = False
        self.output = io.StringIO()

    def fake(self, argv, data=b''):
        self.assertNotIn(data.decode() if data else 'never-in-command', ' '.join(argv))
        if argv[0] == 'ssh':
            self.assertIn('-oStrictHostKeyChecking=yes', argv)
            self.assertEqual(argv[-2], 'pi@radiopi0.lolwtf.ca')
            if argv[-1].endswith(' probe'):
                return b'present\n' if self.file else b'absent\n'
            if self.fail or self.file and self.file != data:
                raise ValueError(data)
            self.file = data
            return b'verified\n'
        self.assertEqual(argv[:2], ['op', 'item'])
        self.assertIn('homelab', argv)
        if argv[2] == 'list':
            return json.dumps(self.items).encode()
        if argv[2] == 'create':
            self.items.append(dict(json.loads(data), id='a'*26))
        else:
            self.assertEqual(argv[2], 'get')
        return json.dumps(self.items[0]).encode()

    def invoke(self):
        with patch.dict(os.environ, {}, clear=True), patch('sys.argv', ['bootstrap']), \
                patch.object(reader, 'run', self.fake), redirect_stdout(self.output):
            reader.bootstrap()

    def test_retry(self):
        self.fail = True
        with self.assertRaises(SystemExit) as failure:
            self.invoke()
        self.fail = False
        self.invoke()
        self.invoke()
        self.assertEqual(len(self.items), 1)
        self.assertRegex(self.file, b'^[a-f0-9]{64}$')
        self.assertEqual(self.file.decode(), self.items[0]['fields'][0]['value'])
        self.assertNotIn(self.file.decode(), str(failure.exception) + self.output.getvalue())

    def test_conflicts(self):
        self.file = b'unknown'
        with self.assertRaises(SystemExit):
            self.invoke()
        self.assertFalse(self.items)
        self.file = b''
        self.invoke()
        self.file = b'different'
        with self.assertRaises(SystemExit):
            self.invoke()
        self.assertEqual(self.file, b'different')
        self.file = b''
        self.items *= 2
        with self.assertRaises(SystemExit):
            self.invoke()
        self.items.pop()['fields'][1]['value'] = 'foreign'
        with self.assertRaises(SystemExit):
            self.invoke()
        self.assertFalse(self.file)

    def test_installer(self):
        with tempfile.TemporaryDirectory() as root:
            directory = Path(root, 'test')
            path = directory / 'reader'
            code = reader.REMOTE.replace('/etc/radio-folly', str(directory))
            user = SimpleNamespace(pw_uid=1, pw_gid=1, pw_name='radio-content', pw_shell='/bin/false')
            group = SimpleNamespace(gr_gid=1, gr_mem=[])
            lstat = os.lstat

            def metadata(p):
                s = lstat(p)
                return SimpleNamespace(st_uid=0, st_gid=1, st_mode=s.st_mode,
                                       st_size=s.st_size, st_nlink=s.st_nlink)

            def install(token):
                with patch('socket.gethostname', return_value='radiopi0'), patch('os.geteuid', return_value=0), \
                        patch('pwd.getpwnam', return_value=user), patch('grp.getgrnam', return_value=group), \
                        patch('os.getgrouplist', return_value=[1]), patch('pwd.getpwall', return_value=[user]), \
                        patch('os.chown'), patch('os.fchown'), patch('os.lstat', metadata), patch('os.umask'), \
                        patch('sys.argv', ['', 'install']), patch('sys.stdin', SimpleNamespace(buffer=io.BytesIO(token))), \
                        redirect_stdout(self.output):
                    exec(code, {})

            install(b'a'*64)
            install(b'a'*64)
            with self.assertRaises(SystemExit):
                install(b'b'*64)
            self.assertEqual(path.read_bytes(), b'a'*64)
            path.unlink()
            path.symlink_to(directory / 'absent')
            with self.assertRaises(SystemExit):
                install(b'a'*64)


if __name__ == '__main__':
    unittest.main()
