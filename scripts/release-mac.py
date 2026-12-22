#!/usr/bin/env python3
"""Release checks for scripts/package-mac.sh --release (the signet beta DMG).

  inputs    refuse to build unless every release input is there and real
  inspect   read the finished app: the hub and flags are in it, its version
            (Info.plist, the DMG name, what the app shows) is this drop's,
            the bundled box is the pinned one for the expected tag
  manifest  write the public manifest beside the DMG
  redact    copy the signing log through, without the signing identity

Reads files and the environment only. It never opens or runs the app or the
box, and it never prints a hub address or key: only the hub id, shortened.
Exit 2: a refused input. Exit 1: the finished app does not carry the inputs.
"""
import argparse
import datetime
import hashlib
import ipaddress
import json
import os
import plistlib
import re
import subprocess
import sys
from pathlib import Path

HUB = ("BITSOV_STARTER_HUB_NODE_ID", "BITSOV_STARTER_HUB_ADDR",
       "BITSOV_STARTER_HUB_LN_PUBKEY", "BITSOV_STARTER_HUB_LN_ADDR")
VERSION = re.compile(r"^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})$")
# The owner's ceiling per friend's box for this beta, in sats.
OWNER_FUNDING_CAP_SATS = 50_000
# Read as the app reads it (fundingGate.ts betaCapSats, vite.config.ts
# betaFundingCapFlag): ASCII digits only, no leading zero, nothing around them.
CAP = re.compile(r"[1-9][0-9]*")


def funding_cap_ok(value):
    """A whole number of sats from 1 to the owner's ceiling, written exactly as the app reads it."""
    return CAP.fullmatch(value) is not None and int(value) <= OWNER_FUNDING_CAP_SATS
HEX64 = re.compile(r"^[0-9a-f]{64}$")
LN_KEY = re.compile(r"^0[23][0-9a-f]{64}$")
LABEL = re.compile(r"^(?!-)[a-z0-9-]{1,63}(?<!-)$")
# Documentation and benchmarking ranges: never a hub anyone serves.
NOT_SERVED = [ipaddress.ip_network(n) for n in (
    "192.0.2.0/24", "198.51.100.0/24", "203.0.113.0/24", "198.18.0.0/15", "192.0.0.0/24",
    "2001:db8::/32", "3fff::/20", "2001:2::/48")]
# IPv6 forms that carry an IPv4 address (mapped, NAT64): judged as that address.
NAT64 = ipaddress.ip_network("64:ff9b::/96")
# Names that never resolve to a served hub (RFC 2606, RFC 6761).
NOT_SERVED_NAMES = ("invalid", "test", "example", "localhost")
EXAMPLE_DOMAINS = ("example.com", "example.net", "example.org")


def private_ok():
    return os.environ.get("BITSOV_HUB_PRIVATE_OK") == "1"


def host_problem(host):
    """Why this host cannot be the starter hub that testers' Macs reach, or None."""
    try:
        ip = ipaddress.ip_address(host[1:-1] if host.startswith("[") and host.endswith("]") else host)
    except ValueError:
        ip = None
    if ip is not None and ip.version == 6:
        inner = ip.ipv4_mapped or ip.sixtofour or (ipaddress.IPv4Address(int(ip) & 0xFFFFFFFF) if ip in NAT64 else None)
        if inner is not None:
            return host_problem(str(inner))
    if ip is not None:
        if any(ip in net for net in NOT_SERVED if net.version == ip.version):
            return "a documentation or test address"
        if ip.is_unspecified or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved:
            return "an address no other Mac can reach"
        if not ip.is_global and not private_ok():
            return "a private address (set BITSOV_HUB_PRIVATE_OK=1 only for a hub on the testers' own network)"
        return None
    name = host.lower().rstrip(".")
    labels = name.split(".")
    if len(labels) < 2 or not all(LABEL.match(label) for label in labels):
        return "not a host name"
    if labels[-1] in NOT_SERVED_NAMES or name == "localhost":
        return f"a .{labels[-1]} name, which never resolves"
    if any(name == d or name.endswith("." + d) for d in EXAMPLE_DOMAINS):
        return "a documentation name"
    if labels[-1] == "local" and not private_ok():
        return "a local network name (set BITSOV_HUB_PRIVATE_OK=1 only for a hub on the testers' own network)"
    return None


def split_host_port(value):
    m = re.match(r"^(\[[0-9a-fA-F:.]+\]|[^:\[\]]+):(\d{1,5})$", value)
    if not m or not 1 <= int(m.group(2)) <= 65535:
        return None
    return m.group(1), int(m.group(2))


