"""Regression probes for the UI runner; no production node or credentials."""
import ast
import http.client
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import types
import unittest
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPTS))


def load_runner(root):
    path = SCRIPTS / 'ui-e2e/runner.py'
    tree = ast.parse(path.read_text())
    # Load plumbing without running the real window scenario.
    cut = next(i for i, n in enumerate(tree.body) if isinstance(n, ast.FunctionDef) and n.name == 'interrupted')
    module = types.ModuleType('ui_runner_test')
    module.__file__ = str(path)
    with patch.object(sys, 'argv', [str(path), str(root), str(SCRIPTS.parent), '/fake/konsensus']):
        exec(compile(ast.Module(body=tree.body[:cut], type_ignores=[]), str(path), 'exec'), module.__dict__)
    return module



def process_inspection_denied():
    """True only if this environment refuses process inspection itself (EPERM).

    Probed on a throwaway child of our own, in its own session, before any code
    under test runs: signal 0 to its process group, then ps on its pid. Nothing
    from the code under test can turn into a skip this way.
    """
    import errno
    try:
        child = subprocess.Popen(['/bin/sleep', '5'], start_new_session=True,
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except PermissionError as error:
        if error.errno == errno.EPERM:
            return True
        raise
    try:
        os.killpg(child.pid, 0)
        subprocess.run(['/bin/ps', '-p', str(child.pid), '-o', 'pid='], capture_output=True, check=False)
        return False
    except PermissionError as error:
        if error.errno == errno.EPERM:
            return True
        raise
    finally:
        child.kill()
        child.wait()


def skip_if_process_inspection_denied(test):
    """Skip, never pass, where the probe above is refused; otherwise run the test
    as it is, so an EPERM from the code under test still fails it."""
    import functools

    @functools.wraps(test)
    def run(self, *args, **kwargs):
        if process_inspection_denied():
            self.skipTest('process inspection denied by sandbox (probe: EPERM)')
        return test(self, *args, **kwargs)
    return run


class UiHarnessTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.r = load_runner(self.root)

    def test_fixture_ceiling_covers_both_first_contact_charges(self):
        import tomllib
        self.r.ROOTS = {'a': self.root / 'a', 'b': self.root / 'b'}
        for root in self.r.ROOTS.values(): root.mkdir()
        self.r.ids = {'a': 'a' * 64, 'b': 'b' * 64}
        self.r.ports = {'a': [3141, 5001], 'b': [5002, 5003]}
        self.r.secrets = {'a': 'synthetic-a-secret', 'b': 'synthetic-b-secret'}
        self.r.config('a')
        self.r.config('b')
        a = tomllib.loads((self.r.ROOTS['a'] / 'konsensus.toml').read_text())
        b = tomllib.loads((self.r.ROOTS['b'] / 'konsensus.toml').read_text())
        # Current main uses A's own price as its unknown-peer aggregate ceiling.
        self.assertGreaterEqual(a['pricing']['chat_msat'], 2 * b['pricing']['chat_msat'])


    def test_contact_owner_fixture_runs_cli_at_node_without_an_owner_token(self):
        command = "konsensus approve first-contact --client 'c1'"
        result = types.SimpleNamespace(returncode=0, stdout='approved', stderr='')
        with patch.object(self.r, 'jwt', side_effect=AssertionError('no owner token needed')), patch.object(subprocess, 'run', return_value=result) as run:
            self.r.owner_first_contact(command)
        args, kwargs = run.call_args
        self.assertEqual(args[0][-3:], ['/bin/sh', '-c', command])
        self.assertEqual(kwargs['cwd'], self.r.ROOTS['a'])
        self.assertEqual(kwargs['env']['PATH'].split(os.pathsep)[0], str(Path(self.r.BIN).parent))
        self.assertNotIn('BITSOV_OWNER_TOKEN', kwargs['env'])
        recorded = json.loads((self.root / 'owner-first-contact-fixture.json').read_text())
        self.assertEqual(recorded['command'], command)
        self.assertEqual(recorded['exit_code'], 0)

    def test_pair_token_response_is_returned_but_never_persisted(self):
        token = 'synthetic-opaque-paired-token'
        class Connection:
            def __init__(self, *a, **kw): pass
            def request(self, *a): pass
            def getresponse(self): return types.SimpleNamespace(status=200, read=lambda: json.dumps({'token': token}).encode())
            def close(self): pass
        self.r.ports['a'] = [3141]
        with patch.object(http.client, 'HTTPConnection', Connection):
            self.assertEqual(self.r.api('a', 'POST', '/pair/token', anonymous=True)[1]['token'], token)
        self.assertNotIn(token, (self.root / 'node-http.jsonl').read_text())

    def test_token_challenge_is_asked_with_a_fresh_proof_that_is_never_persisted(self):
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
        key = Ed25519PrivateKey.generate()
        sent = []
        class Connection:
            def __init__(self, *a, **kw): pass
            def request(self, method, path, body, headers): sent.append((method, path, dict(headers)))
            def getresponse(self):
                method, path, _ = sent[-1]
                body = {'challenge': 'bitsov-pair-token-v1:c'} if method == 'GET' else {'token': 't'}
                return types.SimpleNamespace(status=200, read=lambda: json.dumps(body).encode())
            def close(self): pass
        self.r.ports['a'] = [40001]
        self.r.readers['a'] = (key, 'client-1', None)
        before = int(time.time())
        with patch.object(http.client, 'HTTPConnection', Connection):
            self.assertEqual(self.r.refresh_reader('a'), 't')
        method, path, headers = sent[0]
        self.assertEqual((method, path), ('GET', '/api/v1/pair/challenge?client_id=client-1'))
        scheme, _, value = headers['Authorization'].partition(' ')
        self.assertEqual(scheme, 'PairChallenge')
        stamp, signature = value.split(':')
        self.assertLessEqual(abs(int(stamp) - before), 5)
        key.public_key().verify(bytes.fromhex(signature), f'bitsov-pair-challenge-v1:client-1:{stamp}'.encode())
        self.assertNotIn(signature, (self.root / 'node-http.jsonl').read_text())

    def test_pairing_signatures_in_request_bodies_are_never_persisted(self):
        signature = 'ab' * 64
        class Connection:
            def __init__(self, *a, **kw): pass
            def request(self, *a): pass
            def getresponse(self): return types.SimpleNamespace(status=200, read=lambda: json.dumps({'client_id': 'c'}).encode())
            def close(self): pass
        self.r.ports['a'] = [40001]
        with patch.object(http.client, 'HTTPConnection', Connection):
            self.r.api('a', 'POST', '/pair/confirm', {'pair_id': 'p', 'signature': signature}, anonymous=True)
        self.assertNotIn(signature, (self.root / 'node-http.jsonl').read_text())

    def test_split_console_grant_stays_in_memory_and_pair_code_is_redacted(self):
        code = 'ab' * 32
        phrase = 'GRANT spend TO op-test CODE ' + code
        source = 'import os,time; os.write(1,b"GRANT spend TO op-test CODE "); time.sleep(.05); os.write(1,' + repr((code + '\nbitsov pairing code for "test": ABCD-1234\n').encode()) + ')'
        proc = self.r.in_pty('app', [sys.executable, '-c', source], self.root, os.environ.copy())
        proc.wait(timeout=5)
        time.sleep(.2)
        self.assertEqual(self.r.node_a_owner_phrase('op-test', seconds=.2), phrase)
        output = (self.root / 'app.log').read_text()
        self.assertNotIn(code, output)
        self.assertNotIn('ABCD-1234', output)

    def test_ui_and_snapshot_are_sanitized(self):
        secret = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.signature'
        class Connection:
            def __init__(self, *a, **kw): pass
            def request(self, *a): pass
            def getresponse(self): return types.SimpleNamespace(read=lambda: json.dumps({'ok': True, 'value': {'html': '<p>' + secret + '</p>', 'width': 800, 'height': 600, 'scheme': 'dark'}}).encode())
            def close(self): pass
        self.r.SHOTS.mkdir()
        with patch.object(http.client, 'HTTPConnection', Connection):
            self.r.snapshot('test')
        self.assertNotIn(secret, ''.join(p.read_text() for p in self.root.rglob('*') if p.is_file()))

    def test_preflight_refusal_does_not_signal_any_process(self):
        tree = ast.parse((SCRIPTS / 'ui-e2e/runner.py').read_text())
        main_try = next((n for n in tree.body if isinstance(n, ast.Try)), None)
        calls = []
        self.r.ROOTS = {'a': self.root}
        self.r.__dict__['exit_code'] = 1
        self.r.__dict__['interrupted'] = lambda *a: None
        with patch.object(subprocess, 'run', side_effect=lambda argv, **kw: calls.append(argv)), patch.object(os, 'killpg', side_effect=lambda *a: calls.append(a)), patch.object(self.r.signal, 'signal'):
            if main_try:
                exec(compile(ast.Module(body=[main_try], type_ignores=[]), '<main>', 'exec'), self.r.__dict__)
            else:
                # Refactored main is import safe.
                ns = self.r.__dict__
                for n in tree.body:
                    if isinstance(n, ast.FunctionDef) and n.name in ('interrupted', 'main'):
                        exec(compile(ast.Module(body=[n], type_ignores=[]), '<main>', 'exec'), ns)
                self.r.main()
        self.assertEqual(calls, [])

    @skip_if_process_inspection_denied
    def test_stop_reaps_children_when_launcher_already_exited(self):
        import signal
        child_file = self.root / 'child.pid'
        source = ('import subprocess,signal; from pathlib import Path; '
                  'signal.signal(signal.SIGHUP, signal.SIG_IGN); '
                  'p=subprocess.Popen(["/bin/sleep","60"]); '
                  f'Path({str(child_file)!r}).write_text(str(p.pid))')
        proc = self.r.in_pty('app', [sys.executable, '-c', source], self.root, os.environ.copy())
        proc.wait(timeout=5)
        child = int(child_file.read_text())
        def running():
            state = subprocess.run(['/bin/ps', '-p', str(child), '-o', 'stat='], capture_output=True, text=True)
            return state.returncode == 0 and 'Z' not in state.stdout
        try:
            self.assertTrue(running())
            self.r.stop('app', grace=.2)
            self.assertFalse(running(), 'owned grandchild survived its launcher')
        finally:
            if running(): os.kill(child, signal.SIGKILL)

    @skip_if_process_inspection_denied
    def test_capture_write_failure_still_leaves_owned_child_stoppable(self):
        from unittest.mock import Mock
        self.r.evidence.write = Mock(side_effect=OSError('synthetic disk failure'))
        with self.assertRaises(OSError):
            self.r.in_pty('app', ['/bin/sleep', '60'], self.root, os.environ.copy())
        proc = self.r.procs['app']
        try:
            self.assertEqual(os.getpgid(proc.pid), proc.pid)
        finally:
            self.r.evidence.write = lambda *a, **kw: None
            self.r.stop('app', grace=.2)


    def test_sanitized_multiline_command_evidence_passes_final_scan(self):
        output = types.SimpleNamespace(returncode=0, stdout='Initialized\nMnemonic: /private/runtime/mnemonic.txt\nDone\n')
        with patch.object(subprocess, 'run', return_value=output):
            self.r.run('synthetic-init')
        self.assertTrue(self.r.evidence.scan())


    def test_failed_pid_inspection_of_live_node_latches_guard_failure(self):
        failed = types.SimpleNamespace(returncode=1, stdout='', stderr='inspection unavailable')
        with patch.object(subprocess, 'run', return_value=failed), patch.object(os, 'kill', return_value=None):
            with self.assertRaisesRegex(RuntimeError, 'inspect'):
                self.r.OwnedNode(123)
        self.assertTrue(self.r.network_guard.failures)

    def test_final_scan_rejects_unredacted_text_and_media_credentials(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location('ui_scan_test', SCRIPTS / 'ui-e2e/scan.py')
        scanner = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(scanner)
        (self.root / 'leaked.json').write_text(json.dumps({'token': 'synthetic-opaque-secret'}))
        (self.root / 'bad.png').write_bytes(b'\x89PNG\r\n\x1a\nBearer synthetic-secret')
        self.assertFalse(scanner.scan(self.root))
        self.assertFalse((self.root / 'leaked.json').exists())
        self.assertFalse((self.root / 'bad.png').exists())

    def test_final_scan_refuses_symlink_root_without_touching_target(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location('ui_scan_test', SCRIPTS / 'ui-e2e/scan.py')
        scanner = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(scanner)
        target = self.root / 'target'
        target.mkdir()
        media = target / 'keep.png'
        media.write_bytes(b'\x89PNG\r\n\x1a\n\x00\xff')
        link = self.root / 'link'
        link.symlink_to(target, target_is_directory=True)
        self.assertFalse(scanner.scan(link))
        self.assertTrue(media.exists())


    def test_final_scan_preserves_clean_offline_media_and_rejects_unknown_binary(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location('ui_scan_test', SCRIPTS / 'ui-e2e/scan.py')
        scanner = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(scanner)
        png = b'\x89PNG\r\n\x1a\n\x00\xff'
        (self.root / 'safe.png').write_bytes(png)
        self.assertTrue(scanner.scan(self.root))
        self.assertEqual((self.root / 'safe.png').read_bytes(), png)
        (self.root / 'unknown.bin').write_bytes(b'\xff\x00')
        self.assertFalse(scanner.scan(self.root))
        self.assertFalse((self.root / 'unknown.bin').exists())


    def test_mock_funding_accepts_explanation_without_a_qr(self):
        tree = ast.parse((SCRIPTS.parent / 'tests/e2e/two_node_spec.py').read_text())
        branch = next(n for n in ast.walk(tree) if isinstance(n, ast.If) and ast.unparse(n.test) == 'not qr and status != 200')
        self.r.ui_try = lambda *a, **kw: 'Funding address requires an embedded LDK backend'
        with self.r.Step(1, 'mock funding') as step:
            exec(compile(ast.Module(body=[branch], type_ignores=[]), '<funding>', 'exec'), {
                'r': self.r, 's': step, 'qr': False, 'status': 400,
                'mock_addr': {'error': 'Funding address requires an embedded LDK backend'},
                'shown': 'Funding address requires an embedded LDK backend'})
        self.assertEqual(step.row['status'], 'PASS')

    def test_node_b_launch_and_stop_are_observed_by_guard(self):
        from unittest.mock import Mock
        process = Mock(pid=123, poll=lambda: None)
        self.r.in_pty = lambda *a, **kw: process
        self.r.config = lambda *a: None
        self.r.api = lambda *a: (200, {})
        listing = 'COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME\nkonsensus 123 u 1u IPv4 d 0t0 TCP 192.168.1.2:3141 (LISTEN)\n'
        with patch.object(subprocess, 'run', return_value=types.SimpleNamespace(returncode=0, stdout=listing, stderr='')):
            with self.assertRaisesRegex(AssertionError, 'node socket guard'):
                self.r.start_b()
        self.r.network_guard.close()
        self.assertTrue(self.r.network_guard.failures)



def load_phone():
    import importlib.util
    spec = importlib.util.spec_from_file_location('real_ui_phone', SCRIPTS / 'real-ui-e2e/phone.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class PhoneModeTests(unittest.TestCase):
    """REAL_UI_PHONE=1: node A for a phone app. Off by default; never on 3141/3242/1420."""

    def setUp(self):
        self.p = load_phone()
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)

    def test_only_the_exact_value_one_turns_it_on(self):
        for value in (None, '', '0', 'true', 'yes', ' 1'):
            self.assertFalse(self.p.enabled({} if value is None else {'REAL_UI_PHONE': value}))
        self.assertTrue(self.p.enabled({'REAL_UI_PHONE': '1'}))

    def test_reserved_loopback_ports_are_refused(self):
        for port in (3141, 3242, 1420):
            with self.assertRaises(RuntimeError):
                self.p.check_ports([50001, port])
            with self.assertRaises(RuntimeError):
                self.p.with_remote_access('tier = "light"\n', port)
        self.assertEqual(self.p.check_ports([50001, 50002]), [50001, 50002])

    def test_remote_access_is_one_loopback_table_and_nothing_else_changes(self):
        config = 'tier = "light"\n[api]\nlisten_addr = "127.0.0.1:50000"\n'
        out = self.p.with_remote_access(config, 50123)
        self.assertTrue(out.startswith(config.rstrip('\n')))
        self.assertEqual(out[len(config.rstrip('\n')):],
                         '\n\n[remote_access]\nlisten_addr = "127.0.0.1:50123"\nmdns = false\n')
        with self.assertRaises(RuntimeError):
            self.p.with_remote_access(out, 50124)

    # Placeholder LAN addresses (never a real network's). LISTEN is this Mac's
    # interface with its real prefix; lan_access() hands back the address alone.
    LISTEN, PEER = '10.0.0.5/24', '10.0.0.9'
    LISTEN_IP = '10.0.0.5'

    def test_lan_access_is_off_unless_both_addresses_and_phone_mode(self):
        self.assertIsNone(self.p.lan_access({}))
        self.assertIsNone(self.p.lan_access({'REAL_UI_PHONE': '1'}))
        both = {'REAL_UI_PHONE_LISTEN': self.LISTEN, 'REAL_UI_PHONE_PEER': self.PEER}
        with self.assertRaises(RuntimeError):
            self.p.lan_access(both)  # not in phone mode
        for one in ({'REAL_UI_PHONE_LISTEN': self.LISTEN}, {'REAL_UI_PHONE_PEER': self.PEER}):
            with self.assertRaises(RuntimeError):
                self.p.lan_access({'REAL_UI_PHONE': '1', **one})
        self.assertEqual(self.p.lan_access({'REAL_UI_PHONE': '1', **both}), (self.LISTEN_IP, self.PEER))
        with self.assertRaises(RuntimeError):
            self.p.lan_access({'REAL_UI_PHONE': '1', 'REAL_UI_PHONE_LISTEN': self.LISTEN,
                               'REAL_UI_PHONE_PEER': self.LISTEN_IP})

    def lan(self, listen, peer):
        return self.p.lan_access({'REAL_UI_PHONE': '1', 'REAL_UI_PHONE_LISTEN': listen,
                                  'REAL_UI_PHONE_PEER': peer})

    def test_lan_network_and_broadcast_follow_the_real_prefix(self):
        # On a /22, x.x.0.255 and x.x.1.0 are ordinary hosts: a /24 guess would refuse them.
        for listen, peer in (('10.8.0.255/22', '10.8.1.0'), ('10.4.1.0/22', '10.4.0.255'),
                             ('172.16.5.10/16', '172.16.9.255'), ('10.0.0.4/31', '10.0.0.5')):
            with self.subTest(listen=listen, peer=peer):
                self.assertEqual(self.lan(listen, peer), (listen.split('/')[0], peer))
        for listen, peer in (('10.8.0.10/22', '10.8.0.0'),    # the network address
                             ('10.8.0.10/22', '10.8.3.255'),  # the broadcast address
                             ('10.8.0.0/22', '10.8.0.10'),    # listen is the network address
                             ('10.8.3.255/22', '10.8.0.10'),  # listen is the broadcast address
                             ('10.8.0.10/24', '10.8.1.10'),   # the phone is on another network
                             ('10.0.0.5/32', '10.0.0.6'),           # no room for a phone
                             ('10.0.0.5', '10.0.0.9'),              # no prefix: the size is unknown
                             ('10.0.0.5/33', '10.0.0.9'), ('10.0.0.5/x', '10.0.0.9'),
                             ('10.0.0.5/255.255.255.0', '10.0.0.9'),  # prefix length only
                             # Wider than its private block: the "same network" would reach outside it.
                             ('10.0.0.20/1', '10.200.0.1'), ('10.0.0.20/7', '10.200.0.1'),
                             ('172.16.5.10/11', '172.16.9.1'),
                             # Digits other than ASCII 0-9 are not a prefix length.
                             ('10.0.0.5/2\u2074', '10.0.0.9'), ('10.0.0.5/\uff12\uff14', '10.0.0.9')):
            with self.subTest(listen=listen, peer=peer), self.assertRaises(RuntimeError):
                self.lan(listen, peer)
        # As wide as its private block is fine.
        self.assertEqual(self.lan('10.0.0.20/8', '10.200.0.1'), ('10.0.0.20', '10.200.0.1'))
        self.assertEqual(self.lan('172.16.5.10/12', '172.31.0.1'), ('172.16.5.10', '172.31.0.1'))

    def test_lan_addresses_must_be_one_private_ipv4_address(self):
        home = self.p.LAN_NETWORKS[2]  # the 192.168/16 range
        # Whether a last octet of 0 or 255 is a host depends on the prefix: lan_access() decides.
        for good in ('10.1.2.3', '172.16.0.10', '172.31.255.254', str(home[276]),
                     str(home[256]), str(home[511])):
            self.assertEqual(self.p.lan_address(good, 'x'), good)
        for bad in ('127.0.0.1', '0.0.0.0', '169.254.1.1', '172.32.0.1', '198.51.100.7',
                    '224.0.0.1', '255.255.255.255',
                    'fd00::1', 'localhost', '10.0.0.5:9', '10.0.0.5 ', ''):
            with self.subTest(bad=bad), self.assertRaises(RuntimeError):
                self.p.lan_address(bad, 'x')

    def test_lan_listener_moves_only_remote_access(self):
        config = 'tier = "light"\n[api]\nlisten_addr = "127.0.0.1:50000"\n'
        out = self.p.with_remote_access(config, 50123, host=self.LISTEN_IP)
        self.assertTrue(out.startswith(config.rstrip('\n')))
        self.assertEqual(out[len(config.rstrip('\n')):],
                         f'\n\n[remote_access]\nlisten_addr = "{self.LISTEN_IP}:50123"\nmdns = false\n')
        for bad in ('0.0.0.0', '198.51.100.7'):
            with self.assertRaises(RuntimeError):
                self.p.with_remote_access(config, 50123, host=bad)
        with self.assertRaises(RuntimeError):
            self.p.with_remote_access(config, 3141, host=self.LISTEN_IP)

    def test_switch_off_leaves_the_config_byte_identical(self):
        config = 'tier = "light"\n'
        self.assertIsNone(self.p.lan_access({'REAL_UI_PHONE': '1'}))
        self.assertEqual(self.p.with_remote_access(config, 50123),
                         'tier = "light"\n\n[remote_access]\nlisten_addr = "127.0.0.1:50123"\nmdns = false\n')
        self.assertEqual(self.p.with_remote_access(config, 50123),
                         self.p.with_remote_access(config, 50123, host='127.0.0.1'))

    def test_ticket_is_kept_out_of_evidence_and_written_private_once(self):
        evidence = self.root / 'evidence'
        evidence.mkdir()
        with self.assertRaises(RuntimeError):
            self.p.ticket_path(evidence / 'run', evidence)
        path = self.p.ticket_path(self.root, evidence)
        self.p.write_ticket(path, 'bitsov://pair/abc\n')
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(path.read_text(), 'bitsov://pair/abc\n')
        with self.assertRaises(FileExistsError):
            self.p.write_ticket(path, 'bitsov://pair/other')

    def test_cut_ticket_returns_the_one_link_and_never_echoes_output(self):
        calls = []
        def fake(argv, **kw):
            calls.append((argv, kw))
            return types.SimpleNamespace(returncode=0, stdout='bitsov://pair/xyz\n<qr>\nOpen Add a device…\n')
        self.assertEqual(self.p.cut_ticket('/bin/konsensus', '/n/a.toml', run=fake), 'bitsov://pair/xyz')
        self.assertEqual(calls[0][0], ['/bin/konsensus', 'pair-ticket', '--config', '/n/a.toml', '--ttl', '30m'])
        secret = 'bitsov://pair/secret'
        fail = lambda argv, **kw: types.SimpleNamespace(returncode=3, stdout=secret)
        with self.assertRaises(RuntimeError) as e:
            self.p.cut_ticket('/bin/konsensus', '/n/a.toml', run=fail)
        self.assertNotIn(secret, str(e.exception))
        for output in ('', 'bitsov://pair/a\nbitsov://pair/b\n'):
            with self.assertRaises(RuntimeError) as e:
                self.p.ticket_link(output)
            self.assertNotIn('bitsov://pair/', str(e.exception))

    def test_phone_node_a_starts_with_owner_control_and_node_b_without(self):
        tree = ast.parse((SCRIPTS / 'real-ui-e2e/run.py').read_text())
        argv = {}
        for node in ast.walk(tree):
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == 'in_pty' \
                    and node.args and isinstance(node.args[0], ast.Constant) and isinstance(node.args[1], ast.List):
                argv[node.args[0].value] = [e.value for e in node.args[1].elts if isinstance(e, ast.Constant)]
        self.assertIn('--owner-control', argv['node-a'])
        self.assertEqual(argv['node-a'][argv['node-a'].index('start'):][:2], ['start', '--config'])
        self.assertNotIn('--owner-control', argv['node-b'])

    def test_run_keeps_every_phone_step_behind_the_switch(self):
        tree = ast.parse((SCRIPTS / 'real-ui-e2e/run.py').read_text())
        guarded = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.If) and isinstance(node.test, ast.Name) and node.test.id == 'PHONE':
                for inner in node.body:
                    guarded.update(id(n) for n in ast.walk(inner))
        for node in ast.walk(tree):
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) \
                    and isinstance(node.func.value, ast.Name) and node.func.value.id == 'phone' \
                    and node.func.attr != 'enabled':
                self.assertIn(id(node), guarded, f'phone.{node.func.attr} outside "if PHONE"')
            # The ticket never goes through runner.run, which logs output into evidence.
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == 'run':
                self.assertNotIn('pair-ticket', ast.dump(node))



class PhoneEvidenceScrubTests(unittest.TestCase):
    """A pairing ticket that reaches evidence (e.g. node A's own log) fails the run."""

    def setUp(self):
        self.p = load_phone()
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.evidence = Path(self.tmp.name)
        import base64
        self.code = base64.urlsafe_b64encode(bytes(range(32))).decode().rstrip('=')
        payload = base64.urlsafe_b64encode(json.dumps({'v': 2, 'endpoint': '127.0.0.1:50123', 'code': self.code}).encode()).decode().rstrip('=')
        self.link = 'bitsov://pair/' + payload
        (self.evidence / 'runner.log').write_text('node A ready\n')
        (self.evidence / 'screens').mkdir()
        (self.evidence / 'screens' / 'a.png').write_bytes(b'\x89PNG\x00clean')

    def test_clean_evidence_is_kept(self):
        self.assertEqual(self.p.scrub_evidence(self.evidence, self.link), [])
        self.assertTrue((self.evidence / 'runner.log').exists())

    def test_a_planted_ticket_is_found_and_its_file_deleted(self):
        planted = {
            'node-a.log': f'INFO remote access ticket {self.link}\n'.encode(),     # the whole link
            'sub/payload.txt': self.link[len('bitsov://pair/'):].encode(),         # payload without scheme
            'code.bin': b'\x00\x01' + self.code.encode() + b'\xff',             # only the one-use code, in binary
            'other.log': b'any bitsov://pair/ link at all\n',                     # the prefix alone
        }
        for name, data in planted.items():
            path = self.evidence / name
            path.parent.mkdir(exist_ok=True)
            path.write_bytes(data)
        hits = self.p.scrub_evidence(self.evidence, self.link)
        self.assertEqual(sorted(hits), sorted(planted))
        for name in planted:
            self.assertFalse((self.evidence / name).exists(), name)
        self.assertTrue((self.evidence / 'runner.log').exists())
        self.assertTrue((self.evidence / 'screens' / 'a.png').exists())
        for hit in hits:
            self.assertNotIn(self.code, hit)

    def test_without_a_link_the_prefix_is_still_caught(self):
        (self.evidence / 'node-a.log').write_text('bitsov://pair/xyz')
        self.assertEqual(self.p.scrub_evidence(self.evidence, None), ['node-a.log'])

    def test_run_scrubs_before_the_final_scan_and_checks_the_vite_port(self):
        source = (SCRIPTS / 'real-ui-e2e/run.py').read_text()
        self.assertLess(source.index('phone.scrub_evidence('), source.index('scan = r.evidence.scan()'))
        tree = ast.parse(source)
        checks = [n for n in ast.walk(tree) if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute)
                  and n.func.attr == 'check_ports']
        self.assertTrue(any('UI_PORT' in ast.dump(c) for c in checks), 'the Vite port is not checked')



class PhoneHoldTests(unittest.TestCase):
    """The phone hold keeps the fixture alive and stops on a socket violation."""

    def setUp(self):
        self.p = load_phone()
        self.t = 0.0
        self.pings, self.checks = [], 0
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.done = Path(self.tmp.name) / 'phone-done'

    def run_hold(self, minutes, *, clean=lambda: None, alive=lambda: True, on_sleep=None):
        def require_clean():
            self.checks += 1
            clean()
        def sleep(seconds):
            self.t += seconds
            if on_sleep:
                on_sleep(self.t)
        return self.p.hold(self.done, minutes, require_clean=require_clean, alive=alive,
                           keepalive=lambda: self.pings.append(self.t), now=lambda: self.t, sleep=sleep)

    def test_a_long_hold_keeps_the_fixture_inside_its_idle_limit(self):
        self.assertFalse(self.run_hold(120))
        self.assertGreaterEqual(len(self.pings), 11)
        gaps = [b - a for a, b in zip([0.0] + self.pings, self.pings + [self.t])]
        self.assertLess(max(gaps), 1800)

    def test_phone_done_ends_the_hold_with_true(self):
        self.assertTrue(self.run_hold(30, on_sleep=lambda t: t >= 100 and self.done.touch()))
        self.assertLess(self.t, 110)

    def test_a_socket_violation_stops_the_hold(self):
        def clean():
            if self.t >= 60:
                raise RuntimeError('loopback breach')
        with self.assertRaises(RuntimeError):
            self.run_hold(30, clean=clean)
        self.assertLess(self.t, 70)

    def test_the_guard_is_checked_on_every_pass_and_at_the_end(self):
        self.run_hold(1)
        self.assertEqual(self.checks, 30 + 1)

    def test_a_dead_node_ends_the_hold(self):
        procs = {name: types.SimpleNamespace(poll=lambda: None) for name in self.p.HELD_PROCESSES}
        self.assertTrue(self.p.all_alive(procs))
        for dead in ('node-a', 'node-b'):
            injected = {**procs, dead: types.SimpleNamespace(poll=lambda: 1)}
            self.assertFalse(self.p.all_alive(injected))
            self.t = 0.0
            with self.assertRaisesRegex(RuntimeError, 'stopped'):
                self.run_hold(30, alive=lambda: self.p.all_alive(injected))
            self.assertLess(self.t, 5)
        self.assertFalse(self.p.all_alive({k: v for k, v in procs.items() if k != 'node-a'}))
        source = (SCRIPTS / 'real-ui-e2e/run.py').read_text()
        self.assertIn('alive=lambda: phone.all_alive(r.procs)', source)

    def test_a_stopped_fixture_ends_the_hold(self):
        with self.assertRaises(RuntimeError):
            self.run_hold(30, alive=lambda: self.t < 40)

    def test_minutes_are_bounded(self):
        self.assertEqual(self.p.hold_minutes({}), 30)
        self.assertEqual(self.p.hold_minutes({'REAL_UI_PHONE_MINUTES': '500'}), 120)
        self.assertEqual(self.p.hold_minutes({'REAL_UI_PHONE_MINUTES': '0'}), 1)



class PhoneGrantTests(unittest.TestCase):
    """The operator's one owner-grant request during the phone hold."""

    def setUp(self):
        self.p = load_phone()
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name) / 'run'
        self.root.mkdir(mode=0o700)
        os.chmod(self.root, 0o700)
        self.issued, self.logs = [], []
        self.desk = self.p.GrantDesk(self.root, issue=lambda *a: self.issued.append(a),
                                     log=lambda *a: self.logs.append(' '.join(map(str, a))))
        self.path = self.root / self.p.GRANT_FILE

    def ask(self, text, mode=0o600):
        fd = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
        with os.fdopen(fd, 'w') as f:
            f.write(text)
        os.chmod(self.path, mode)

    def test_one_valid_request_issues_one_grant_and_logs_no_phrase(self):
        self.ask('op_ab-12 20 10m\n')
        self.assertTrue(self.desk.poll())
        self.assertEqual(self.issued, [('op_ab-12', 20, '10m')])
        self.assertFalse(self.path.exists(), 'the request file is deleted after reading')
        self.assertIn("grant issued by the test runner on A's console, on a run-dir request (same uid), for op op_ab-12", self.logs[-1])
        self.assertNotIn('owner', self.logs[-1].replace("A's console", ''))
        self.assertEqual(self.desk.grant, {'grant_source': 'runner-file', 'op': 'op_ab-12', 'sats': 20, 'for': '10m'})
        # The log never carries anything but the op, the amount and the time.
        self.assertNotRegex(' '.join(self.logs), r'phrase|code:')

    def test_a_request_that_vanishes_or_turns_into_a_link_never_kills_the_hold(self):
        real_open = os.open
        def vanish(path, *a, **k):
            if Path(path) == self.path:
                self.path.unlink()
                raise FileNotFoundError(path)
            return real_open(path, *a, **k)
        self.ask('op1 20 10m')
        with patch.object(self.p.os, 'open', vanish):
            self.assertFalse(self.desk.poll())
        def loop(path, *a, **k):
            if Path(path) == self.path:
                raise OSError(62, 'Too many levels of symbolic links')
            return real_open(path, *a, **k)
        self.ask('op1 20 10m')
        with patch.object(self.p.os, 'open', loop):
            self.assertFalse(self.desk.poll())
        self.assertIn('could not be opened safely', self.logs[-1])
        self.assertFalse(self.path.exists())
        self.assertEqual(self.issued, [])

    def test_a_file_swapped_between_the_check_and_the_open_is_refused(self):
        self.ask('op1 20 10m')
        other = self.root / 'other'
        other.write_text('op9 50 24h')
        os.chmod(other, 0o600)
        real_open = os.open
        def swap(path, *a, **k):
            if Path(path) == self.path:
                os.replace(other, self.path)  # a different inode, after lstat
            return real_open(path, *a, **k)
        with patch.object(self.p.os, 'open', swap):
            self.assertFalse(self.desk.poll())
        self.assertIn('changed between the checks and the open', self.logs[-1])
        self.assertFalse(self.path.exists())
        self.assertEqual(self.issued, [])

    def test_the_readme_says_it_bypasses_the_console_and_is_regtest_only(self):
        readme = (SCRIPTS / 'real-ui-e2e/README.md').read_text()
        self.assertIn('bypasses the human-at-console step', readme)
        self.assertIn('regtest only', readme)
        self.assertIn('never be reported as\nowner-approved', readme)
        source = (SCRIPTS / 'real-ui-e2e/run.py').read_text()
        self.assertIn("'spend_grant': grants.grant", source)

    def test_a_request_longer_than_the_limit_is_refused_whole(self):
        # A valid first line, padding, then a second line past the read limit.
        limit = 512  # literal on purpose: the test must not lean on the constant it checks
        for text in ['op1 20 10m\n' + ' ' * limit + '\nop2 50 24h\n', 'op1 20 10m' + ' ' * limit]:
            with self.subTest(size=len(text)):
                self.ask(text)
                self.assertFalse(self.desk.poll())
                self.assertFalse(self.path.exists())
                self.assertIn(f'longer than {limit} bytes', self.logs[-1])
        self.assertEqual(self.issued, [])
        # Exactly at the limit is still read and judged as a line.
        self.ask('op1 20 10m' + ' ' * (limit - len('op1 20 10m')))
        self.assertTrue(self.desk.poll())
        self.assertEqual(self.p.GRANT_MAX_BYTES, limit)

    def test_nothing_to_do_without_a_request(self):
        self.assertFalse(self.desk.poll())
        self.assertEqual(self.issued, [])
        self.assertEqual(self.logs, [])

    def test_a_second_request_is_refused_and_logged(self):
        self.ask('op1 20 10m')
        self.assertTrue(self.desk.poll())
        self.ask('op2 20 10m')
        self.assertFalse(self.desk.poll())
        self.assertEqual(len(self.issued), 1)
        self.assertFalse(self.path.exists())
        self.assertIn('already issued', self.logs[-1])

    def test_malformed_requests_are_refused_deleted_and_logged(self):
        for text in ['', 'op1 20', 'op1 20 10m extra', 'op1 20 10m\nop2 20 10m', 'op;rm 20 10m',
                     '--yes 20 10m', 'op1 0 10m', 'op1 51 10m', 'op1 -5 10m', 'op1 20.5 10m',
                     'op1 1e3 10m', 'op1 20 25h', 'op1 20 1441m', 'op1 20 10d', 'op1 20 0m', 'op1 20 10']:
            with self.subTest(text=text):
                self.logs.clear()
                self.ask(text)
                self.assertFalse(self.desk.poll())
                self.assertEqual(self.issued, [])
                self.assertFalse(self.path.exists())
                self.assertIn('refused', self.logs[-1])
        # The limits themselves are accepted.
        self.ask(f'op1 {self.p.GRANT_MAX_SATS} 24h')
        self.assertTrue(self.desk.poll())

    def test_a_request_not_mode_0600_is_refused_and_deleted(self):
        for mode in (0o644, 0o640, 0o400, 0o700):
            with self.subTest(mode=oct(mode)):
                self.ask('op1 20 10m', mode=mode)
                self.assertFalse(self.desk.poll())
                self.assertFalse(self.path.exists())
                self.assertIn('0600', self.logs[-1])
        self.assertEqual(self.issued, [])

    def test_a_link_is_refused_and_left_alone(self):
        target = Path(self.tmp.name) / 'elsewhere'
        target.write_text('op1 20 10m')
        os.chmod(target, 0o600)
        os.symlink(target, self.path)
        self.assertFalse(self.desk.poll())
        self.assertTrue(os.path.islink(self.path), 'the link is left in place')
        self.assertTrue(target.exists(), 'its target is never touched')
        self.assertIn('not a regular file; left in place', self.logs[-1])
        self.assertEqual(self.issued, [])

    def test_a_directory_is_refused_left_alone_and_logged_once(self):
        self.path.mkdir()
        (self.path / 'keep').write_text('x')
        for _ in range(5):
            self.assertFalse(self.desk.poll())
        self.assertTrue(self.path.is_dir())
        self.assertTrue((self.path / 'keep').exists(), 'nothing inside it is touched')
        self.assertEqual(sum('not a regular file' in line for line in self.logs), 1)
        self.assertEqual(self.issued, [])
        # Removed by the operator, a proper request then works as usual.
        (self.path / 'keep').unlink()
        self.path.rmdir()
        self.ask('op1 20 10m')
        self.assertTrue(self.desk.poll())
        self.assertEqual(self.issued, [('op1', 20, '10m')])

    def test_a_directory_never_ends_the_hold(self):
        self.path.mkdir()
        t = [0.0]
        done = self.root / 'phone-done'
        def sleep(seconds):
            t[0] += seconds
            if t[0] >= 20:
                done.touch()
        self.assertTrue(self.p.hold(done, 1, require_clean=lambda: None, alive=lambda: True,
                                    keepalive=lambda: None, now=lambda: t[0], sleep=sleep, grants=self.desk))
        self.assertTrue(self.path.is_dir())
        self.assertEqual(self.issued, [])

    def test_a_directory_swapped_in_after_the_checks_is_refused_without_raising(self):
        self.ask('op1 20 10m')
        real_open = os.open
        def swap(path, *a, **k):
            if Path(path) == self.path:
                self.path.unlink()
                self.path.mkdir()  # a directory now, where the checked file was
            return real_open(path, *a, **k)
        with patch.object(self.p.os, 'open', swap):
            self.assertFalse(self.desk.poll())
        self.assertTrue(self.path.is_dir())
        self.assertIn('left in place', ' '.join(self.logs))
        self.assertEqual(self.issued, [])

    def test_a_file_of_another_user_stops_the_run(self):
        desk = self.p.GrantDesk(self.root, issue=lambda *a: self.issued.append(a),
                                log=lambda *a: self.logs.append(' '.join(map(str, a))), uid=os.getuid() + 1)
        self.ask('op1 20 10m')
        os.chmod(self.root, 0o700)
        # Our run dir counts as another user's too for this desk, so it stops on the dir first.
        with self.assertRaisesRegex(RuntimeError, 'not private|another user'):
            desk.poll()
        self.assertEqual(self.issued, [])

    def test_a_run_dir_that_is_not_private_stops_the_run(self):
        for mode in (0o750, 0o755, 0o777):
            with self.subTest(mode=oct(mode)):
                os.chmod(self.root, 0o700)
                if not self.path.exists():
                    self.ask('op1 20 10m')
                os.chmod(self.root, mode)
                with self.assertRaisesRegex(RuntimeError, 'not private'):
                    self.desk.poll()
                os.chmod(self.root, 0o700)
                self.assertTrue(self.path.exists(), 'never deleted in a dir that is not ours alone')
        self.assertEqual(self.issued, [])

    def test_requests_are_handled_only_while_the_hold_runs(self):
        t = [0.0]
        self.ask('op1 20 10m')
        done = self.root / 'phone-done'
        def sleep(seconds):
            t[0] += seconds
            if t[0] >= 10:
                done.touch()
        self.assertTrue(self.p.hold(done, 1, require_clean=lambda: None, alive=lambda: True,
                                    keepalive=lambda: None, now=lambda: t[0], sleep=sleep, grants=self.desk))
        self.assertEqual(self.issued, [('op1', 20, '10m')])
        # No desk passed (the Mac run, or after the hold): nothing reads the file.
        self.ask('op2 20 10m')
        done.unlink()
        t[0] = 0.0
        self.p.hold(done, 1, require_clean=lambda: None, alive=lambda: True,
                    keepalive=lambda: None, now=lambda: t[0], sleep=sleep)
        self.assertTrue(self.path.exists())
        self.assertEqual(len(self.issued), 1)

    def test_the_runner_wires_the_desk_into_the_phone_hold_only(self):
        source = (SCRIPTS / 'real-ui-e2e/run.py').read_text()
        self.assertIn('grants=grants)', source)
        self.assertIn("r.owner_grant(op, '--budget', str(sats), '--for', duration)", source)
        tree = ast.parse(source)
        calls = [n for n in ast.walk(tree) if isinstance(n, ast.Call)
                 and getattr(n.func, 'attr', '') == 'GrantDesk']
        self.assertEqual(len(calls), 1)


