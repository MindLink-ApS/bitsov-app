#!/usr/bin/env python3
"""Exercise the real packaging script without builds, downloads, mounts or ports."""
import datetime
import hashlib
import json
import os
import plistlib
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

from sidecar_test_support import PAYLOAD, ReleaseFixture

ROOT = Path(__file__).resolve().parents[1]
APP = Path("src-tauri/target/release/bundle/macos/BitSov.app")
DMG = Path("src-tauri/target/release/bundle/dmg/BitSov_0.0.1_aarch64.dmg")
EARLIER = Path("src-tauri/target/release/bundle/dmg/BitSov_0.0.0_aarch64.dmg")

# Only external build/macOS commands are replaced. The package script, bundle
# checker, filesystem operations, and config version lookup are real.
STUB = r'''#!/usr/bin/env python3
import json, os, pathlib, plistlib, shutil, sys
name = pathlib.Path(sys.argv[0]).name
args = sys.argv[1:]
scenario = os.environ["SCENARIO"]
with open(os.environ["TRACE"], "a") as f:
    f.write(json.dumps([name, args, os.environ.get("CI"),
                       os.environ.get("TAURI_BUNDLER_DMG_IGNORE_CI"),
                       os.environ.get("CARGO_TARGET_DIR"),
                       os.environ.get("VITE_CALL_SEAL"),
                       os.environ.get("BITSOV_BUILD_NETWORK"),
                       os.environ.get("VITE_STARTER_BALANCE"),
                       os.environ.get("VITE_STARTER_AUTO")]) + "\n")
app = pathlib.Path(os.environ.get("STUB_APP", "src-tauri/target/release/bundle/macos/BitSov.app"))
dmg = pathlib.Path(os.environ.get("STUB_DMG", "src-tauri/target/release/bundle/dmg/BitSov_0.0.1_aarch64.dmg"))
release = os.environ.get("BITSOV_RELEASE") == "1"
HUB = ("BITSOV_STARTER_HUB_NODE_ID", "BITSOV_STARTER_HUB_ADDR", "BITSOV_STARTER_HUB_LN_PUBKEY", "BITSOV_STARTER_HUB_LN_ADDR")
if name == "uname":
    print("Darwin" if args == ["-s"] else "arm64")
elif name == "npm":
    if args == ["ci", "--ignore-scripts", "--no-audit", "--no-fund"]:
        sys.exit(17 if scenario == "install-fail" else 0)
    assert args in (["run", "tauri", "--", "build", "--bundles", "app",
                     "--no-sign", "--ci", "--features", "local-owner-ceremony", "--", "--locked"],
                    ["run", "tauri", "--", "build", "--bundles", "app",
                     "--no-sign", "--ci", "--features", "local-owner-ceremony,call-seal",
                     "--", "--locked"],
                    ["run", "tauri", "--", "build", "--bundles", "app",
                     "--no-sign", "--ci", "--config", "src-tauri/tauri.beta.conf.json",
                     "--features", "local-owner-ceremony", "--", "--locked"],
                    ["run", "tauri", "--", "build", "--bundles", "app",
                     "--no-sign", "--ci", "--config", "src-tauri/tauri.beta.conf.json",
                     "--config", "src-tauri/target/release-version.conf.json",
                     "--features", "local-owner-ceremony", "--", "--locked"]), args
    if release:
        assert json.loads(pathlib.Path("src-tauri/target/release-version.conf.json").read_text()) == {
            "version": os.environ["BITSOV_APP_VERSION"]}
    assert not app.exists() and not dmg.exists(), "stale bundle survived"
    if scenario == "compile-fail":
        print("compilation failed", file=sys.stderr)
        sys.exit(23)
    (app / "Contents/MacOS").mkdir(parents=True)
    (app / "Contents/Resources").mkdir()
    binary = app / "Contents/MacOS/bitsov-app"
    # The Rust build compiles the starter hub in (local_owner.rs option_env!): unless this scenario drops it.
    carried = "".join(os.environ.get(n, "") + "\n" for n in HUB) if scenario != "hub-miss" else ""
    binary.write_text("#!/bin/sh\necho APP_LAUNCHED >> \"$TRACE\"\nexit 99\n# " + carried)
    binary.chmod(0o755)
    import shutil
    shutil.copy2("src-tauri/bin/konsensus-aarch64-apple-darwin", app / "Contents/MacOS/konsensus")
    shutil.copy2("src-tauri/bin/bitsov-mcp-aarch64-apple-darwin", app / "Contents/MacOS/bitsov-mcp")
    (app / "Contents/Resources/icon.icns").write_bytes(b"icns")
    (app / "Contents/Resources/da.lproj").mkdir()
    (app / "Contents/Resources/da.lproj/InfoPlist.strings").write_text('"NSMicrophoneUsageDescription" = "x";\n')
    # Tauri writes the configured version (the release config's, for a release) into Info.plist.
    version = json.loads(pathlib.Path("src-tauri/tauri.conf.json").read_text())["version"]
    if release:
        version = json.loads(pathlib.Path("src-tauri/target/release-version.conf.json").read_text())["version"]
    if scenario == "plist-version-wrong":
        version = "0.0.1"
    with (app / "Contents/Info.plist").open("wb") as f:
        plistlib.dump({"LSMinimumSystemVersion": "11.0", "CFBundleIdentifier": "org.example.client",
                       "CFBundleShortVersionString": version, "CFBundleVersion": version}, f)
    pathlib.Path("dist").mkdir(exist_ok=True)
    pathlib.Path("dist/index.html").write_text("release")
    flags_file = pathlib.Path("dist/build-flags.json")
    if flags_file.exists():
        flags_file.unlink()
    # As vite.config.ts releaseBuildFlags writes it for a release build.
    if release and scenario != "flags-miss":
        e = os.environ
        cap = e.get("VITE_BETA_FUNDING_CAP_SATS", "")
        flags_file.write_text(json.dumps({
            "app_version": {"shows-version-wrong": "0.4.1", "shows-version-null": None, "shows-version-empty": ""}.get(
                scenario, e.get("BITSOV_APP_VERSION", "")), "network": e.get("BITSOV_BUILD_NETWORK", ""),
            "starter_balance": "1" if e.get("VITE_STARTER_BALANCE") == "1" else "0",
            "starter_auto": "1" if e.get("VITE_STARTER_AUTO") == "1" else "0",
            "spend_limits": "1" if e.get("VITE_BETA_SPEND_LIMITS") == "1" and scenario != "flags-wrong" else "0",
            "funding_cap_sats": cap if cap.isdigit() and not cap.startswith("0") else "",
            "call_video": "node" if e.get("VITE_CALL_VIDEO") == "node" else "off",
            "call_seal": "sealed" if e.get("VITE_CALL_SEAL") == "sealed" else "off",
            "rail_advanced": "off" if e.get("VITE_RAIL_ADVANCED") in ("0", "off") else "on"}))
        if scenario == "shows-version-absent":
            written = json.loads(flags_file.read_text())
            del written["app_version"]
            flags_file.write_text(json.dumps(written))
    if scenario == "invalid-app":
        binary.unlink()
    framework = app / "Contents/Frameworks/Example.framework/Versions/A"
    framework.mkdir(parents=True)
    (framework / "Example").write_bytes(b"framework code")
    (framework / "Resources").mkdir()
    (framework / "Resources/data.txt").write_text("resource")
    (framework.parent / "Current").symlink_to("A", target_is_directory=True)
    (framework.parent.parent / "Example").symlink_to("Versions/Current/Example")
    (framework.parent.parent / "Resources").symlink_to("Versions/Current/Resources", target_is_directory=True)
    if scenario == "other-bundle-fail":
        sys.exit(24)
elif name == "hdiutil":
    # The DMG is made in a private staging folder under this build's own name.
    is_dmg = lambda p: pathlib.Path(p).name == dmg.name
    if args == ["info"]:
        print("framework       : 999")
        if scenario == "volume-mounted":
            print("/dev/disk9s1\tApple_HFS\t/Volumes/BitSov")
        if scenario == "check-stuck":
            # An earlier check that could not detach, at its own folder in this target.
            print("/dev/disk9s1\tApple_HFS\t" + os.getcwd() + "/src-tauri/target/image-check-stuck1")
    elif args[0] == "create":
        image = pathlib.Path(args[args.index("-srcfolder") + 1])
        # The app, the link and the window's picture and layout: nothing else.
        assert sorted(p.name for p in image.iterdir()) == [".DS_Store", ".background", "Applications", app.name], args
        assert os.readlink(image / "Applications") == "/Applications"
        assert args[args.index("-format") + 1] == "UDZO", args
        assert args[args.index("-volname") + 1] == "BitSov", args
        out = pathlib.Path(args[-1])
        assert is_dmg(out) and out.parent.name.startswith("dmg-stage."), args
        assert out.parent.parent.exists() and (out.parent.stat().st_mode & 0o077) == 0, "staging is not private"
        assert not out.exists(), "stale DMG survived"
        assert not dmg.exists(), "stale DMG survived"
        assert app.is_dir()
        if scenario == "create-fail":
            sys.exit(31)
        assert pathlib.Path("verified-app").exists(), "DMG created before strict verification"
        out.write_text("verified image")
        # What a mount of this image shows, for the release check.
        tree = pathlib.Path(str(out) + ".tree")
        shutil.copytree(image, tree, symlinks=True)
        if scenario == "image-extra":
            (tree / "Read me.txt").write_text("extra")
        elif scenario == "image-link-elsewhere":
            (tree / "Applications").unlink()
            (tree / "Applications").symlink_to("/System/Applications")
        elif scenario == "image-no-layout":
            (tree / ".DS_Store").unlink()
    elif args[0] == "attach":
        assert "-readonly" in args and "-nobrowse" in args and is_dmg(args[-1]), args
        if scenario == "attach-fail":
            sys.exit(1)
        mount = pathlib.Path(args[args.index("-mountpoint") + 1])
        shutil.copytree(args[-1] + ".tree", mount, symlinks=True, dirs_exist_ok=True)
        stop = {"term-while-attached": "SIGTERM", "int-while-attached": "SIGINT", "hup-while-attached": "SIGHUP"}.get(scenario)
        if stop:
            # Cancelled while the image is mounted: the check itself gets the signal.
            import signal
            os.kill(os.getppid(), getattr(signal, stop))
        if scenario == "hup-job-while-attached":
            # A closed terminal: HUP to the whole job, the package script included.
            import signal
            signal.signal(signal.SIGHUP, signal.SIG_IGN)
            os.killpg(os.getpgid(0), signal.SIGHUP)
    elif args[0] == "detach" and scenario == "hup-job-while-attached" and not pathlib.Path("hup-detached").exists():
        import time
        time.sleep(1)
        staged = list(pathlib.Path("src-tauri/target").glob("dmg-stage.*/" + dmg.name))
        pathlib.Path("hup-detached").write_text("staged image present" if staged else "staged image gone")
        for child in pathlib.Path(args[1]).iterdir():
            if child.is_dir() and not child.is_symlink():
                shutil.rmtree(child)
            else:
                child.unlink()
    elif args[0] == "detach" and scenario == "detach-stuck":
        print("hdiutil: couldn't eject - Resource busy", file=sys.stderr)
        sys.exit(16)
    elif args[0] == "detach":
        for child in pathlib.Path(args[1]).iterdir():
            if child.is_dir() and not child.is_symlink():
                shutil.rmtree(child)
            else:
                child.unlink()
    elif args[0] == "verify" and len(args) == 2 and is_dmg(args[1]):
        assert pathlib.Path(args[1]).stat().st_size
        if scenario == "verify-fail":
            sys.exit(32)
    else:
        sys.exit("unexpected hdiutil operation: " + repr(args))
elif name == "plutil":
    with open(args[-1], "rb") as f:
        p = plistlib.load(f)
    if args[0] == "-extract":
        print(p[args[1]])
elif name == "file":
    if args[0] == "-b":
        print("Mach-O 64-bit executable arm64" if pathlib.Path(args[-1]).name in
              ("bitsov-app", "konsensus", "bitsov-mcp", "Example") else "data")
elif name == "codesign":
    if "--sign" in args:
        assert "--force" in args and "--deep" not in args, args
        if scenario == "sign-fail":
            sys.exit(40)
        target = pathlib.Path(args[-1])
        if target == app:
            if scenario != "missing-seal":
                (app / "Contents/_CodeSignature").mkdir(exist_ok=True)
                (app / "Contents/_CodeSignature/CodeResources").write_text("sealed resources")
        elif target.name == "konsensus":
            # Signing changes bytes: the source hash check must precede this.
            with target.open("ab") as f:
                f.write(b"signature")
    elif args == ["-dv", "--verbose=4", str(app)]:
        print("TeamIdentifier=ABCDE12345", file=sys.stderr)
    elif args[:2] == ["-d", "--verbose=2"] and len(args) == 3:
        # The release check's own read of each signed item's team.
        target = pathlib.Path(args[2])
        other = ((scenario == "other-team" and target == app)
                 or (scenario == "other-team-inner" and target.name == "konsensus")
                 or (scenario == "other-team-dmg" and target.name == dmg.name))
        print("Identifier=org.example.client", file=sys.stderr)
        print("TeamIdentifier=" + ("ZYXWV98765" if other else "ABCDE12345"), file=sys.stderr)
    elif args[:1] == ["-dvv"]:
        identity = os.environ.get("BITSOV_MAC_SIGNING_IDENTITY", "-")
        print("Identifier=org.example.client", file=sys.stderr)
        print("Authority=" + ("adhoc" if identity == "-" else identity), file=sys.stderr)
        print("TeamIdentifier=ABCDE12345", file=sys.stderr)
    elif any(a.startswith("--extract-certificates") for a in args):
        # Real codesign takes the prefix only as --extract-certificates=PREFIX; a
        # separate word is read as the file to display and fails.
        if "--extract-certificates" in args:
            sys.exit(1)
        prefix = next(a for a in args if a.startswith("--extract-certificates=")).split("=", 1)[1]
        pathlib.Path(prefix + "0").write_bytes(b"synthetic certificate")
    elif "--verify" in args:
        assert "--deep" in args and "--strict" in args, args
        if scenario == "signature-invalid":
            sys.exit(41)
        assert (app / "Contents/_CodeSignature/CodeResources").is_file()
        if os.environ.get("BITSOV_MAC_SIGNING_IDENTITY") != "-":
            assert (app / "Contents/embedded.provisionprofile").is_file()
        pathlib.Path("verified-app").touch()
elif name == "cargo":
    # Only the MCP shim, built from this checkout for the package's target.
    assert args[:5] == ["build", "--locked", "--release", "--manifest-path", "src-tauri/Cargo.toml"], args
    assert args[5:8] == ["-p", "bitsov-mcp", "--target"] and len(args) == 9, args
    built = pathlib.Path(os.environ["CARGO_TARGET_DIR"]) / args[8] / "release/bitsov-mcp"
    built.parent.mkdir(parents=True, exist_ok=True)
    built.write_bytes(b"fake shim " + args[8].encode())
    built.chmod(0o755)
elif name == "security":
    assert args[:2] == ["cms", "-D"], args
    pathlib.Path(args[args.index("-o") + 1]).write_bytes(pathlib.Path(args[args.index("-i") + 1]).read_bytes())
elif name == "spctl":
    assert args == ["-a", "-vv", "-t", "exec", str(app)], args
    if os.environ["BITSOV_MAC_NOTARY_PROFILE"] and scenario != "gatekeeper-fail":
        print("accepted", file=sys.stderr)
        print("source=Notarized Developer ID", file=sys.stderr)
        print("origin=" + os.environ["BITSOV_MAC_SIGNING_IDENTITY"], file=sys.stderr)
        sys.exit(0)
    print("rejected (ad-hoc signature)", file=sys.stderr)
    sys.exit(3)
elif name == "ditto":
    if args[0] == "-c":
        pathlib.Path(args[-1]).write_text("notary upload")
    else:
        assert args[0] == str(app), args
        shutil.copytree(args[0], args[1], symlinks=True)
elif name == "xcrun":
    if args[:2] == ["stapler", "validate"] and scenario == "term-before-manifest":
        # Ctrl-C or a stopped job, after every check and before the manifest.
        import signal
        os.kill(os.getppid(), signal.SIGTERM)
        sys.exit(65)
    if args[:2] == ["stapler", "validate"]:
        # A ticket is there only after a notarization that stapled it.
        stapled = os.environ.get("BITSOV_MAC_NOTARY_PROFILE") and scenario != "not-stapled"
        sys.exit(0 if stapled else 65)
    if scenario == "notary-fail":
        sys.exit(42)
elif name not in ("otool",):
    sys.exit("forbidden command: " + name)
'''


class PackagingTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.fixture = ReleaseFixture()

    @classmethod
    def tearDownClass(cls):
        cls.fixture.close()

    def run_package(self, scenario, dmg=True, signing_env=None, call_seal=False, call_seal_env=None, beta=False, network_env=None, starter_env=None,
                    release=False, release_env=None, dirty=False, keep=None, prepare=None):
        with tempfile.TemporaryDirectory(prefix="package mac test ") as tmp:
            root = Path(tmp)
            (root / "scripts").mkdir()
            for name in ("package-mac.sh", "sign-mac-app.sh", "check-mac-bundle.sh", "mac-keychain-entitlements.py", "release-mac.py",
                         "mac_dmg_layout.py"):
                shutil.copy2(ROOT / "scripts" / name, root / "scripts" / name)
            fixture_env = self.fixture.prepare(root)
            (root / "src-tauri/bin").mkdir(parents=True)
            shutil.copy2(ROOT / "src-tauri/tauri.conf.json", root / "src-tauri/tauri.conf.json")
            shutil.copy2(ROOT / "src-tauri/Entitlements.plist", root / "src-tauri/Entitlements.plist")
            profile = {"TeamIdentifier": ["ABCDE12345"], "Platform": ["OSX"],
                       "ExpirationDate": datetime.datetime(2099, 1, 1),
                       "ProvisionsAllDevices": True, "DeveloperCertificates": [b"synthetic certificate"],
                       "Entitlements": {"com.apple.application-identifier": "ABCDE12345.org.example.*",
                                        "com.apple.developer.team-identifier": "ABCDE12345",
                                        "keychain-access-groups": ["ABCDE12345.*"]}}
            if scenario == "wrong-certificate":
                profile["DeveloperCertificates"] = [b"another certificate"]
            (root / "profile.provisionprofile").write_bytes(plistlib.dumps(profile))
            sidecar = root / "src-tauri/bin/konsensus-aarch64-apple-darwin"
            sidecar.write_bytes(b"stray binary" if scenario == "bad-sidecar" else PAYLOAD)
            sidecar.chmod(0o755)
            if scenario == "extra-sidecar":
                (sidecar.parent / "konsensus-x86_64-apple-darwin").write_bytes(b"stray binary")
            # Stale outputs must never let an unsuccessful build pass: this build's own name.
            own = DMG
            if release:
                own = DMG.parent / f"BitSov_{(release_env or {}).get('BITSOV_APP_VERSION', '')}_aarch64.dmg"
            (root / APP).mkdir(parents=True)
            (root / own).parent.mkdir(parents=True)
            (root / own).write_text("stale image")
            # An earlier good DMG under another name: never touched by this build.
            (root / EARLIER).write_text("earlier good image")
            if prepare is not None:
                prepare(root)
            if scenario == "logging-fail":
                (root / "src-tauri/target/package-mac.log").mkdir()
            fakebin = root / "fakebin"
            for name in ("uname", "npm", "hdiutil", "plutil", "file", "otool", "codesign", "spctl", "ditto", "xcrun", "security",
                         "open", "osascript", "vite", "curl", "cargo"):
                tool = fakebin / name
                tool.write_text(STUB)
                tool.chmod(0o755)
            trace = root / "trace.jsonl"
            env = dict(fixture_env, TRACE=str(trace),
                       SCENARIO=scenario, CI="false", TAURI_BUNDLER_DMG_IGNORE_CI="true",
                       CARGO_TARGET_DIR=str(root / "wrong-target"))
            env.update(BITSOV_MAC_SIGNING_IDENTITY="-", BITSOV_MAC_NOTARY_PROFILE="",
                       BITSOV_MAC_PROVISION_PROFILE="profile.provisionprofile")
            env.pop("VITE_CALL_SEAL", None)
            if call_seal_env is not None:
                env["VITE_CALL_SEAL"] = call_seal_env
            env.pop("BITSOV_BUILD_NETWORK", None)
            for name in ("VITE_STARTER_BALANCE", "VITE_STARTER_AUTO", "BITSOV_STARTER_HUB_NODE_ID",
                         "BITSOV_STARTER_HUB_ADDR", "BITSOV_STARTER_HUB_LN_PUBKEY", "BITSOV_STARTER_HUB_LN_ADDR"):
                env.pop(name, None)
            if network_env is not None:
                env["BITSOV_BUILD_NETWORK"] = network_env
            for name in ("BITSOV_RELEASE", "BITSOV_APP_VERSION", "BITSOV_EXPECT_NODE_TAG", "BITSOV_HUB_PRIVATE_OK",
                         "BITSOV_MAC_EXPECT_TEAM", "BITSOV_PREVIOUS_MANIFEST",
                         "VITE_BETA_SPEND_LIMITS", "VITE_BETA_FUNDING_CAP_SATS", "VITE_CALL_VIDEO", "VITE_RAIL_ADVANCED"):
                env.pop(name, None)
            env.update(starter_env or {})
            env.update(signing_env or {})
            env.update(release_env or {})
            if beta:
                env["STUB_APP"] = "src-tauri/target/release/bundle/macos/BitSov Beta.app"
            if release:
                env["STUB_DMG"] = f"src-tauri/target/release/bundle/dmg/BitSov_{env.get('BITSOV_APP_VERSION', '')}_aarch64.dmg"
            # A release is built from a commit: the copy is one, clean unless the case says otherwise.
            git = lambda *a: subprocess.run(["git", "-C", str(root), *a], check=True, capture_output=True)
            git("init", "-q")
            git("add", "-A")
            git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "fixture")
            if dirty:
                (root / "src-tauri/tauri.conf.json").write_text((root / "src-tauri/tauri.conf.json").read_text() + "\n")
            # Its own process group, as a job in a terminal is: a HUP to the job stays inside it.
            result = subprocess.run(
                ["bash", "scripts/package-mac.sh", "--use-existing-sidecar"]
                + (["--dmg"] if dmg else []) + (["--call-seal"] if call_seal else [])
                + (["--beta"] if beta else []) + (["--release"] if release else []),
                cwd=root, env=env, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                start_new_session=True,
            )
            self.hup_detached = (root / "hup-detached").read_text() if (root / "hup-detached").exists() else None
            if keep is not None:
                keep.update({str(p.relative_to(root)): p.read_text() for p in (root / "src-tauri/target/release/bundle/dmg").glob("*.manifest.txt")})
                keep["dist/build-flags.json"] = (root / "dist/build-flags.json").read_text() if (root / "dist/build-flags.json").exists() else None
            events = [json.loads(line) for line in trace.read_text().splitlines()] if trace.exists() else []
            # The check for a mounted volume named BitSov reads, and images nothing: kept apart.
            self.volume_checks = [e for e in events if e[0] == "hdiutil" and e[1] == ["info"]]
            events = [e for e in events if not (e[0] == "hdiutil" and e[1] == ["info"])]
            self.assertTrue(all(e[0] in ("uname", "npm", "hdiutil", "plutil", "file", "otool", "codesign", "spctl", "ditto", "xcrun", "security", "cargo")
                                for e in events), events)
            image = (root / own).read_text() if (root / own).exists() else None
            self.mount_folders = [str(p) for p in (root / "src-tauri/target").rglob("image-check-*")]
            # Every DMG and manifest anywhere under the output folder, staging included.
            self.outputs = {str(p.relative_to(root)): p.read_text() for p in (root / "src-tauri/target").rglob("*")
                            if p.is_file() and (p.name.endswith(".dmg") or p.name.endswith(".manifest.txt"))}
            return result, events, image

    def test_unverified_sidecars_stop_before_build_or_package(self):
        for scenario in ("bad-sidecar", "extra-sidecar"):
            with self.subTest(scenario=scenario):
                result, events, _ = self.run_package(scenario)
                self.assertNotEqual(result.returncode, 0, result.stdout)
                self.assertIn("expected sha256", result.stdout)
                self.assertIn("actual sha256", result.stdout)
                self.assertFalse(any(e[0] in ("npm", "hdiutil") for e in events))

    def test_signs_inside_out_and_verifies_before_image_creation(self):
        result, events, image = self.run_package("success")
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertEqual(image, "verified image")
        build = next(e for e in events if e[0] == "npm" and "build" in e[1])
        self.assertEqual(build[1][build[1].index("--bundles") + 1], "app")
        signs = [e[1] for e in events if e[0] == "codesign" and "--sign" in e[1]]
        targets = [s[-1] for s in signs]
        framework = str(APP / "Contents/Frameworks/Example.framework")
        self.assertIn(str(APP / "Contents/MacOS/konsensus"), targets)
        self.assertLess(targets.index(framework + "/Versions/A/Example"), targets.index(framework))
        self.assertEqual(targets[-1], str(APP))
        self.assertNotIn(framework + "/Example", targets)
        self.assertFalse(any("/Versions/Current/" in t for t in targets))
        self.assertTrue(all(s[s.index("--sign") + 1] == "-" for s in signs))
        self.assertTrue(all("--options" not in s and "--entitlements" not in s for s in signs))
        verify = next(i for i, e in enumerate(events) if e[0] == "codesign" and "--verify" in e[1])
        create = next(i for i, e in enumerate(events) if e[0] == "hdiutil")
        assess = next(i for i, e in enumerate(events) if e[0] == "spctl")
        self.assertLess(verify, assess)
        self.assertLess(assess, create)
        self.assertIn("rejected (ad-hoc signature)", result.stdout)
        self.assertFalse(any(e[0] == "xcrun" or (e[0] == "ditto" and e[1][0] == "-c") for e in events))

    def test_invalid_signatures_never_reach_dmg_creation(self):
        for scenario in ("sign-fail", "signature-invalid", "missing-seal"):
            with self.subTest(scenario=scenario):
                result, events, _ = self.run_package(scenario)
                self.assertNotEqual(result.returncode, 0, result.stdout)
                self.assertNotIn("PACKAGE: PASS", result.stdout)
                self.assertFalse(any(e[0] == "hdiutil" for e in events))

    def test_developer_id_and_notary_are_opt_in(self):
        identity = "Developer ID Application: Test (TEAM)"
        result, events, _ = self.run_package("success", signing_env={
            "BITSOV_MAC_SIGNING_IDENTITY": identity, "BITSOV_MAC_NOTARY_PROFILE": "test-profile"})
        self.assertEqual(result.returncode, 0, result.stdout)
        signs = [e[1] for e in events if e[0] == "codesign" and "--sign" in e[1]]
        self.assertTrue(all(s[s.index("--sign") + 1] == identity for s in signs))
        app_sign = next(s for s in signs if s[-1] == str(APP))
        self.assertIn("--entitlements", app_sign)
        self.assertIn("runtime", app_sign)
        notary = [e[1] for e in events if e[0] == "xcrun"]
        self.assertIn(["notarytool", "submit", "src-tauri/target/BitSov-notary.zip",
                       "--keychain-profile", "test-profile", "--wait"], notary)
        self.assertIn(["stapler", "staple", str(APP)], notary)
        staple = next(i for i, e in enumerate(events) if e[0] == "xcrun" and e[1] == ["stapler", "staple", str(APP)])
        self.assertTrue(any(i > staple and e[0] == "codesign" and "--verify" in e[1]
                            for i, e in enumerate(events)))

    def test_profile_and_certificate_refusals_stop_before_packaging(self):
        for scenario, profile in [("success", ""), ("wrong-certificate", "profile.provisionprofile")]:
            result, events, _ = self.run_package(scenario, signing_env={
                "BITSOV_MAC_SIGNING_IDENTITY": "Developer ID Application: Test",
                "BITSOV_MAC_PROVISION_PROFILE": profile})
            self.assertNotEqual(result.returncode, 0, result.stdout)
            self.assertFalse(any(e[0] == "hdiutil" for e in events))

    def test_notarization_cannot_succeed_with_adhoc_or_failed_submission(self):
        for scenario, identity in (("success", "-"), ("notary-fail", "Developer ID Application: Test")):
            with self.subTest(scenario=scenario):
                result, events, _ = self.run_package(scenario, signing_env={
                    "BITSOV_MAC_SIGNING_IDENTITY": identity, "BITSOV_MAC_NOTARY_PROFILE": "test-profile"})
                self.assertNotEqual(result.returncode, 0, result.stdout)
                self.assertFalse(any(e[0] == "hdiutil" for e in events))

    def test_gatekeeper_must_accept_a_notarized_app(self):
        result, events, _ = self.run_package("gatekeeper-fail", signing_env={
            "BITSOV_MAC_SIGNING_IDENTITY": "Developer ID Application: Test",
            "BITSOV_MAC_NOTARY_PROFILE": "test-profile"})
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("Gatekeeper rejected the notarized app", result.stdout)
        self.assertFalse(any(e[0] == "hdiutil" for e in events))

    def test_build_environment_overrides_conflicting_caller_settings(self):
        result, events, _ = self.run_package("success")
        self.assertEqual(result.returncode, 0, result.stdout)
        build = next(e for e in events if e[0] == "npm" and "build" in e[1])
        self.assertEqual(build[2:4], ["true", "false"])
        self.assertTrue(build[4].endswith("/src-tauri/target"), build)

    def test_a_volume_named_bitsov_already_mounted_is_refused_before_anything_is_built(self):
        result, events, image = self.run_package("volume-mounted")
        self.assertEqual(result.returncode, 2, result.stdout)
        self.assertIn("A volume named BitSov is already mounted. Eject it, then build again. Nothing was built.", result.stdout)
        self.assertEqual(len(self.volume_checks), 1)
        self.assertEqual([e[0] for e in events if e[0] != "uname"], [], "nothing fetched, built or imaged")

    def test_a_failed_image_leaves_no_dmg_and_an_earlier_one_untouched(self):
        for scenario in ("create-fail", "verify-fail"):
            with self.subTest(scenario=scenario):
                result, events, image = self.run_package(scenario)
                self.assertNotEqual(result.returncode, 0, result.stdout)
                self.assertEqual(self.outputs, {str(EARLIER): "earlier good image"})
        result, events, image = self.run_package("success")
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertEqual(self.outputs, {str(EARLIER): "earlier good image", str(DMG): "verified image"})

    def test_a_linked_output_folder_is_refused_and_nothing_outside_is_touched(self):
        for part in ("src-tauri/target", "src-tauri/target/release", "src-tauri/target/release/bundle",
                     "src-tauri/target/release/bundle/dmg"):
            with self.subTest(part=part), tempfile.TemporaryDirectory() as outside:
                moved = Path(outside) / "real"

                def link_it(root, part=part, moved=moved):
                    shutil.move(str(root / part), str(moved))
                    (root / part).symlink_to(moved, target_is_directory=True)

                result, events, image = self.run_package("success", prepare=link_it)
                self.assertEqual(result.returncode, 2, result.stdout)
                self.assertIn("is a link. Make it a real folder, then build again. Nothing was built.", result.stdout)
                self.assertEqual([e[0] for e in events if e[0] not in ("uname",)], [], "nothing built or cleaned")
                kept = {str(p.relative_to(moved)): p.read_text() for p in moved.rglob("*") if p.is_file()}
                inner = Path(part).relative_to("src-tauri/target")
                rel = lambda f: str(Path(f).relative_to("src-tauri/target").relative_to(inner))
                self.assertEqual(kept.get(rel(EARLIER)), "earlier good image")
                self.assertEqual(kept.get(rel(DMG)), "stale image")

    def test_app_only_never_uses_hdiutil(self):
        result, events, image = self.run_package("success", dmg=False)
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIsNone(image)
        self.assertFalse(any(e[0] == "hdiutil" for e in events))

    def test_beta_build_names_signet_and_refuses_another_network(self):
        # The build itself is stopped after the arguments are checked: only its environment matters here.
        for caller_value in (None, "signet"):
            with self.subTest(caller_value=caller_value):
                result, events, _ = self.run_package("compile-fail", beta=True, network_env=caller_value)
                build = next(e for e in events if e[0] == "npm" and "build" in e[1])
                self.assertIn("src-tauri/tauri.beta.conf.json", build[1])
                self.assertEqual(build[6], "signet", result.stdout)
                # No starter hub named: the starter balance (which needs one) stays off.
                self.assertEqual((build[7], build[8]), ("0", "0"), result.stdout)
        with self.subTest("hub named"):
            result, events, _ = self.run_package("compile-fail", beta=True, starter_env={"BITSOV_STARTER_HUB_NODE_ID": "x"})
            build = next(e for e in events if e[0] == "npm" and "build" in e[1])
            self.assertEqual((build[6], build[7], build[8]), ("signet", None, None))
        with self.subTest("explicit choice kept"):
            result, events, _ = self.run_package("compile-fail", beta=True, starter_env={"VITE_STARTER_BALANCE": "1"})
            build = next(e for e in events if e[0] == "npm" and "build" in e[1])
            self.assertEqual((build[7], build[8]), ("1", None))
        for caller_value in ("mainnet", "regtest"):
            with self.subTest(caller_value=caller_value):
                result, events, _ = self.run_package("success", beta=True, network_env=caller_value)
                self.assertEqual(result.returncode, 2, result.stdout)
                self.assertIn("--beta builds for signet only", result.stdout)
                self.assertFalse(any(e[0] == "npm" for e in events), events)

    def test_default_build_names_no_network(self):
        result, events, _ = self.run_package("success")
        self.assertEqual(result.returncode, 0, result.stdout)
        build = next(e for e in events if e[0] == "npm" and "build" in e[1])
        self.assertEqual((build[6], build[7], build[8]), (None, None, None))

    def test_call_seal_enables_both_build_flags(self):
        for dmg in (False, True):
            for caller_value in (None, "off"):
                with self.subTest(dmg=dmg, caller_value=caller_value):
                    result, events, image = self.run_package(
                        "success", dmg=dmg, call_seal=True, call_seal_env=caller_value)
                    self.assertEqual(result.returncode, 0, result.stdout)
                    build = next(e for e in events if e[0] == "npm" and "build" in e[1])
                    self.assertEqual(build[1], ["run", "tauri", "--", "build", "--bundles", "app",
                                               "--no-sign", "--ci", "--features",
                                               "local-owner-ceremony,call-seal", "--", "--locked"])
                    self.assertEqual(build[5], "sealed")
                    self.assertEqual(image, "verified image" if dmg else None)

    def test_default_build_preserves_arguments_and_call_seal_environment(self):
        for caller_value in (None, "off"):
            with self.subTest(caller_value=caller_value):
                result, events, _ = self.run_package("success", call_seal_env=caller_value)
                self.assertEqual(result.returncode, 0, result.stdout)
                build = next(e for e in events if e[0] == "npm" and "build" in e[1])
                # The bundled node is set up in the app, never from a terminal.
                self.assertEqual(build[1], ["run", "tauri", "--", "build", "--bundles", "app",
                                           "--no-sign", "--ci", "--features", "local-owner-ceremony",
                                           "--", "--locked"])
                self.assertEqual(build[5], caller_value)

    def test_unrelated_failures_never_create_an_image(self):
        for scenario in ("install-fail", "compile-fail", "invalid-app", "other-bundle-fail",
                         "logging-fail"):
            with self.subTest(scenario=scenario):
                result, events, _ = self.run_package(scenario)
                self.assertNotEqual(result.returncode, 0, result.stdout)
                self.assertNotIn("PACKAGE: PASS", result.stdout)
                self.assertFalse(any(e[0] == "hdiutil" for e in events))

    def test_creation_and_verification_failures_are_fatal(self):
        for scenario, operations in (("create-fail", ["create"]),
                                     ("verify-fail", ["create", "verify"])):
            with self.subTest(scenario=scenario):
                result, events, _ = self.run_package(scenario)
                self.assertNotEqual(result.returncode, 0, result.stdout)
                self.assertNotIn("PACKAGE: PASS", result.stdout)
                self.assertEqual([e[1][0] for e in events if e[0] == "hdiutil"], operations)


