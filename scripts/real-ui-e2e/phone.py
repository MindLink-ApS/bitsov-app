"""Opt-in phone mode for the real-window regtest run (REAL_UI_PHONE=1).

Node A is started on its own, like node B, with remote access on one loopback
port of its own, and prints a one-use pairing ticket for a phone app. The Mac app
and the window scenario are not started. Off by default: the Mac run is unchanged.

Opt-in on top of that (REAL_UI_PHONE_LISTEN + REAL_UI_PHONE_PEER): a real phone
on this Mac's LAN. Only A's remote-access listener moves to the given LAN address;
every other port stays on loopback, and the socket guard allows exactly that
listener and connections to it from the given phone address.

Pure helpers only (no processes, no sockets), so they can be tested on their own.
"""
import ipaddress
import os
import re
import stat
from pathlib import Path

# Ports another app on this Mac may own: a node or desktop proxy (3141, 3242) or
# the Vite dev server (1420). A phone run never uses them for anything.
FORBIDDEN_PORTS = frozenset({3141, 3242, 1420})
TICKET_TTL = '30m'


def enabled(env=None):
    """Only the exact value "1" turns phone mode on."""
    return (os.environ if env is None else env).get('REAL_UI_PHONE') == '1'


def check_ports(ports):
    """Refuse a run whose chosen ports include one another app may own."""
    bad = sorted({int(p) for p in ports} & FORBIDDEN_PORTS)
    if bad:
        raise RuntimeError(f'phone run refuses reserved loopback ports {bad}')
    return ports


# Home and office LAN ranges (RFC 1918). Loopback, wildcards, link-local,
# documentation and public addresses are all refused.
LAN_NETWORKS = (
    ipaddress.IPv4Network('10.0.0.0/8'),
    ipaddress.IPv4Network('172.16.0.0/12'),
    ipaddress.IPv4Network((0xC0A8_0000, 16)),  # 192.168/16
)


def lan_address(value, name):
    """One IPv4 address in a private LAN range, or RuntimeError.

    Whether it is a host or the network's own or broadcast address depends on
    the network's real prefix, which lan_access() checks.
    """
    try:
        ip = ipaddress.IPv4Address(value)
    except ValueError:
        raise RuntimeError(f'{name} must be one IPv4 address') from None
    if not any(ip in net for net in LAN_NETWORKS):
        raise RuntimeError(f'{name} must be a private LAN address')
    return str(ip)


def lan_interface(value, name):
    """This Mac's LAN interface as address/prefix (e.g. 10.0.0.20/24), or RuntimeError."""
    address, slash, prefix = (value or '').partition('/')
    # ASCII digits only: str.isdigit() also accepts digits int() cannot read.
    if not slash or not (prefix.isascii() and prefix.isdigit()) or not 0 <= int(prefix) <= 32:
        raise RuntimeError(f'{name} must be this Mac\'s LAN address with its prefix length, '
                           'for example 10.0.0.20/24')
    interface = ipaddress.IPv4Interface(f'{lan_address(address, name)}/{int(prefix)}')
    # The network must stay inside its private block, or the same-network check
    # would let the phone be any address the prefix reaches.
    if not any(interface.network.subnet_of(net) for net in LAN_NETWORKS):
        raise RuntimeError(f'{name}: /{prefix} is wider than its private LAN range')
    return interface


def lan_host(ip, network, name):
    """Refuse the network's own address and its broadcast address (both are hosts on a /31)."""
    if network.prefixlen < 31 and ip in (network.network_address, network.broadcast_address):
        raise RuntimeError(f'{name} is the network or broadcast address of {network}')