def hub_problems(env):
    node_id, addr, ln_pubkey, ln_addr = (env.get(name, "") for name in HUB)
    problems = []
    missing = [name for name in HUB if not env.get(name)]
    if missing:
        return [f"the starter hub is not named: {', '.join(missing)} not set"]
    if not HEX64.match(node_id) or len(set(node_id)) == 1:
        problems.append("BITSOV_STARTER_HUB_NODE_ID must be the hub's mesh node id: 64 lowercase hex characters")
    if not LN_KEY.match(ln_pubkey) or len(set(ln_pubkey[2:])) == 1:
        problems.append("BITSOV_STARTER_HUB_LN_PUBKEY must be the hub's Lightning key: 66 lowercase hex characters, 02 or 03 first")
    for name, value, ip_only in (("BITSOV_STARTER_HUB_ADDR", addr, True), ("BITSOV_STARTER_HUB_LN_ADDR", ln_addr, False)):
        parts = split_host_port(value)
        if parts is None:
            problems.append(f"{name} must be host:port")
            continue
        host = parts[0]
        if ip_only:
            try:
                ipaddress.ip_address(host.strip("[]"))
            except ValueError:
                problems.append(f"{name} must be ip:port")
                continue
        why = host_problem(host)
        if why:
            problems.append(f"{name} is {why}")
    return problems


def expected_flags(env):
    """What build-flags.json must say for a release built from this environment."""
    return {
        "app_version": env["BITSOV_APP_VERSION"],
        "network": "signet",
        "starter_balance": "1",
        "starter_auto": "1",
        "spend_limits": "1",
        "funding_cap_sats": env["VITE_BETA_FUNDING_CAP_SATS"],
        "call_video": "node",
        "call_seal": "sealed" if env.get("VITE_CALL_SEAL") == "sealed" else "off",
        "rail_advanced": "off",
    }


def version_key(version):
    return tuple(int(part) for part in version.split("."))


def cmd_inputs(args):
    env = os.environ
    problems = []
    version = env.get("BITSOV_APP_VERSION", "")
    if not VERSION.match(version):
        problems.append("BITSOV_APP_VERSION must be the version of this beta drop, as X.Y.Z")
    elif version == args.base_version:
        problems.append(f"BITSOV_APP_VERSION is still {version}, the version in the repository; bump it for this drop")
    elif VERSION.match(args.base_version) and version_key(version) < version_key(args.base_version):
        problems.append(f"BITSOV_APP_VERSION {version} is lower than {args.base_version}, the version in the repository")
    expect = env.get("BITSOV_EXPECT_NODE_TAG", "")
    if not expect:
        problems.append(f"BITSOV_EXPECT_NODE_TAG is not set; this checkout bundles box {args.tag}")
    elif expect != args.tag:
        problems.append(f"BITSOV_EXPECT_NODE_TAG is {expect}, but this checkout bundles box {args.tag}")
    if env.get("BITSOV_BUILD_NETWORK", "signet") != "signet":
        problems.append("a release DMG is for signet only")
    for name in ("VITE_STARTER_BALANCE", "VITE_STARTER_AUTO", "VITE_BETA_SPEND_LIMITS"):
        if env.get(name) != "1":
            problems.append(f"{name} must be exactly 1 for a release DMG")
    if not funding_cap_ok(env.get("VITE_BETA_FUNDING_CAP_SATS", "")):
        problems.append("VITE_BETA_FUNDING_CAP_SATS must be the funding ceiling per box: "
                        f"a whole number of sats from 1 to {OWNER_FUNDING_CAP_SATS}")
    problems += hub_problems(env)
    if args.dirty:
        problems.append("the checkout has uncommitted changes; a release is built from a commit")
    if problems:
        print("RELEASE INPUTS: REFUSED", file=sys.stderr)
        for p in problems:
            print(f"  - {p}", file=sys.stderr)
        return 2
    print(f"RELEASE INPUTS: OK (app {version}, box {args.tag}, hub {env['BITSOV_STARTER_HUB_NODE_ID'][:12]})")
    return 0


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def version_problems(app, version, dmg_name, flags):
    """The drop's version, everywhere a tester sees it: Info.plist, the DMG name, the app."""
    problems = []
    try:
        with (Path(app) / "Contents/Info.plist").open("rb") as f:
            info = plistlib.load(f)
    except (OSError, ValueError, plistlib.InvalidFileException):
        info = None
        problems.append("the built app has no readable Info.plist")
    if info is not None:
        for key in ("CFBundleShortVersionString", "CFBundleVersion"):
            if info.get(key) != version:
                problems.append(f"the built app's Info.plist {key} is {info.get(key)!r}, not BITSOV_APP_VERSION {version!r}")
    if re.fullmatch(rf"BitSov_{re.escape(version)}_(aarch64|x86_64)\.dmg", dmg_name) is None:
        problems.append(f"the DMG would be named {dmg_name!r}, not for version {version!r}")
    # What the app shows, as the frontend recorded it: missing, null or empty is not this version.
    if flags is not None and flags.get("app_version") != version:
        problems.append(f"the app shows version {flags.get('app_version')!r}, not {version!r}")
    return problems