# Release inputs as a builder's environment gives them. Made up for the tests:
# no real hub, no private address.
HUB_ID = "5a" * 32
RELEASE_ENV = {
    "BITSOV_APP_VERSION": "0.4.2",
    "BITSOV_EXPECT_NODE_TAG": "v0.3.0-rc25",
    "BITSOV_STARTER_HUB_NODE_ID": HUB_ID,
    "BITSOV_STARTER_HUB_ADDR": "11.22.33.44:9736",
    "BITSOV_STARTER_HUB_LN_PUBKEY": "02" + "7c" * 32,
    "BITSOV_STARTER_HUB_LN_ADDR": "hub.starter-beta.zz:9735",
    "VITE_STARTER_BALANCE": "1", "VITE_STARTER_AUTO": "1",
    "VITE_BETA_SPEND_LIMITS": "1", "VITE_BETA_FUNDING_CAP_SATS": "21000",
    # A release is signed by the team testers' installed copies came from.
    "BITSOV_MAC_SIGNING_IDENTITY": "Developer ID Application: Test Person (ABCDE12345)",
    "BITSOV_MAC_EXPECT_TEAM": "ABCDE12345",
}
TEAM_SHA256 = hashlib.sha256(b"ABCDE12345").hexdigest()


class ReleaseTests(unittest.TestCase):
    """scripts/package-mac.sh --release: the signet beta DMG for testers."""
    run_package = PackagingTests.run_package

    @classmethod
    def setUpClass(cls):
        cls.fixture = ReleaseFixture()

    @classmethod
    def tearDownClass(cls):
        cls.fixture.close()

    def release(self, scenario="success", dirty=False, flags=("--beta", "--dmg"), **changes):
        env = dict(RELEASE_ENV)
        for name, value in changes.items():
            if value is None:
                env.pop(name, None)
            else:
                env[name] = value
        kept = {}
        result, events, _ = self.run_package(scenario, dmg="--dmg" in flags, beta="--beta" in flags, release=True,
                                             release_env=env, dirty=dirty, keep=kept)
        return result, events, kept

    def refused(self, result, events, words):
        self.assertEqual(result.returncode, 2, result.stdout)
        self.assertIn(words, result.stdout)
        # Refused before anything is fetched, built or imaged.
        self.assertEqual(events, [], result.stdout)

    def assert_nothing_left(self, result, why):
        """A failed release leaves no DMG and no manifest anywhere in the output folder,
        staging included; the earlier good DMG under another name is as it was."""
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertNotIn("PACKAGE: PASS", result.stdout)
        self.assertEqual(self.outputs, {str(EARLIER): "earlier good image"}, why)

    def test_a_failed_check_after_signing_leaves_no_dmg_and_an_earlier_one_untouched(self):
        for scenario, words in (("other-team", "SIGNING TEAM: not the expected team: BitSov Beta.app"),
                                ("other-team-inner", "SIGNING TEAM: not the expected team: Contents/MacOS/konsensus"),
                                ("other-team-dmg", "SIGNING TEAM: not the expected team: the DMG"),
                                ("image-extra", "unexpected item in the image: Read me.txt"),
                                ("attach-fail", "IMAGE CHECK: the image could not be opened"),
                                ("verify-fail", None)):
            with self.subTest(scenario=scenario):
                result, events, kept = self.release(scenario)
                if words:
                    self.assertIn(words, result.stdout)
                self.assertNotIn("ZYXWV98765", result.stdout)
                self.assertNotIn("ABCDE12345", result.stdout)
                self.assert_nothing_left(result, scenario)

    def test_a_cancel_while_the_image_is_attached_detaches_it(self):
        for scenario, code in (("term-while-attached", 143), ("int-while-attached", 130), ("hup-while-attached", 129)):
            with self.subTest(scenario=scenario):
                result, events, kept = self.release(scenario)
                self.assertIn("IMAGE CHECK: cancelled", result.stdout)
                ops = [e[1][0] for e in events if e[0] == "hdiutil" and e[1][0] in ("attach", "detach")]
                self.assertEqual(ops, ["attach", "detach"], ops)
                self.assertNotIn("PASS (the app", result.stdout)
                self.assert_nothing_left(result, scenario)
                self.assertEqual(self.mount_folders, [], "the mount folder stays")

    def test_a_closed_terminal_detaches_before_the_staging_folder_goes(self):
        result, events, kept = self.release("hup-job-while-attached")
        self.assertEqual(result.returncode, 129, result.stdout)
        self.assertEqual(self.hup_detached, "staged image present", "the staging folder went while the image was mounted")
        ops = [e[1][0] for e in events if e[0] == "hdiutil" and e[1][0] in ("attach", "detach")]
        self.assertEqual(ops, ["attach", "detach"], ops)
        self.assert_nothing_left(result, "HUP to the job")
        self.assertEqual(self.mount_folders, [], "the mount folder stays")

    def test_a_check_still_mounted_refuses_the_next_build(self):
        result, events, image = self.run_package("check-stuck", prepare=lambda root: (root / "src-tauri/target/image-check-stuck1").mkdir())
        self.assertEqual(result.returncode, 2, result.stdout)
        self.assertIn('An earlier image check is still mounted at src-tauri/target/image-check-stuck1. Eject it with: '
                      'hdiutil detach -force "src-tauri/target/image-check-stuck1" Then build again. Nothing was built.', result.stdout)
        self.assertEqual([e[0] for e in events if e[0] != "uname"], [], "nothing fetched, built or imaged")

    def test_a_detach_that_fails_says_the_volume_is_still_mounted(self):
        result, events, kept = self.release("detach-stuck")
        self.assertRegex(result.stdout, r'IMAGE CHECK: the image is still mounted at src-tauri/target/image-check-[^;/]+; '
                                        r'eject it with: hdiutil detach -force "src-tauri/target/image-check-[^"/]+"')
        self.assertIn("IMAGE CHECK: the next build is refused while it stays mounted", result.stdout)
        ops = [e[1] for e in events if e[0] == "hdiutil" and e[1][0] == "detach"]
        self.assertEqual([op[:2] for op in ops], [["detach", ops[0][1]], ["detach", "-force"]])
        self.assert_nothing_left(result, "detach-stuck")

    def test_a_release_log_names_no_local_folder(self):
        result, events, kept = self.release()
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertNotIn(str(Path.home()), result.stdout)
        self.assertNotIn(tempfile.gettempdir(), result.stdout)
        self.assertIn("DMG: BitSov_0.4.2_aarch64.dmg", result.stdout)

    def test_a_signal_before_the_last_step_leaves_no_dmg(self):
        result, events, kept = self.release("term-before-manifest")
        self.assertEqual(result.returncode, 143, result.stdout)
        self.assert_nothing_left(result, "TERM")

    def test_the_team_check_reads_every_inner_mach_o_and_the_dmg(self):
        result, events, kept = self.release()
        self.assertEqual(result.returncode, 0, result.stdout)
        read = {Path(e[1][2]).name for e in events if e[0] == "codesign" and e[1][:2] == ["-d", "--verbose=2"]}
        self.assertTrue({"BitSov Beta.app", "bitsov-app", "konsensus", "bitsov-mcp", "Example", "BitSov_0.4.2_aarch64.dmg"} <= read, read)
        # Only the final names hold the release, and only after every check.
        self.assertEqual(set(self.outputs), {str(EARLIER), "src-tauri/target/release/bundle/dmg/BitSov_0.4.2_aarch64.dmg",
                                             "src-tauri/target/release/bundle/dmg/BitSov_0.4.2_aarch64.dmg.manifest.txt"})
        self.assertEqual(self.outputs[str(EARLIER)], "earlier good image")

    def test_release_success_checks_the_app_before_the_image_and_writes_a_manifest(self):
        result, events, kept = self.release()
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn("RELEASE INPUTS: OK (app 0.4.2, box v0.3.0-rc25, hub 5a5a5a5a5a5a)", result.stdout)
        self.assertLess(result.stdout.index("RELEASE CHECK: PASS"), result.stdout.index("== 4. sign"))
        build = next(e for e in events if e[0] == "npm" and "build" in e[1])
        self.assertIn("src-tauri/target/release-version.conf.json", build[1])
        manifest = kept["src-tauri/target/release/bundle/dmg/BitSov_0.4.2_aarch64.dmg.manifest.txt"]
        rows = dict(line.split(": ", 1) for line in manifest.splitlines())
        self.assertEqual(rows["file"], "BitSov_0.4.2_aarch64.dmg")
        self.assertEqual(len(rows["dmg_sha256"]), 64)
        self.assertEqual(len(rows["app_commit"]), 40)
        self.assertEqual((rows["app_version"], rows["box_version"], rows["network"], rows["hub_id"]),
                         ("0.4.2", "v0.3.0-rc25", "signet", HUB_ID[:12]))
        self.assertEqual(rows["box_sha256"], hashlib.sha256(PAYLOAD).hexdigest())
        self.assertEqual((rows["starter_balance"], rows["starter_auto"], rows["spend_limits"], rows["funding_cap_sats"]),
                         ("1", "1", "1", "21000"))
        self.assertEqual(rows["notarized"], "no")
        # The team is recorded only as its hash, and never printed.
        self.assertEqual(rows["signing_team_sha256"], TEAM_SHA256)
        self.assertIn("SIGNING TEAM: as expected", result.stdout)
        self.assertNotIn("ABCDE12345", result.stdout)
        # The finished image was opened and read before the manifest was written.
        self.assertLess(result.stdout.index("IMAGE CHECK: PASS"), result.stdout.index("== manifest"))
        self.assertIn("attach", [e[1][0] for e in events if e[0] == "hdiutil"])
        # Nothing private: no hub address or key, in the manifest or the log.
        for name in ("BITSOV_STARTER_HUB_ADDR", "BITSOV_STARTER_HUB_LN_PUBKEY", "BITSOV_STARTER_HUB_LN_ADDR"):
            self.assertNotIn(RELEASE_ENV[name], manifest)
            self.assertNotIn(RELEASE_ENV[name], result.stdout)
        self.assertNotIn(HUB_ID, result.stdout)
        self.assertNotIn(HUB_ID, manifest)

    def test_release_needs_beta_and_dmg(self):
        for flags in (("--dmg",), ("--beta",)):
            with self.subTest(flags=flags):
                self.refused(*self.release(flags=flags)[:2], "--release builds the signet beta DMG")

    def test_release_refuses_a_missing_hub(self):
        for name in ("BITSOV_STARTER_HUB_NODE_ID", "BITSOV_STARTER_HUB_ADDR", "BITSOV_STARTER_HUB_LN_PUBKEY", "BITSOV_STARTER_HUB_LN_ADDR"):
            with self.subTest(name=name):
                self.refused(*self.release(**{name: None})[:2], f"the starter hub is not named: {name} not set")

    def test_release_refuses_hubs_nobody_serves(self):
        cases = [
            ("BITSOV_STARTER_HUB_ADDR", "192.0.2.1:9736", "a documentation or test address"),  # the CI placeholder
            ("BITSOV_STARTER_HUB_LN_ADDR", "starter-hub.invalid:9735", "a .invalid name"),  # the CI placeholder
            ("BITSOV_STARTER_HUB_ADDR", "203.0.113.9:9736", "a documentation or test address"),
            ("BITSOV_STARTER_HUB_ADDR", "198.51.100.7:9736", "a documentation or test address"),
            ("BITSOV_STARTER_HUB_ADDR", "[2001:db8::7]:9736", "a documentation or test address"),
            ("BITSOV_STARTER_HUB_ADDR", "127.0.0.1:9736", "an address no other Mac can reach"),
            ("BITSOV_STARTER_HUB_ADDR", "0.0.0.0:9736", "an address no other Mac can reach"),
            ("BITSOV_STARTER_HUB_ADDR", "[::1]:9736", "an address no other Mac can reach"),
            # IPv4 inside IPv6 (mapped, NAT64, 6to4) is judged as that IPv4 address.
            ("BITSOV_STARTER_HUB_ADDR", "[::ffff:127.0.0.1]:9736", "an address no other Mac can reach"),
            ("BITSOV_STARTER_HUB_ADDR", "[::ffff:7f00:1]:9736", "an address no other Mac can reach"),
            ("BITSOV_STARTER_HUB_ADDR", "[::ffff:192.0.2.1]:9736", "a documentation or test address"),
            ("BITSOV_STARTER_HUB_ADDR", "[::ffff:198.18.0.5]:9736", "a documentation or test address"),
            ("BITSOV_STARTER_HUB_ADDR", "[64:ff9b::c000:201]:9736", "a documentation or test address"),
            ("BITSOV_STARTER_HUB_ADDR", "[2002:7f00:1::1]:9736", "an address no other Mac can reach"),
            ("BITSOV_STARTER_HUB_ADDR", "[::ffff:10.1.2.3]:9736", "a private address"),
            ("BITSOV_STARTER_HUB_ADDR", "[3fff::5]:9736", "a documentation or test address"),
            ("BITSOV_STARTER_HUB_ADDR", "[2001:2::5]:9736", "a documentation or test address"),
            ("BITSOV_STARTER_HUB_ADDR", "192.0.0.8:9736", "a documentation or test address"),
            ("BITSOV_STARTER_HUB_ADDR", "10.1.2.3:9736", "a private address"),
            ("BITSOV_STARTER_HUB_ADDR", "172.16.4.5:9736", "a private address"),
            ("BITSOV_STARTER_HUB_ADDR", "hub.starter-beta.zz:9736", "BITSOV_STARTER_HUB_ADDR must be ip:port"),
            ("BITSOV_STARTER_HUB_ADDR", "11.22.33.44", "BITSOV_STARTER_HUB_ADDR must be host:port"),
            ("BITSOV_STARTER_HUB_ADDR", "11.22.33.44:0", "BITSOV_STARTER_HUB_ADDR must be host:port"),
            ("BITSOV_STARTER_HUB_LN_ADDR", "localhost:9735", "BITSOV_STARTER_HUB_LN_ADDR is not a host name"),
            ("BITSOV_STARTER_HUB_LN_ADDR", "hub.localhost:9735", "a .localhost name"),
            ("BITSOV_STARTER_HUB_LN_ADDR", "hub.example:9735", "a .example name"),
            ("BITSOV_STARTER_HUB_LN_ADDR", "hub.test:9735", "a .test name"),
            ("BITSOV_STARTER_HUB_LN_ADDR", "hub.example.com:9735", "a documentation name"),
            ("BITSOV_STARTER_HUB_LN_ADDR", "box.local:9735", "a local network name"),
            ("BITSOV_STARTER_HUB_NODE_ID", "0" * 64, "BITSOV_STARTER_HUB_NODE_ID must be"),
            ("BITSOV_STARTER_HUB_NODE_ID", HUB_ID.upper(), "BITSOV_STARTER_HUB_NODE_ID must be"),
            ("BITSOV_STARTER_HUB_LN_PUBKEY", "04" + "7c" * 32, "BITSOV_STARTER_HUB_LN_PUBKEY must be"),
            ("BITSOV_STARTER_HUB_LN_PUBKEY", "02" + "0" * 64, "BITSOV_STARTER_HUB_LN_PUBKEY must be"),
        ]
        for name, value, words in cases:
            with self.subTest(name=name, value=value):
                self.refused(*self.release(**{name: value})[:2], words)

    def test_a_private_hub_needs_the_explicit_choice(self):
        result, _, _ = self.release(BITSOV_STARTER_HUB_ADDR="10.1.2.3:9736", BITSOV_HUB_PRIVATE_OK="1")
        self.assertEqual(result.returncode, 0, result.stdout)
        # Never what no other Mac can reach, even then.
        self.refused(*self.release(BITSOV_STARTER_HUB_ADDR="127.0.0.1:9736", BITSOV_HUB_PRIVATE_OK="1")[:2],
                     "an address no other Mac can reach")
        # Nor a loopback, test or documentation address dressed as IPv6.
        for value, words in (("[::ffff:127.0.0.1]:9736", "an address no other Mac can reach"),
                             ("[::ffff:192.0.2.1]:9736", "a documentation or test address"),
                             ("[64:ff9b::7f00:1]:9736", "an address no other Mac can reach"),
                             ("[::ffff:198.51.100.7]:9736", "a documentation or test address")):
            with self.subTest(value=value):
                self.refused(*self.release(BITSOV_STARTER_HUB_ADDR=value, BITSOV_HUB_PRIVATE_OK="1")[:2], words)
        ok = self.release(BITSOV_STARTER_HUB_ADDR="[::ffff:10.1.2.3]:9736", BITSOV_HUB_PRIVATE_OK="1")[0]
        self.assertEqual(ok.returncode, 0, ok.stdout)

    def test_release_refuses_the_starter_balance_off(self):
        for name in ("VITE_STARTER_BALANCE", "VITE_STARTER_AUTO"):
            for value in ("0", None, "true"):
                with self.subTest(name=name, value=value):
                    self.refused(*self.release(**{name: value})[:2], f"{name} must be exactly 1")

    def test_release_refuses_spend_limits_not_exactly_on(self):
        for value in (None, "0", "true", " 1"):
            with self.subTest(value=value):
                self.refused(*self.release(VITE_BETA_SPEND_LIMITS=value)[:2], "VITE_BETA_SPEND_LIMITS must be exactly 1")

    def test_release_refuses_a_funding_ceiling_that_is_not_a_whole_number(self):
        for value in (None, "", "0", "21k", "-5", "21000.5", "021000"):
            with self.subTest(value=value):
                self.refused(*self.release(VITE_BETA_FUNDING_CAP_SATS=value)[:2], "VITE_BETA_FUNDING_CAP_SATS must be")

    def test_release_funding_ceiling_is_at_most_the_owner_cap_and_read_as_the_runtime_reads_it(self):
        # The owner's decision: at most 50 000 sats per friend. Anything the app
        # would read differently (no cap at all) is refused too: above the safe
        # integer range, non-ASCII digits, a trailing newline or spaces.
        ok = self.release(VITE_BETA_FUNDING_CAP_SATS="50000")[0]
        self.assertEqual(ok.returncode, 0, ok.stdout)
        for value in ("50001", "9007199254740992", "99999999999999999", "\u0662\u0661\u0660\u0660\u0660",
                      "21000\n", " 21000", "21000 ", "\uff12\uff11\uff10\uff10\uff10"):
            with self.subTest(value=value):
                self.refused(*self.release(VITE_BETA_FUNDING_CAP_SATS=value)[:2], "VITE_BETA_FUNDING_CAP_SATS must be")

    def test_release_refuses_another_box_version(self):
        self.refused(*self.release(BITSOV_EXPECT_NODE_TAG=None)[:2], "BITSOV_EXPECT_NODE_TAG is not set")
        self.refused(*self.release(BITSOV_EXPECT_NODE_TAG="v0.3.0-rc28")[:2],
                     "BITSOV_EXPECT_NODE_TAG is v0.3.0-rc28, but this checkout bundles box v0.3.0-rc25")

    def test_release_refuses_an_app_version_not_named_or_not_bumped(self):
        self.refused(*self.release(BITSOV_APP_VERSION=None)[:2], "BITSOV_APP_VERSION must be")
        self.refused(*self.release(BITSOV_APP_VERSION="0.4")[:2], "BITSOV_APP_VERSION must be")
        self.refused(*self.release(BITSOV_APP_VERSION="0.0.1")[:2], "BITSOV_APP_VERSION is still 0.0.1")
        self.refused(*self.release(BITSOV_APP_VERSION="0.0.0")[:2], "BITSOV_APP_VERSION 0.0.0 is lower than 0.0.1")

    def test_release_refuses_an_uncommitted_checkout(self):
        self.refused(*self.release(dirty=True)[:2], "the checkout has uncommitted changes")

    def test_release_refuses_another_network(self):
        result, events, _ = self.release(BITSOV_BUILD_NETWORK="mainnet")
        self.assertEqual(result.returncode, 2, result.stdout)
        self.assertFalse(any(e[0] == "npm" for e in events), events)

    def test_a_silent_miss_in_the_built_app_stops_before_the_image(self):
        for scenario, words in (("hub-miss", "the app binary does not carry BITSOV_STARTER_HUB_NODE_ID"),
                                ("flags-miss", "the frontend build wrote no build-flags.json"),
                                ("flags-wrong", "the frontend was built with spend_limits='0', not '1'")):
            with self.subTest(scenario=scenario):
                result, events, kept = self.release(scenario)
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn("RELEASE CHECK: FAIL", result.stdout)
                self.assertIn(words, result.stdout)
                self.assertFalse(any(e[0] == "hdiutil" or (e[0] == "codesign" and "--sign" in e[1]) for e in events))
                self.assertFalse(any(k.endswith(".manifest.txt") for k in kept))

    def test_the_drops_version_is_everywhere_a_tester_sees_it(self):
        result, _, _ = self.release()
        self.assertEqual(result.returncode, 0, result.stdout)
        for scenario, words in (("plist-version-wrong", "the built app's Info.plist CFBundleShortVersionString is '0.0.1', not BITSOV_APP_VERSION '0.4.2'"),
                                ("shows-version-wrong", "the app shows version '0.4.1', not '0.4.2'"),
                                # Missing, null or empty is not this version: it fails, never skips.
                                ("shows-version-absent", "the app shows version None, not '0.4.2'"),
                                ("shows-version-null", "the app shows version None, not '0.4.2'"),
                                ("shows-version-empty", "the app shows version '', not '0.4.2'")):
            with self.subTest(scenario=scenario):
                result, events, kept = self.release(scenario)
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn(words, result.stdout)
                self.assertFalse(any(e[0] == "hdiutil" for e in events))
                self.assertFalse(any(k.endswith(".manifest.txt") for k in kept))

    def test_release_refuses_an_ad_hoc_or_missing_signing_identity(self):
        # Signed by anyone else, an update may lose the app's own keychain entry, and the box cannot start.
        for value in (None, "", "-"):
            with self.subTest(identity=value):
                self.refused(*self.release(BITSOV_MAC_SIGNING_IDENTITY=value)[:2],
                             "BITSOV_MAC_SIGNING_IDENTITY must be the Developer ID")

    def test_release_refuses_a_missing_or_malformed_expected_team(self):
        for value in (None, "", "abcde12345", "ABCDE1234", "ABCDE12345 "):
            with self.subTest(team=value):
                self.refused(*self.release(BITSOV_MAC_EXPECT_TEAM=value)[:2],
                             "BITSOV_MAC_EXPECT_TEAM must be the signing team")

    def test_release_refuses_an_app_signed_by_another_team_without_naming_either(self):
        result, events, kept = self.release("other-team")
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("SIGNING TEAM: not the expected team", result.stdout)
        for team in ("ABCDE12345", "ZYXWV98765"):
            self.assertNotIn(team, result.stdout)
        self.assertFalse(any(k.endswith(".manifest.txt") for k in kept))

    def previous(self, tmp, version="0.4.1", team=TEAM_SHA256):
        path = Path(tmp) / ("previous-%s-%s.manifest.txt" % (version, (team or "none")[:4]))
        rows = {"file": f"BitSov_{version}_aarch64.dmg", "app_version": version, "signing_team_sha256": team}
        path.write_text("".join(f"{k}: {v}\n" for k, v in rows.items() if v is not None))
        return str(path)

    def test_a_previous_release_needs_a_higher_version_and_the_same_team(self):
        with tempfile.TemporaryDirectory() as tmp:
            for case, path, words in (
                    ("same version", self.previous(tmp, "0.4.2"), "must be higher than the previous release 0.4.2"),
                    ("lower version", self.previous(tmp, "0.10.0"), "must be higher than the previous release 0.10.0"),
                    ("another team", self.previous(tmp, team="0" * 64), "another signing team than the previous release"),
                    ("no team", self.previous(tmp, team=None), "names no signing team"),
                    ("no version", self.previous(tmp, version="x"), "names no app version"),
                    ("missing", str(Path(tmp) / "none.txt"), "BITSOV_PREVIOUS_MANIFEST cannot be read")):
                with self.subTest(case=case):
                    self.refused(*self.release(BITSOV_PREVIOUS_MANIFEST=path)[:2], words)
            result, _, kept = self.release(BITSOV_PREVIOUS_MANIFEST=self.previous(tmp, "0.4.1"))
            self.assertEqual(result.returncode, 0, result.stdout)
            self.assertIn("after 0.4.1", result.stdout)

    def test_a_release_image_holds_the_app_the_link_and_the_layout_only(self):
        for scenario, words in (("image-extra", "unexpected item in the image: Read me.txt"),
                                ("image-link-elsewhere", "Applications is not a link to /Applications"),
                                ("image-no-layout", "missing from the image: .DS_Store")):
            with self.subTest(scenario=scenario):
                result, events, kept = self.release(scenario)
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn(words, result.stdout)
                self.assertNotIn("IMAGE CHECK: PASS", result.stdout)
                self.assertFalse(any(k.endswith(".manifest.txt") for k in kept))
                # Opened read-only and never left mounted.
                ops = [e[1][0] for e in events if e[0] == "hdiutil"]
                self.assertEqual(ops[-2:], ["attach", "detach"], ops)

    def test_a_release_log_never_names_the_signing_identity(self):
        identity = "Developer ID Application: Test Person (ABCDE12345)"
        result, events, kept = self.release(BITSOV_MAC_SIGNING_IDENTITY=identity, BITSOV_MAC_NOTARY_PROFILE="test-profile")
        self.assertEqual(result.returncode, 0, result.stdout)
        # It was signed with it, and nothing printed names it or its team.
        self.assertTrue(any(e[0] == "codesign" and identity in e[1] for e in events))
        for words in (identity, "Test Person", "ABCDE12345", "Authority=", "origin="):
            self.assertNotIn(words, result.stdout)
        self.assertIn("signature: verified (signing identity not printed in a release)", result.stdout)
        self.assertIn("SIGN: PASS", result.stdout)
        manifest = next(v for k, v in kept.items() if k.endswith(".manifest.txt"))
        self.assertIn("notarized: yes\n", manifest)
        self.assertNotIn(identity, manifest)

    def test_notarized_in_the_manifest_is_what_the_stapler_found(self):
        identity = "Developer ID Application: Test Person (ABCDE12345)"
        # A notary profile was set, but no ticket is on the image: not notarized.
        result, _, kept = self.release("not-stapled", BITSOV_MAC_SIGNING_IDENTITY=identity, BITSOV_MAC_NOTARY_PROFILE="test-profile")
        self.assertEqual(result.returncode, 0, result.stdout)
        manifest = next(v for k, v in kept.items() if k.endswith(".manifest.txt"))
        self.assertIn("notarized: no\n", manifest)

    def test_a_failed_signing_still_fails_a_release(self):
        result, events, kept = self.release("signature-invalid")
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertFalse(any(k.endswith(".manifest.txt") for k in kept))

    def test_without_release_a_beta_build_is_as_before(self):
        # A stray release environment changes nothing: no flags record, no version input.
        kept = {}
        result, events, _ = self.run_package("compile-fail", beta=True, keep=kept,
                                             release_env={"BITSOV_RELEASE": "1", "BITSOV_APP_VERSION": "0.4.2"})
        self.assertIsNone(kept["dist/build-flags.json"])
        build = next(e for e in events if e[0] == "npm" and "build" in e[1])
        self.assertNotIn("src-tauri/target/release-version.conf.json", build[1])
        self.assertEqual((build[7], build[8]), ("0", "0"), result.stdout)
        self.assertNotIn("RELEASE", result.stdout)