def lan_access(env=None, phone=None):
    """(listen, peer) for a real phone on this LAN, or None (the default).

    REAL_UI_PHONE_LISTEN: this Mac's LAN address with its prefix length (for
    example 10.0.0.20/24), for A's remote-access listener.
    REAL_UI_PHONE_PEER: the phone's LAN address on that same network, the only
    peer the guard allows.
    Both or neither, and only in phone mode (run.py reads them only then).
    The network and broadcast addresses come from the real prefix, so a host
    on a larger network whose last octet is 0 or 255 is accepted.
    """
    env = os.environ if env is None else env
    listen, peer = env.get('REAL_UI_PHONE_LISTEN'), env.get('REAL_UI_PHONE_PEER')
    if not listen and not peer:
        return None
    if not (enabled(env) if phone is None else phone):
        raise RuntimeError('REAL_UI_PHONE_LISTEN/PEER need REAL_UI_PHONE=1')
    if not listen or not peer:
        raise RuntimeError('set both REAL_UI_PHONE_LISTEN and REAL_UI_PHONE_PEER, or neither')
    interface = lan_interface(listen, 'REAL_UI_PHONE_LISTEN')
    network = interface.network
    peer = ipaddress.IPv4Address(lan_address(peer, 'REAL_UI_PHONE_PEER'))
    lan_host(interface.ip, network, 'REAL_UI_PHONE_LISTEN')
    lan_host(peer, network, 'REAL_UI_PHONE_PEER')
    if peer not in network:
        raise RuntimeError(f'REAL_UI_PHONE_PEER must be on this Mac\'s network {network}')
    if peer == interface.ip:
        raise RuntimeError('the phone address must differ from the listen address')
    return str(interface.ip), str(peer)


def with_remote_access(config, port, host='127.0.0.1'):
    """A's config plus remote access on <host>:<port> only, with no LAN discovery.

    By default the listener is loopback. With lan_access() it is one LAN
    address of this Mac. A listener bound to one address advertises only that
    address (genome endpoints::reachable), so the ticket names exactly this
    host and port.
    """
    check_ports([port])
    if host != '127.0.0.1':
        host = lan_address(host, 'remote-access host')
    if '[remote_access]' in config:
        raise RuntimeError('config already has a [remote_access] table')
    return config.rstrip('\n') + f'\n\n[remote_access]\nlisten_addr = "{host}:{port}"\nmdns = false\n'


def ticket_path(root, evidence):
    """Where the pairing ticket is written: the private run dir, never evidence.

    The ticket is a credential until a phone uses it.
    """
    path = Path(root) / 'phone-pair-ticket'
    if Path(evidence).resolve() in path.resolve().parents:
        raise RuntimeError('the pairing ticket must never be written under evidence')
    return path


def write_ticket(path, text):
    """Write the ticket at 0600 (created exclusively: never over an older one)."""
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as f:
        f.write(text.strip() + '\n')
    return path


def cut_ticket(binary, config, run=None):
    """Run `konsensus pair-ticket` and return its link.

    Not through runner.run: that logs every command's output into evidence, and
    this output is a credential. A failure reports the exit code only.
    """
    import subprocess
    run = run or subprocess.run
    out = run([str(binary), 'pair-ticket', '--config', str(config), '--ttl', TICKET_TTL],
              text=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=60)
    if out.returncode != 0:
        raise RuntimeError(f'pair-ticket exited {out.returncode}')
    return ticket_link(out.stdout)


# The fixture waits at most 1,800 s for its next command, then stops; a hold
# sends it a read-only command well inside that.
KEEPALIVE_S = 600

# Every process the phone run needs up while it holds.
HELD_PROCESSES = ('fixture', 'node-a', 'node-b')


def all_alive(procs, names=HELD_PROCESSES):
    """True only if every named process exists and has not exited."""
    return all(name in procs and procs[name].poll() is None for name in names)


def hold_minutes(env=None):
    """REAL_UI_PHONE_MINUTES, default 30, at least 1, at most 120."""
    raw = (os.environ if env is None else env).get('REAL_UI_PHONE_MINUTES') or '30'
    return max(1, min(int(raw), 120))


# ---- the owner's spend grant during the hold ----------------------------------
#
# Node A runs with --owner-control: a spend grant needs the phrase node A prints
# on its own terminal. In phone mode that terminal is this runner's pty, so the
# runner issues the grant itself, once, when a request file asks for it. Any
# process of the same user can write that file: this bypasses the human at the
# console, so it is regtest only and is recorded as the runner's grant, never as an
# owner's approval. The phrase is never written anywhere; the log names the op.