class SandboxSkipTests(unittest.TestCase):
    """Only a refused probe skips; the test body is never caught."""

    def decorated(self, error):
        import errno
        ran = []

        class Probe(unittest.TestCase):
            def runTest(self):
                pass

        @skip_if_process_inspection_denied
        def test(case):
            ran.append(True)
            if error:
                raise error
        return test, Probe(), ran

    def test_a_refused_probe_skips_before_the_body_runs(self):
        test, case, ran = self.decorated(AssertionError('never reached'))
        with patch(f'{__name__}.process_inspection_denied', return_value=True):
            with self.assertRaises(unittest.SkipTest):
                test(case)
        self.assertEqual(ran, [])

    def test_an_eperm_from_the_body_after_a_passing_probe_fails(self):
        import errno
        for error in (PermissionError(errno.EPERM, 'Operation not permitted'), AssertionError('real'), OSError('other')):
            test, case, ran = self.decorated(error)
            with patch(f'{__name__}.process_inspection_denied', return_value=False):
                with self.assertRaises(type(error)):
                    test(case)
            self.assertEqual(ran, [True])

    def test_the_probe_answers_here(self):
        self.assertIsInstance(process_inspection_denied(), bool)


class RealRegtestChannelSetupTests(unittest.TestCase):
    def test_b_is_funded_and_synced_before_the_router_opens_to_it(self):
        path = SCRIPTS / 'real-ui-e2e/run.py'
        tree = ast.parse(path.read_text())
        fn = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == 'setup_channels')
        calls, funded, paid = [], set(), []
        router = '02' + 'ab' * 32

        class Evidence:
            def write(self, *args, **kwargs): pass

        class R:
            ports = {'a': [1, 2, 3], 'b': [4, 5, 6]}
            evidence = Evidence()
            def wait_until(self, check, *args): return check()
            def get(self, n, route):
                calls.append(('get', n, route))
                if route == '/status': return {'money_ready': True, 'lightning_node_pubkey': '03' + 'cd' * 32}
                if route == '/payments/funding-address': return {'address': f'bcrt1q{n}'}
                if route == '/payments/balance': return {'balance_msat': 3_000_000_000 if f'bcrt1q{n}' in funded else 0}
                if route == '/payments/channels':
                    return [{'active': True, 'peer_pubkey': router, 'local_balance_msat': 0}]
                if route == '/payments':
                    return [{'payment_hash': 'h', 'status': 'settled', 'fee_msat': 1000}]
                raise AssertionError(route)
            def api(self, n, method, route, body=None, expect=None):
                calls.append(('api', n, route))
                if route == '/payments/pay': paid.append(body)
                return 200, {'bolt11': 'lnbcrt1', 'payment_hash': 'h'}

        def fixture(op, **args):
            calls.append(('fixture', op, args.get('pubkey') or args.get('address')))
            if op == 'fund': funded.add(args['address'])
            if op == 'mempool': return ['txid']
            if op == 'snapshot':
                return {'channels': [{'usable': True, 'fee_base_msat': 1000, 'fee_ppm': 0}] * 2}
            return {}

        def need(value, message):
            if not value: raise AssertionError(message)

        scope = {'r': R(), 'fixture': fixture, 'need': need, 'capacities': lambda: {},
                 'time': __import__('time'), 'started': 0}
        exec(compile(ast.Module(body=[fn], type_ignores=[]), str(path), 'exec'), scope)
        scope['setup_channels']({'router_id': router, 'router_addr': '127.0.0.1:9'})

        fixtures = [c for c in calls if c[0] == 'fixture']
        opened = fixtures.index(('fixture', 'open', '03' + 'cd' * 32))
        self.assertIn(('fixture', 'fund', 'bcrt1qb'), fixtures[:opened])
        b_synced = calls.index(('get', 'b', '/payments/balance'))
        self.assertLess(calls.index(('fixture', 'fund', 'bcrt1qb')), b_synced)
        self.assertLess(b_synced, calls.index(('fixture', 'open', '03' + 'cd' * 32)))
        # The node refuses a payment without an idempotency key (HTTP 400, nothing paid).
        self.assertEqual(len(paid), 1)
        self.assertTrue(paid[0].get('request_id'))


