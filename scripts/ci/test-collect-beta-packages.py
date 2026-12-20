#!/usr/bin/env python3
"""The collector accepts one complete set and refuses anything else."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).with_name("collect-beta-packages.py")
SHA = "ab" * 20
FILES = {
    f"bitsov-unsigned-macos-arm64-{SHA}": ["BitSov_1_arm64.dmg", "BitSov-unsigned-macos-arm64.app.zip"],
    f"bitsov-unsigned-macos-x86_64-remote-only-{SHA}": ["BitSov_1_x86_64.dmg", "a.app.zip", "build-info.txt"],
    f"bitsov-unsigned-windows-x64-remote-only-{SHA}": ["BitSov-setup.exe", "build-info.txt"],
    f"bitsov-preview-linux-x86_64-{SHA}": ["BitSov.AppImage", "bitsov.deb"],
    f"bitsov-preview-android-arm64-{SHA}": ["BitSov-preview.apk"],
}


class Collect(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root, self.out = Path(temp.name, "in"), Path(temp.name, "out")
        for folder, names in FILES.items():
            path = self.root / folder
            path.mkdir(parents=True)
            for name in names:
                (path / name).write_text(f"{folder}/{name}")
            self.relist(path)

    def relist(self, path, prefix=""):
        names = sorted(p.name for p in path.iterdir() if p.name != "SHA256SUMS")
        (path / "SHA256SUMS").write_text("".join(
            f"{hashlib.sha256((path / n).read_bytes()).hexdigest()}  {prefix}{n}\n" for n in names))

    def folder(self, part):
        return next(p for p in self.root.iterdir() if part in p.name)

    def run_it(self, sha=SHA):
        return subprocess.run([sys.executable, SCRIPT, "--source-sha", sha, self.root, self.out],
                              capture_output=True, text=True)

    def refused(self, text):
        result = self.run_it()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(text, result.stderr)
        self.assertFalse((self.out / "SHA256SUMS").exists())

    def test_a_complete_set_gets_one_matching_list(self):
        self.relist(self.folder("x86_64-remote"), "./")  # the Intel job writes ./ names
        result = self.run_it()
        self.assertEqual(result.returncode, 0, result.stderr)
        lines = dict(reversed(line.split("  ")) for line in (self.out / "SHA256SUMS").read_text().splitlines())
        self.assertEqual(set(lines), {p.name for p in self.out.iterdir()} - {"SHA256SUMS"})
        for name, digest in lines.items():
            self.assertEqual(hashlib.sha256((self.out / name).read_bytes()).hexdigest(), digest)
        manifest = json.loads((self.out / "packages.json").read_text())
        self.assertEqual((manifest["source_sha"], manifest["signed"], len(manifest["packages"])), (SHA, False, 6))

    def test_an_altered_package_is_refused(self):
        for part, name in (("windows", "BitSov-setup.exe"), ("macos-arm64", "BitSov_1_arm64.dmg"), ("android", "BitSov-preview.apk")):
            with self.subTest(part):
                path = self.folder(part) / name
                original = path.read_text()
                path.write_text("altered")
                self.refused("does not match its checksum")
                path.write_text(original)
                shutil.rmtree(self.out)

    def test_an_unlisted_file_is_refused(self):
        (self.folder("linux") / "extra.txt").write_text("extra")
        self.refused("not in its checksum list")

    def test_a_missing_checksum_list_is_refused(self):
        (self.folder("android") / "SHA256SUMS").unlink()
        self.refused("its checksum list is missing")

    def test_a_missing_package_is_refused(self):
        (self.folder("android") / "BitSov-preview.apk").unlink()
        self.relist(self.folder("android"))
        self.refused("expected one *.apk, found 0")

    def test_two_packages_for_one_platform_are_refused(self):
        (self.folder("macos-arm64") / "second.dmg").write_text("second")
        self.relist(self.folder("macos-arm64"))
        self.refused("expected one *.dmg, found 2")

    def test_a_package_from_another_commit_is_refused(self):
        folder = self.folder("android")
        folder.rename(folder.with_name(folder.name.replace(SHA, "cd" * 20)))
        self.refused("android-arm64: no artifact")


if __name__ == "__main__":
    unittest.main()
