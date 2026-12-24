#!/usr/bin/env python3
"""Sign a package that is already built: real script, fake macOS tools."""
import datetime
import hashlib
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
IDENTITY = "Developer ID Application: Test (ABCDE12345)"

# Only macOS commands are replaced. The script, checksum and entitlement check are real.
TOOLS = r'''#!/usr/bin/env python3
import json, os, pathlib, plistlib, shutil, sys
name, args = pathlib.Path(sys.argv[0]).name, sys.argv[1:]
scenario = os.environ["SCENARIO"]
with open(os.environ["TRACE"], "a") as trace:
    trace.write(json.dumps([name, args]) + "\n")
if name == "hdiutil":
    if args[0] == "attach":
        assert "-readonly" in args and "-nobrowse" in args, args
        mount = pathlib.Path(args[args.index("-mountpoint") + 1])
        for app in {"no-app": [], "two-apps": ["One", "Two"]}.get(scenario, ["BitSov Beta"]):
            contents = mount / (app + ".app") / "Contents"
            (contents / "MacOS").mkdir(parents=True)
            for binary in ("bitsov-app", "konsensus"):
                (contents / "MacOS" / binary).write_text("code")
            with (contents / "Info.plist").open("wb") as f:
                plistlib.dump({"CFBundleIdentifier": "org.example.client"}, f)
    elif args[0] == "detach":
        for child in pathlib.Path(args[1]).iterdir():
            shutil.rmtree(child)
    elif args[0] == "create":
        source = pathlib.Path(args[args.index("-srcfolder") + 1])
        apps = [p for p in source.iterdir() if p.suffix == ".app"]
        assert len(apps) == 1, "image needs one app"
        assert sorted(p.name for p in source.iterdir()) == [".DS_Store", ".background", "Applications", apps[0].name], "the app, the link and the layout only"
        assert os.readlink(source / "Applications") == "/Applications"
        assert (apps[0] / "Contents/_CodeSignature/CodeResources").is_file(), "image made before signing"
        pathlib.Path(args[-1]).write_text("signed image")
    elif args[0] != "verify":
        sys.exit("unexpected hdiutil operation: " + repr(args))
    elif scenario == "verify-fail":
        sys.exit(32)
elif name == "ditto":
    if args[0] == "-c":
        pathlib.Path(args[-1]).write_text("notary upload")
    else:
        shutil.copytree(args[0], args[1])
elif name == "file":
    print("Mach-O" if pathlib.Path(args[-1]).parent.name == "MacOS" else "data")
elif name == "plutil":
    with open(args[-1], "rb") as f:
        print(plistlib.load(f)[args[1]])
elif name == "security":
    shutil.copyfile(args[args.index("-i") + 1], args[args.index("-o") + 1])
elif name == "codesign":
    target = pathlib.Path(args[-1])
    if "--sign" in args:
        if target.suffix == ".dmg" and scenario == "image-sign-fail":
            sys.exit(40)
        assert "mount" not in target.parts, "signed inside the tested image"
        if target.suffix == ".app":
            (target / "Contents/_CodeSignature").mkdir(exist_ok=True)
            (target / "Contents/_CodeSignature/CodeResources").write_text("seal")
    elif args[0] == "-dv":
        print("TeamIdentifier=ABCDE12345", file=sys.stderr)
    elif any(a.startswith("--extract-certificates") for a in args):
        # Real codesign takes the prefix only as --extract-certificates=PREFIX; a
        # separate word is read as the file to display and fails.
        if "--extract-certificates" in args:
            sys.exit(1)
        prefix = next(a for a in args if a.startswith("--extract-certificates=")).split("=", 1)[1]
        pathlib.Path(prefix + "0").write_bytes(b"synthetic certificate")
elif name == "spctl":
    sys.exit(0 if os.environ["BITSOV_MAC_NOTARY_PROFILE"] else 3)
elif name == "xcrun":
    if args[-1].endswith(".dmg") and scenario == "image-staple-fail" or \
            args[0] == "notarytool" and args[2].endswith(".dmg") and scenario == "image-notary-fail":
        sys.exit(42)
else:
    sys.exit("forbidden command: " + name)
'''