GRANT_FILE = 'phone-grant'
# How such a grant is named in evidence: by the test runner, from a file, not a person.
GRANT_SOURCE = 'runner-file'
# One short line; anything longer is refused whole, never read in part.
GRANT_MAX_BYTES = 512
# Regtest only, and well under anything real: at most 50 sats (50,000 msat).
GRANT_MAX_SATS = 50
# The console's own limit for a grant's lifetime.
GRANT_MAX_SECS = 24 * 3600
_OP = re.compile(r'[A-Za-z0-9][A-Za-z0-9_-]{0,127}')  # never starts with '-': no flag injection
_FOR = re.compile(r'([1-9][0-9]{0,5})([smh])')
_UNIT_SECS = {'s': 1, 'm': 60, 'h': 3600}


def parse_grant_request(text):
    """`<op> <budget sats> <for>` on one line -> (op, sats, for). ValueError otherwise."""
    lines = [line for line in text.splitlines() if line.strip()]
    if len(lines) != 1:
        raise ValueError('expected exactly one line: <op> <budget sats> <for>')
    parts = lines[0].split()
    if len(parts) != 3:
        raise ValueError('expected exactly three fields: <op> <budget sats> <for>')
    op, budget, duration = parts
    if not _OP.fullmatch(op):
        raise ValueError('the op is not an op id')
    if not budget.isdigit() or not 1 <= int(budget) <= GRANT_MAX_SATS:
        raise ValueError(f'the budget must be whole sats from 1 to {GRANT_MAX_SATS}')
    match = _FOR.fullmatch(duration)
    if not match or int(match[1]) * _UNIT_SECS[match[2]] > GRANT_MAX_SECS:
        raise ValueError('the time must look like 10m, 2h or 90s, and be at most 24h')
    return op, int(budget), duration


class GrantDesk:
    """Exactly one owner grant per run, asked for with `<run dir>/phone-grant`.

    `poll()` is called only from `hold()`, so a request counts only while the
    phone hold runs. The run dir must be 0700 and the file a regular 0600 file
    of this user (not a link); anything else is refused and logged. A regular
    file is deleted once read, refused or not. Anything that is not a regular
    file (a directory, a link, a socket) is refused and left in place, logged
    once, and the hold goes on. A file of another user, or a run dir that is
    not private, stops the run. After the one grant, any further request is
    refused.
    """

    def __init__(self, root, issue, log, uid=None):
        self.root = Path(root)
        self.path = self.root / GRANT_FILE
        self.issue = issue
        self.log = log
        self.uid = os.getuid() if uid is None else uid
        self.issued = False
        self.grant = None
        # Entries refused and left in place, by (device, inode): logged once, not every pass.
        self._left = set()

    def _refuse(self, why, remove=True):
        self.log('phone: grant request refused:', why)
        if remove:
            # Never raises into hold(): whatever is there now (a directory swapped
            # in, say) is left in place and said so, and the hold goes on.
            try:
                self.path.unlink()
            except FileNotFoundError:
                pass
            except OSError as e:
                self.log(f'phone: the refused request could not be removed ({e.strerror}); left in place')

    def poll(self):
        """Handle a pending request, if any. True only on the pass that issues the grant."""
        try:
            info = os.lstat(self.path)
        except FileNotFoundError:
            return False
        root = os.lstat(self.root)
        if not stat.S_ISDIR(root.st_mode) or root.st_uid != self.uid or stat.S_IMODE(root.st_mode) != 0o700:
            # Not ours to judge or delete: a run dir anyone else can write to.
            self._refuse('the run dir is not 0700 and owned by this user', remove=False)
            raise RuntimeError('phone grant: the run dir is not private; stopping')
        if info.st_uid != self.uid:
            # Someone else put it in our private run dir: never act on it.
            self._refuse('not owned by this user', remove=False)
            raise RuntimeError('phone grant: a request file of another user; stopping')
        if not stat.S_ISREG(info.st_mode):
            # Not ours to remove (a directory, a link, a socket): refused, left
            # alone, logged once. The hold goes on; a regular 0600 file in its
            # place later is handled as usual.
            key = (info.st_dev, info.st_ino)
            if key not in self._left:
                self._left.add(key)
                self._refuse('not a regular file; left in place', remove=False)
            return False
        if stat.S_IMODE(info.st_mode) != 0o600:
            self._refuse('not mode 0600')
            return False
        try:
            fd = os.open(self.path, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0))
        except FileNotFoundError:
            return False  # gone between the checks and the open
        except OSError as e:
            # ELOOP: it became a link after the checks.
            self._refuse(f'could not be opened safely ({e.strerror})')
            return False
        try:
            opened = os.fstat(fd)
            # What was opened must be the file that was checked (no swap between).
            if (opened.st_dev, opened.st_ino) != (info.st_dev, info.st_ino) or not stat.S_ISREG(opened.st_mode) \
                    or opened.st_uid != self.uid or stat.S_IMODE(opened.st_mode) != 0o600:
                self._refuse('changed between the checks and the open')
                return False
            raw = os.read(fd, GRANT_MAX_BYTES + 1)
        finally:
            os.close(fd)
        try:
            self.path.unlink()
        except FileNotFoundError:
            pass
        if self.issued:
            self.log('phone: grant request refused: one grant per run, and it was already issued')
            return False
        if len(raw) > GRANT_MAX_BYTES:
            self.log(f'phone: grant request refused: longer than {GRANT_MAX_BYTES} bytes')
            return False
        text = raw.decode('utf-8', 'replace')
        try:
            op, sats, duration = parse_grant_request(text)
        except ValueError as e:
            self.log('phone: grant request refused:', e)
            return False
        self.issued = True
        self.issue(op, sats, duration)
        self.grant = {'grant_source': GRANT_SOURCE, 'op': op, 'sats': sats, 'for': duration}
        self.log(f"phone: grant issued by the test runner on A's console, on a run-dir request (same uid), "
                 f'for op {op} ({sats} sats, for {duration})')
        return True