def cmd_inspect(args):
    env = os.environ
    app = Path(args.app)
    problems = []
    binary = app / "Contents/MacOS/bitsov-app"
    data = binary.read_bytes() if binary.is_file() else b""
    if not data:
        problems.append("the app binary is missing")
    for name in HUB:
        if env[name].encode() not in data:
            problems.append(f"the app binary does not carry {name}")
    flags_file = Path(args.dist) / "build-flags.json"
    try:
        flags = json.loads(flags_file.read_text())
    except (OSError, ValueError):
        flags = None
        problems.append("the frontend build wrote no build-flags.json")
    problems += version_problems(app, env["BITSOV_APP_VERSION"], args.dmg_name, flags)
    if flags is not None:
        for key, want in expected_flags(env).items():
            if key == "app_version":
                continue
            if flags.get(key) != want:
                problems.append(f"the frontend was built with {key}={flags.get(key)!r}, not {want!r}")
    box = app / "Contents/MacOS/konsensus"
    if not box.is_file():
        problems.append("the app bundles no box")
    elif sha256(box) != args.box_sha256:
        problems.append(f"the bundled box is not the pinned {args.tag} build")
    if problems:
        print("RELEASE CHECK: FAIL", file=sys.stderr)
        for p in problems:
            print(f"  - {p}", file=sys.stderr)
        return 1
    print(f"RELEASE CHECK: PASS (hub and flags in the app, box {args.tag})")
    return 0


def git(*args):
    return subprocess.run(["git", *args], check=True, text=True, stdout=subprocess.PIPE).stdout.strip()


def cmd_manifest(args):
    env = os.environ
    dmg = Path(args.dmg)
    flags = json.loads((Path(args.dist) / "build-flags.json").read_text())
    rows = [
        ("file", dmg.name),
        ("dmg_sha256", sha256(dmg)),
        ("arch", args.arch),
        ("app_commit", git("rev-parse", "HEAD")),
        ("app_version", env["BITSOV_APP_VERSION"]),
        ("box_version", args.tag),
        ("box_sha256", args.box_sha256),
        ("network", flags["network"]),
        ("hub_id", env["BITSOV_STARTER_HUB_NODE_ID"][:12]),
        ("starter_balance", flags["starter_balance"]),
        ("starter_auto", flags["starter_auto"]),
        ("spend_limits", flags["spend_limits"]),
        ("funding_cap_sats", flags["funding_cap_sats"]),
        ("call_video", flags["call_video"]),
        ("call_seal", flags["call_seal"]),
        ("rail_advanced", flags["rail_advanced"]),
        # What the stapler check found on the finished DMG and app, not what was asked for.
        ("notarized", "yes" if args.stapled == "yes" else "no"),
        ("built", datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d")),
    ]
    text = "".join(f"{k}: {v}\n" for k, v in rows)
    out = Path(str(dmg) + ".manifest.txt")
    out.write_text(text)
    print(f"== manifest ({out.name}) ==")
    print(text, end="")
    return 0


# Lines that say nothing but who signed: dropped whole.
SIGNER_ONLY = re.compile(r"^\s*(Authority|TeamIdentifier|origin)=")
# A certificate name inside any other line: "Kind: Name (TEAM)". Up to the first
# team in brackets, so a quoted name ends where the name does.
SIGNER_NAME = re.compile(
    r"(Developer ID Application|Developer ID Installer|Apple Development|Apple Distribution"
    r"|Mac Developer|3rd Party Mac Developer Application|3rd Party Mac Developer Installer)"
    r": [^\n\"]*?\([A-Z0-9]{10}\)")
TEAM = re.compile(r"\(([A-Z0-9]{10})\)\s*$")


def cmd_redact(_args):
    """The signing log, line by line, without the signing identity or team.

    A failed codesign names the identity at the start of its error: the
    name goes, the reason stays.
    """
    identity = os.environ.get("BITSOV_MAC_SIGNING_IDENTITY", "-").strip()
    named = identity not in ("", "-")
    team = TEAM.search(identity) if named else None
    for line in sys.stdin:
        if SIGNER_ONLY.search(line):
            continue
        if named:
            line = line.replace(identity, "[signing identity]")
        line = SIGNER_NAME.sub("[signing identity]", line)
        if team:
            line = line.replace(team.group(1), "[team]")
        sys.stdout.write(line)
        sys.stdout.flush()
    return 0


def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("inputs")
    p.add_argument("--tag", required=True)
    p.add_argument("--base-version", required=True)
    p.add_argument("--dirty", action="store_true")
    p = sub.add_parser("inspect")
    p.add_argument("--app", required=True)
    p.add_argument("--dist", required=True)
    p.add_argument("--tag", required=True)
    p.add_argument("--box-sha256", required=True)
    p.add_argument("--dmg-name", required=True)
    p = sub.add_parser("manifest")
    p.add_argument("--dmg", required=True)
    p.add_argument("--dist", required=True)
    p.add_argument("--arch", required=True)
    p.add_argument("--tag", required=True)
    p.add_argument("--box-sha256", required=True)
    p.add_argument("--stapled", choices=("yes", "no"), required=True)
    sub.add_parser("redact")
    args = parser.parse_args()
    return {"inputs": cmd_inputs, "inspect": cmd_inspect, "manifest": cmd_manifest, "redact": cmd_redact}[args.cmd](args)


if __name__ == "__main__":
    sys.exit(main())