class SignBuiltAppTests(unittest.TestCase):
    def run_sign(self, scenario="success", sha=None, identity=IDENTITY, notary="", output="signed.dmg", extra=(), direct=False):
        with tempfile.TemporaryDirectory(prefix="sign mac test ") as tmp:
            root = Path(tmp)
            (root / "scripts").mkdir()
            (root / "src-tauri").mkdir()
            for name in ("sign-mac-app.sh", "mac-keychain-entitlements.py", "mac_dmg_layout.py"):
                shutil.copy2(ROOT / "scripts" / name, root / "scripts" / name)
            shutil.copy2(ROOT / "src-tauri/Entitlements.plist", root / "src-tauri/Entitlements.plist")
            (root / "p.provisionprofile").write_bytes(plistlib.dumps({
                "TeamIdentifier": ["ABCDE12345"], "Platform": ["OSX"],
                "ExpirationDate": datetime.datetime(2099, 1, 1), "ProvisionsAllDevices": True,
                "DeveloperCertificates": [b"synthetic certificate"],
                "Entitlements": {"com.apple.application-identifier": "ABCDE12345.org.example.*",
                                 "com.apple.developer.team-identifier": "ABCDE12345",
                                 "keychain-access-groups": ["ABCDE12345.*"]}}))
            tested = root / "tested.dmg"
            tested.write_bytes(b"tested image")
            fakebin = root / "fakebin"
            fakebin.mkdir()
            for name in ("hdiutil", "ditto", "file", "plutil", "security", "codesign", "spctl", "xcrun", "open"):
                (fakebin / name).write_text(TOOLS)
                (fakebin / name).chmod(0o755)
            trace = root / "trace"
            env = dict(os.environ, PATH=f"{fakebin}:{os.environ['PATH']}", TRACE=str(trace), SCENARIO=scenario,
                       BITSOV_MAC_SIGNING_IDENTITY=identity, BITSOV_MAC_NOTARY_PROFILE=notary,
                       BITSOV_MAC_PROVISION_PROFILE="p.provisionprofile")
            env.pop("BITSOV_MAC_ENTITLEMENTS", None)
            sha = hashlib.sha256(b"tested image").hexdigest() if sha is None else sha
            source = ["--from-dmg", "tested.dmg"] + (["--sha256", sha] if sha else [])
            if direct:
                source = ["--app", "Built.app"]
                (root / "Built.app/Contents/MacOS").mkdir(parents=True)
                (root / "Built.app/Contents/MacOS/bitsov-app").write_text("code")
                (root / "Built.app/Contents/Info.plist").write_bytes(
                    plistlib.dumps({"CFBundleIdentifier": "org.example.client"}))
            result = subprocess.run(
                ["bash", "scripts/sign-mac-app.sh", "--work-dir", "new/work"] + source
                + (["--dmg", output] if output else []) + list(extra),
                cwd=root, env=env, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
            events = [json.loads(line) for line in trace.read_text().splitlines()] if trace.exists() else []
            self.assertEqual(tested.read_bytes(), b"tested image", "the tested image changed")
            signed = root / "signed.dmg"
            return result, events, signed.read_text() if signed.exists() else None

    def assert_refused(self, message, **kwargs):
        result, events, image = self.run_sign(**kwargs)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn(message, result.stdout)
        self.assertIsNone(image)
        self.assertFalse(any(e[0] == "codesign" for e in events), events)
        return events

    def test_signs_the_app_from_the_tested_image(self):
        result, events, image = self.run_sign(notary="test-profile")
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertEqual(image, "signed image")
        self.assertIn(hashlib.sha256(b"signed image").hexdigest(), result.stdout)
        signs = [e[1] for e in events if e[0] == "codesign" and "--sign" in e[1]]
        self.assertTrue(all(s[s.index("--sign") + 1] == IDENTITY for s in signs))
        self.assertTrue(signs[0][-1].endswith("/konsensus"), signs)
        self.assertEqual(signs[-1][-1], "signed.dmg")
        self.assertIn("--entitlements", signs[-2])
        steps = [(e[0], e[1][0]) for e in events]
        self.assertLess(steps.index(("hdiutil", "detach")), steps.index(("codesign", "--force")))
        self.assertLess(steps.index(("xcrun", "stapler")), steps.index(("hdiutil", "create")))
        self.assertEqual([e[1][-1] for e in events if e[0] == "xcrun" and e[1][0] == "stapler"][-1], "signed.dmg")

    def test_signs_an_app_in_place_with_a_new_work_directory(self):
        result, _, image = self.run_sign(direct=True)
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertEqual(image, "signed image")

    def test_wrong_or_missing_checksum_is_refused_before_opening_the_image(self):
        for sha, message in (("0" * 64, "checksum mismatch"), ("", "requires --sha256"), ("ABC", "requires --sha256")):
            with self.subTest(sha=sha):
                events = self.assert_refused(message, sha=sha)
                self.assertFalse(any(e[0] == "hdiutil" for e in events))

    def test_image_must_hold_exactly_one_app(self):
        for scenario, found in (("no-app", "found 0"), ("two-apps", "found 2")):
            with self.subTest(scenario=scenario):
                events = self.assert_refused(found, scenario=scenario)
                self.assertEqual(events[-1][1][0], "detach")

    def test_a_late_failure_leaves_no_image_that_looks_finished(self):
        for scenario in ("image-sign-fail", "image-notary-fail", "image-staple-fail", "verify-fail"):
            with self.subTest(scenario=scenario):
                result, events, image = self.run_sign(scenario, notary="test-profile")
                self.assertNotEqual(result.returncode, 0, result.stdout)
                self.assertTrue(any(e[0] == "hdiutil" and e[1][0] == "create" for e in events), events)
                self.assertNotIn("SIGN: PASS", result.stdout)
                self.assertIsNone(image)

    def test_needs_an_identity_and_a_new_output(self):
        self.assert_refused("requires a Developer ID", identity="-")
        self.assert_refused("requires --dmg", output="")
        self.assert_refused("already exists", output="tested.dmg")
        self.assert_refused("either --app or --from-dmg", extra=("--app", "Other.app"))


if __name__ == "__main__":
    unittest.main()
