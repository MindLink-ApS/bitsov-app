#!/usr/bin/env python3
"""Collect one commit's test packages into one folder with one checksum list.

Usage: collect-beta-packages.py --source-sha <40-hex> <artifacts-dir> <new-out-dir>

<artifacts-dir> holds one folder per packaging artifact. Each package must be
present exactly once, and every checksum list that came with a package must
still match. Anything missing, extra or altered stops the run.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import sys

# platform, artifact folder, package pattern, published name, carries its own SHA256SUMS
PACKAGES = [
    ("macos-arm64", "bitsov-unsigned-macos-arm64-{sha}", "*.dmg", "BitSov-beta-signet-macos-arm64-{short}.dmg", False),
    ("macos-x86_64", "bitsov-unsigned-macos-x86_64-remote-only-{sha}", "*.dmg", "BitSov-beta-signet-macos-x86_64-{short}.dmg", True),
    ("windows-x64", "bitsov-unsigned-windows-x64-remote-only-{sha}", "*-setup.exe", "BitSov-beta-signet-windows-x64-{short}-setup.exe", True),
    ("linux-x86_64-appimage", "bitsov-preview-linux-x86_64-{sha}", "*.AppImage", "BitSov-beta-signet-linux-x86_64-{short}.AppImage", True),
    ("linux-x86_64-deb", "bitsov-preview-linux-x86_64-{sha}", "*.deb", "BitSov-beta-signet-linux-x86_64-{short}.deb", True),
    ("android-arm64", "bitsov-preview-android-arm64-{sha}", "*.apk", "BitSov-beta-signet-android-arm64-{short}.apk", False),
]


def sha256(path):
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def check_list(folder):
    """Every listed file matches, and nothing in the folder is unlisted."""
    listed = set()
    for line in (folder / "SHA256SUMS").read_text().splitlines():
        match = re.fullmatch(r"([0-9a-f]{64}) [ *](?:\./)?([^/]+)", line)
        if not match:
            sys.exit(f"{folder.name}: unreadable checksum line")
        path = folder / match[2]
        if not path.is_file() or sha256(path) != match[1]:
            sys.exit(f"{folder.name}: {match[2]} does not match its checksum")
        listed.add(match[2])
    extra = {p.name for p in folder.iterdir()} - listed - {"SHA256SUMS"}
    if extra:
        sys.exit(f"{folder.name}: not in its checksum list: {', '.join(sorted(extra))}")


def collect(source_sha, artifacts, out):
    if not re.fullmatch(r"[0-9a-f]{40}", source_sha):
        sys.exit("--source-sha needs 40 hex characters")
    out.mkdir()
    rows = []
    for platform, folder_name, pattern, name, has_list in PACKAGES:
        folder = artifacts / folder_name.format(sha=source_sha)
        if not folder.is_dir():
            sys.exit(f"{platform}: no artifact {folder.name}")
        if has_list:
            if not (folder / "SHA256SUMS").is_file():
                sys.exit(f"{platform}: its checksum list is missing")
            check_list(folder)
        found = sorted(folder.glob(pattern))
        if len(found) != 1:
            sys.exit(f"{platform}: expected one {pattern}, found {len(found)}")
        target = out / name.format(short=source_sha[:12])
        shutil.copyfile(found[0], target)
        rows.append({"platform": platform, "file": target.name,
                     "bytes": target.stat().st_size, "sha256": sha256(target)})
    (out / "packages.json").write_text(json.dumps(
        {"source_sha": source_sha, "network": "signet", "signed": False, "packages": rows}, indent=2) + "\n")
    names = [row["file"] for row in rows] + ["packages.json"]
    (out / "SHA256SUMS").write_text("".join(f"{sha256(out / name)}  {name}\n" for name in names))
    return rows


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--source-sha", required=True)
    parser.add_argument("artifacts", type=Path)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    for row in collect(args.source_sha, args.artifacts, args.out):
        print(f"{row['sha256']}  {row['file']}")