def hold(done, minutes, *, require_clean, alive, keepalive, now, sleep, every=2, keepalive_s=KEEPALIVE_S, grants=None):
    """Keep the network up while the phone steps run.

    Every pass first checks the socket guard (a violation raises and ends the
    run), then whether `done` exists, then that the fixture still runs. It sends
    `keepalive()` at least every `keepalive_s`, so the fixture never reaches its
    own idle limit. With `grants` (a GrantDesk), it also handles the operator's
    one owner-grant request on each pass. True only when `done` appeared before
    the deadline.
    """
    deadline = now() + minutes * 60
    next_ping = now() + keepalive_s
    while now() < deadline:
        require_clean()
        if done.exists():
            return True
        if not alive():
            raise RuntimeError('a node or the fixture stopped during the phone hold')
        if grants is not None:
            grants.poll()
        if now() >= next_ping:
            keepalive()
            next_ping = now() + keepalive_s
        sleep(every)
    require_clean()
    return False


TICKET_PREFIX = 'bitsov://pair/'


def ticket_needles(link=None):
    """Byte strings that must never be in evidence: the link prefix always; with a
    link, the link, its payload, and the one-use code inside it."""
    needles = {TICKET_PREFIX.encode()}
    if link:
        payload = link[len(TICKET_PREFIX):] if link.startswith(TICKET_PREFIX) else link
        needles.update({link.encode(), payload.encode()})
        try:
            import base64
            import json
            value = json.loads(base64.urlsafe_b64decode(payload + '=' * (-len(payload) % 4)))
            code = value.get('code') if isinstance(value, dict) else None
            if isinstance(code, str) and len(code) >= 16:
                needles.add(code.encode())
        except (ValueError, TypeError):
            pass
    return needles


def scrub_evidence(evidence, link=None):
    """Scan every file under evidence (text or not) for the ticket.

    A file that holds any of it is deleted. Returns the paths found, relative to
    evidence (never their content): any hit fails the run.
    """
    needles = ticket_needles(link)
    root = Path(evidence)
    hits = []
    for path in sorted(root.rglob('*')):
        if path.is_symlink() or not path.is_file():
            continue
        data = path.read_bytes()
        if any(n in data for n in needles):
            hits.append(str(path.relative_to(root)))
            path.unlink()
    return hits


def ticket_link(output):
    """The bitsov://pair/ line of `konsensus pair-ticket` output (one, exactly)."""
    links = [line.strip() for line in output.splitlines() if line.strip().startswith('bitsov://pair/')]
    if len(links) != 1:
        raise RuntimeError(f'expected one pairing link, found {len(links)}')
    return links[0]
