"""Opt-in phone mode for the real-window regtest run (REAL_UI_PHONE=1).

Node A is started on its own, like node B, with remote access on one loopback
port of its own, and prints a one-use pairing ticket for a phone app. The Mac app
and the window scenario are not started. Off by default: the Mac run is unchanged.

Pure helpers only (no processes, no sockets), so they can be tested on their own.
"""
import os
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


def with_remote_access(config, port):
    """A's config plus remote access on 127.0.0.1:<port> only, with no LAN discovery.

    A loopback listener advertises only itself (genome endpoints::candidates),
    so the ticket names exactly this port.
    """
    check_ports([port])
    if '[remote_access]' in config:
        raise RuntimeError('config already has a [remote_access] table')
    return config.rstrip('\n') + f'\n\n[remote_access]\nlisten_addr = "127.0.0.1:{port}"\nmdns = false\n'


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


def hold(done, minutes, *, require_clean, alive, keepalive, now, sleep, every=2, keepalive_s=KEEPALIVE_S):
    """Keep the network up while the phone steps run.

    Every pass first checks the socket guard (a violation raises and ends the
    run), then whether `done` exists, then that the fixture still runs. It sends
    `keepalive()` at least every `keepalive_s`, so the fixture never reaches its
    own idle limit. True only when `done` appeared before the deadline.
    """
    deadline = now() + minutes * 60
    next_ping = now() + keepalive_s
    while now() < deadline:
        require_clean()
        if done.exists():
            return True
        if not alive():
            raise RuntimeError('a node or the fixture stopped during the phone hold')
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