class LayoutTests(unittest.TestCase):
    """scripts/mac_dmg_layout.py: the window the DMG opens with."""

    @classmethod
    def setUpClass(cls):
        import importlib.util
        spec = importlib.util.spec_from_file_location("mac_dmg_layout", ROOT / "scripts/mac_dmg_layout.py")
        cls.m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.m)

    def image(self, root, app="BitSov Beta.app"):
        (root / app / "Contents").mkdir(parents=True)
        (root / "Applications").symlink_to("/Applications")
        self.m.write(root, app)
        return root

    def test_the_window_places_the_app_left_of_applications_over_an_arrow(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = self.image(Path(tmp))
            self.assertEqual(self.m.problems(root, "BitSov Beta.app"), [])
            layout = self.m.read_ds_store((root / ".DS_Store").read_bytes())
            import struct
            at = lambda name: struct.unpack(">II", layout[(name, b"Iloc")][:8])
            self.assertLess(at("BitSov Beta.app")[0], at("Applications")[0])
            self.assertEqual(at("BitSov Beta.app")[1], at("Applications")[1])
            view = plistlib.loads(layout[(".", b"icvp")])
            self.assertEqual((view["backgroundType"], view["iconSize"], view["arrangeBy"]), (2, 128.0, "none"))
            self.assertEqual(self.m.alias_posix_path(view["backgroundImageAlias"]), "/.background/background.png")
            # Icon view whatever view the person's Finder prefers: otherwise no arrangement is seen.
            self.assertEqual(layout[(".", b"vstl")], b"icnv")
            window = plistlib.loads(layout[(".", b"bwsp")])
            self.assertFalse(window["ShowToolbar"] or window["ShowSidebar"])
            self.assertEqual(self.m.png_size((root / ".background/background.png").read_bytes()), (640, 400))

    def test_the_picture_is_an_arrow_between_the_icons_and_nothing_else(self):
        import zlib
        data = self.m.background_png()
        # One IDAT chunk after IHDR (8 + 25 bytes).
        size = int.from_bytes(data[33:37], "big")
        raw = zlib.decompress(data[41:41 + size])
        stride = 1 + 640 * 3
        pixel = lambda x, y: tuple(raw[y * stride + 1 + 3 * x:y * stride + 4 + 3 * x])
        y = self.m.APP_AT[1]
        self.assertEqual(pixel(320, y), self.m.INK)
        for x, yy in ((5, 5), (320, 60), (320, 340), (160, y), (480, y), (630, 395)):
            self.assertEqual(pixel(x, yy), self.m.PAPER, (x, yy))
        # Ink only on the line between the two icons: no words anywhere.
        inked = {(x, yy) for yy in range(400) for x in range(640) if pixel(x, yy) != self.m.PAPER}
        self.assertTrue(all(abs(yy - y) <= 24 and 224 < x < 416 for x, yy in inked))

    def test_write_refuses_a_link_out_of_the_image_folder(self):
        with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryDirectory() as outside:
            root = Path(tmp)
            (root / ".background").symlink_to(outside, target_is_directory=True)
            with self.assertRaises(ValueError):
                self.m.write(root, "BitSov Beta.app")
            self.assertEqual(list(Path(outside).iterdir()), [], "written through the link")
        with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryDirectory() as outside:
            root = Path(tmp)
            (root / ".DS_Store").symlink_to(Path(outside) / "x")
            with self.assertRaises(ValueError):
                self.m.write(root, "BitSov Beta.app")
            self.assertEqual(list(Path(outside).iterdir()), [])
        with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryDirectory() as outside:
            root = Path(tmp)
            (root / ".background").mkdir()
            (root / ".background/background.png").symlink_to(Path(outside) / "x")
            with self.assertRaises(ValueError):
                self.m.write(root, "BitSov Beta.app")
            self.assertEqual(list(Path(outside).iterdir()), [])

    def test_check_refuses_anything_more_or_other(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = self.image(Path(tmp))
            (root / "Applications").unlink()
            (root / "Applications").symlink_to("/Applications/")
            self.assertIn("Applications is not a link to /Applications", self.m.problems(root, "BitSov Beta.app"))
            (root / "Applications").unlink()
            (root / "Applications").mkdir()
            self.assertIn("Applications is not a link to /Applications", self.m.problems(root, "BitSov Beta.app"))
        with tempfile.TemporaryDirectory() as tmp:
            root = self.image(Path(tmp))
            (root / ".background/other.png").write_bytes(b"x")
            (root / ".hidden").write_text("x")
            found = self.m.problems(root, "BitSov Beta.app")
            self.assertIn(".background holds more or less than the picture", found)
            self.assertIn("unexpected item in the image: .hidden", found)
        with tempfile.TemporaryDirectory() as tmp:
            root = self.image(Path(tmp))
            # A layout made for another app name places nothing here.
            (root / ".DS_Store").write_bytes(self.m.ds_store("Other.app"))
            found = self.m.problems(root, "BitSov Beta.app")
            self.assertIn("the layout names an item not in the image: Other.app", found)
            # A layout that does not open in icon view: a list or column Finder shows no arrangement.
            for style in (None, b"Nlsv", b"clmv"):
                (root / ".DS_Store").write_bytes(self.m.ds_store("BitSov Beta.app", view_style=style))
                self.assertIn("the window does not open in icon view", self.m.problems(root, "BitSov Beta.app"), style)
            (root / ".DS_Store").write_bytes(b"\0" * 64)
            self.assertTrue(any("not a .DS_Store" in p or "unreadable" in p for p in self.m.problems(root, "BitSov Beta.app")))

    def test_check_never_reads_through_a_link_in_the_image(self):
        # Each link points at a copy outside that would itself pass.
        with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryDirectory() as outside:
            good = self.image(Path(outside))
            root = self.image(Path(tmp))
            shutil.rmtree(root / ".background")
            (root / ".background").symlink_to(good / ".background", target_is_directory=True)
            self.assertIn(".background is a link", self.m.problems(root, "BitSov Beta.app"))
        with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryDirectory() as outside:
            good = self.image(Path(outside))
            root = self.image(Path(tmp))
            (root / ".DS_Store").unlink()
            (root / ".DS_Store").symlink_to(good / ".DS_Store")
            self.assertEqual(self.m.problems(root, "BitSov Beta.app"), [".DS_Store is not a plain file"])

    def fseventsd(self, root):
        """What macOS leaves after one writable mount: a private folder of event logs."""
        d = root / ".fseventsd"
        d.mkdir(mode=0o700)
        (d / "fseventsd-uuid").write_bytes(b"0" * 36)
        (d / "000000000d08a73b").write_bytes(b"x" * 70)
        return d

    def test_what_the_system_makes_on_a_volume_is_allowed_only_as_what_it_is(self):
        app = "BitSov Beta.app"
        with tempfile.TemporaryDirectory() as tmp:
            root = self.image(Path(tmp))
            self.fseventsd(root)
            self.assertEqual(self.m.problems(root, app), [])
        bad = (
            ("a link", lambda d: (d.rename(d.with_name("x")), d.symlink_to("/tmp"))),
            ("a file", lambda d: (__import__("shutil").rmtree(d), d.write_bytes(b"x"))),
            ("an executable inside", lambda d: ((d / "fseventsd-uuid").chmod(0o755),)),
            ("a link inside", lambda d: ((d / "run").symlink_to("/bin/sh"),)),
            ("a folder inside", lambda d: ((d / "sub").mkdir(),)),
            ("a name it does not make", lambda d: ((d / "payload.sh").write_bytes(b"x"),)),
        )
        for what, spoil in bad:
            with self.subTest(what=what), tempfile.TemporaryDirectory() as tmp:
                root = self.image(Path(tmp))
                spoil(self.fseventsd(root))
                self.assertTrue(any(p.startswith(".fseventsd ") for p in self.m.problems(root, app)), what)
        # Not made by a mount as the release makes and reads it: refused like any other.
        for name in (".Trashes", ".Spotlight-V100", ".TemporaryItems", ".VolumeIcon.icns", ".hidden"):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as tmp:
                root = self.image(Path(tmp))
                (root / name).mkdir()
                self.assertIn("unexpected item in the image: %s" % name, self.m.problems(root, app))

    def image_command(self, dmg, app, work):
        """release-mac.py image on a real image; nothing of it stays mounted."""
        result = subprocess.run([sys.executable, str(ROOT / "scripts/release-mac.py"), "image", "--dmg", str(dmg),
                                 "--app-name", app, "--work-dir", str(work)], text=True, capture_output=True)
        self.assertIn("IMAGE CHECK: PASS" if result.returncode == 0 else "IMAGE CHECK: FAIL", result.stdout)
        self.assertEqual([p for p in Path(work).iterdir() if p.name.startswith("image-check-")], [], "the mount folder stays")
        info = subprocess.run(["hdiutil", "info"], text=True, capture_output=True).stdout
        self.assertNotIn(str(work), info, "a volume stayed mounted")
        return result.returncode

    @unittest.skipUnless(sys.platform == "darwin" and shutil.which("hdiutil"), "needs hdiutil (the Mac job)")
    def test_a_real_image_mounted_as_the_check_mounts_it(self):
        """Made with the release's hdiutil arguments, read-only as the check reads it,
        and again after it was once mounted writable (which leaves .fseventsd)."""
        app = "BitSov Beta.app"

        def hd(*args):
            subprocess.run(["hdiutil", *args], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

        def mounted(dmg, mount, *flags):
            hd("attach", *flags, "-noautoopen", "-mountpoint", str(mount), str(dmg))
            return mount

        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            root = self.image(tmp / "image", app)
            (root / app / "Contents/MacOS").mkdir()
            (root / app / "Contents/MacOS/stub").write_bytes(b"#!/bin/sh\n")
            (root / app / "Contents/MacOS/stub").chmod(0o755)
            hd("create", "-srcfolder", str(root), "-volname", "BitSov", "-format", "UDZO", str(tmp / "a.dmg"))
            self.assertEqual(self.image_command(tmp / "a.dmg", app, tmp / "work"), 0)
            hd("convert", str(tmp / "a.dmg"), "-format", "UDRW", "-o", str(tmp / "rw.dmg"))
            # As a person's Finder mounts it: the system keeps its event log there.
            w = mounted(tmp / "rw.dmg", tmp / "w")
            try:
                (w / app).touch()
                import time
                time.sleep(3)
            finally:
                hd("detach", str(w))
            hd("convert", str(tmp / "rw.dmg"), "-format", "UDZO", "-o", str(tmp / "b.dmg"))
            m = mounted(tmp / "b.dmg", tmp / "m2", "-readonly", "-nobrowse")
            try:
                names = sorted(p.name for p in m.iterdir())
            finally:
                hd("detach", str(m))
            self.assertIn(".fseventsd", names, "the case this test is for")
            # The release's own command, as package-mac.sh runs it: it mounts, checks and detaches.
            self.assertEqual(self.image_command(tmp / "b.dmg", app, tmp / "work"), 0, names)
            self.assertTrue(set(names) <= {app, "Applications", ".background", ".DS_Store", ".fseventsd"}, names)

    def test_the_layout_reads_back_whatever_the_app_is_called(self):
        for app in ("BitSov.app", "BitSov Beta.app", "BitSov Remote Test.app"):
            with self.subTest(app=app), tempfile.TemporaryDirectory() as tmp:
                self.assertEqual(self.m.problems(self.image(Path(tmp), app), app), [])


class RedactTests(unittest.TestCase):
    """release-mac.py redact: a failed release still says why, without who signed it."""

    def redact(self, text, identity="Developer ID Application: Test Person (ABCDE12345)"):
        env = dict(os.environ, BITSOV_MAC_SIGNING_IDENTITY=identity)
        return subprocess.run([sys.executable, str(ROOT / "scripts/release-mac.py"), "redact"], input=text, env=env,
                              text=True, capture_output=True, check=True).stdout

    def test_a_codesign_error_keeps_its_reason(self):
        log = ("Developer ID Application: Test Person (ABCDE12345): no identity found\n"
               "Developer ID Application: Test Person (ABCDE12345): ambiguous (matches \"Developer ID Application: "
               "Test Person (ABCDE12345)\" and \"Developer ID Application: Test Person (ABCDE12345)\" in login.keychain-db)\n"
               "src/BitSov Beta.app: errSecInternalComponent\n"
               "error: The timestamp service is not available. (team ABCDE12345)\n")
        out = self.redact(log)
        self.assertEqual(out, "[signing identity]: no identity found\n"
                              "[signing identity]: ambiguous (matches \"[signing identity]\" and \"[signing identity]\" in login.keychain-db)\n"
                              "src/BitSov Beta.app: errSecInternalComponent\n"
                              "error: The timestamp service is not available. (team [team])\n")

    def test_lines_that_are_only_the_signer_are_dropped(self):
        log = ("Executable=/x/BitSov Beta.app/Contents/MacOS/bitsov-app\n"
               "Authority=Developer ID Application: Test Person (ABCDE12345)\n"
               "Authority=Developer ID Certification Authority\n"
               "TeamIdentifier=ABCDE12345\n"
               "origin=Developer ID Application: Test Person (ABCDE12345)\n"
               "src/BitSov Beta.app: valid on disk\n")
        self.assertEqual(self.redact(log), "Executable=/x/BitSov Beta.app/Contents/MacOS/bitsov-app\n"
                                           "src/BitSov Beta.app: valid on disk\n")

    def test_another_signer_named_in_a_line_is_hidden_too(self):
        out = self.redact("Apple Development: Someone Else (ZYXWV98765): this identity cannot be used\n")
        self.assertEqual(out, "[signing identity]: this identity cannot be used\n")
        self.assertNotIn("ZYXWV98765", out)


if __name__ == "__main__":
    unittest.main()