class RealRegtestConfigTests(unittest.TestCase):
    def lightning_section(self):
        path = SCRIPTS / 'real-ui-e2e/run.py'
        tree = ast.parse(path.read_text())
        fn = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == 'lightning_section')
        scope = {}
        exec(compile(ast.Module(body=[fn], type_ignores=[]), str(path), 'exec'), scope)
        return scope['lightning_section']

    def test_the_router_is_the_nodes_only_hub_and_liquidity_stays_off(self):
        import tomllib
        router = '02' + 'ab' * 32
        infra = {'esplora': 'http://127.0.0.1:40100', 'chain_api': 'http://127.0.0.1:40101',
                 'router_id': router, 'router_addr': '127.0.0.1:40102'}
        config = tomllib.loads(self.lightning_section()(infra, 40103))
        lightning = config['lightning']
        self.assertEqual((lightning['backend'], lightning['network']), ('ldk', 'regtest'))
        self.assertEqual(lightning['listening_address'], '127.0.0.1:40103')
        self.assertIs(lightning['liquidity']['enabled'], False)
        self.assertEqual(lightning['liquidity']['providers'], [{'node_id': router, 'address': '127.0.0.1:40102'}])
        self.assertEqual(config['chain'], {'backend': 'esplora', 'api_url': 'http://127.0.0.1:40101'})


if __name__ == '__main__': unittest.main()
