#!/usr/bin/env python3
"""Build one universal macOS installer, distributed as matching ZIP and DMG.

Usage: build.py PAYLOAD_DIRECTORY INSTALL_MANIFEST OUTPUT_DIRECTORY
MEMO_MAC_SIGN_IDENTITY optionally selects an existing Developer ID identity.
Without it, artifacts are ad-hoc signed for local verification.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import tempfile


def run(*arguments: str | Path) -> None:
    subprocess.run([str(value) for value in arguments], check=True)


def publish_artifacts(artifacts: list[tuple[Path, Path]], backup: Path) -> None:
    """Replace only this version's artifacts after every format has verified."""
    backup.mkdir()
    previous = []
    published = []
    try:
        for source, destination in artifacts:
            if destination.is_symlink():
                raise ValueError(f"Refusing to replace a symlink: {destination}")
            if destination.exists():
                if source.is_dir() != destination.is_dir():
                    raise ValueError(f"Unexpected artifact type: {destination}")
                saved = backup / destination.name
                destination.rename(saved)
                previous.append((saved, destination))
        for source, destination in artifacts:
            source.rename(destination)
            published.append((destination, source))
    except BaseException:
        for destination, source in reversed(published):
            destination.rename(source)
        for saved, destination in reversed(previous):
            saved.rename(destination)
        raise


def build(payload: Path, manifest_path: Path, output: Path) -> tuple[Path, Path, Path]:
    source = Path(__file__).resolve().parent
    project = source.parent.parent
    manifest = json.loads(manifest_path.read_text())
    version = manifest["app"]["version"]
    if not version or any(character not in "0123456789.-" for character in version):
        raise ValueError("Invalid application version")
    output.mkdir(parents=True, exist_ok=True)
    app_target = output / f"MemoJournal-macOS-{version}-Installer.app"
    archive_target = output / f"MemoJournal-macOS-{version}-Installer.zip"
    disk_image_target = output / f"MemoJournal-macOS-{version}-Installer.dmg"
    identity = os.environ.get("MEMO_MAC_SIGN_IDENTITY", "-")
    # Keep staging on the output volume so completed artifacts can be renamed
    # into place; a failed compile or image build leaves previous packages alone.
    with tempfile.TemporaryDirectory(prefix=".memo-macos-build-", dir=output) as scratch:
        temporary = Path(scratch)
        app = temporary / app_target.name
        archive = temporary / archive_target.name
        disk_image = temporary / disk_image_target.name
        # Compile a stable source snapshot even if a reviewer edits the workspace.
        snapshot = temporary / "source"
        snapshot.mkdir()
        for name in ("Common.swift", "Installer.swift", "Launcher.swift", "Notifications.swift", "NotificationTests.swift"):
            shutil.copy2(source / name, snapshot / name)
        binaries = {}
        for kind in ("Installer", "Launcher"):
            architecture_binaries = []
            for architecture in ("arm64", "x86_64"):
                binary = temporary / f"{kind}-{architecture}"
                additional = [snapshot / "Notifications.swift", snapshot / "NotificationTests.swift"] if kind == "Launcher" else []
                run(
                    "/usr/bin/xcrun", "swiftc", "-swift-version", "5", "-O",
                    "-parse-as-library", "-target", f"{architecture}-apple-macosx11.0",
                    "-module-cache-path", Path(tempfile.gettempdir()) / "memo-journal-swift-module-cache",
                    snapshot / "Common.swift", snapshot / f"{kind}.swift",
                    *additional,
                    "-o", binary,
                )
                architecture_binaries.append(binary)
            combined = temporary / kind
            run("/usr/bin/lipo", "-create", *architecture_binaries, "-output", combined)
            binaries[kind] = combined

        resources = app / "Contents" / "Resources"
        executable = app / "Contents" / "MacOS"
        executable.mkdir(parents=True)
        resources.mkdir(parents=True)
        shutil.copy2(binaries["Installer"], executable / "MemoJournalInstaller")
        shutil.copy2(project / "installer" / "icons" / "journal.icns", resources / "icon.icns")
        shutil.copy2(manifest_path, resources / "install-manifest.json")
        installer_info = {
            "CFBundleDevelopmentRegion": "zh_CN",
            "CFBundleExecutable": "MemoJournalInstaller",
            "CFBundleIdentifier": "com.memo.journal.installer",
            "CFBundleInfoDictionaryVersion": "6.0",
            "CFBundleName": "记忆手帐安装器",
            "CFBundleDisplayName": "记忆手帐安装器",
            "CFBundlePackageType": "APPL",
            "CFBundleShortVersionString": version,
            "CFBundleVersion": version,
            "CFBundleIconFile": "icon.icns",
            "LSMinimumSystemVersion": "11.0",
            "NSHighResolutionCapable": True,
            "NSDesktopFolderUsageDescription": "用于在桌面放置记忆手帐启动图标。",
            "NSAppTransportSecurity": {"NSAllowsLocalNetworking": True},
        }
        with (app / "Contents" / "Info.plist").open("wb") as handle:
            plistlib.dump(installer_info, handle)
        launcher = resources / "launcher-template.app"
        launcher_resources = launcher / "Contents" / "Resources"
        launcher_executable = launcher / "Contents" / "MacOS"
        launcher_executable.mkdir(parents=True)
        launcher_resources.mkdir(parents=True)
        shutil.copy2(binaries["Launcher"], launcher_executable / "MemoJournal")
        shutil.copy2(project / "installer" / "icons" / "journal.icns", launcher_resources / "icon.icns")
        shutil.copy2(manifest_path, launcher_resources / "install-manifest.json")
        shutil.copytree(payload, launcher_resources / "app")
        launcher_info = {
            **installer_info,
            "CFBundleExecutable": "MemoJournal",
            "CFBundleIdentifier": "com.memo.journal.browser-launcher",
            "CFBundleName": "记忆手帐",
            "CFBundleDisplayName": "记忆手帐",
            "LSUIElement": True,
            "LSMultipleInstancesProhibited": True,
            "NSUserNotificationAlertStyle": "alert",
        }
        with (launcher / "Contents" / "Info.plist").open("wb") as handle:
            plistlib.dump(launcher_info, handle)
        for bundle in (launcher, app):
            sign_arguments = ["/usr/bin/codesign", "--force", "--sign", identity]
            if identity != "-":
                sign_arguments.extend(["--options", "runtime", "--timestamp"])
            run(*sign_arguments, bundle)
            run("/usr/bin/codesign", "--verify", "--strict", bundle)
        run(executable / "MemoJournalInstaller", "--self-test")
        run(launcher_executable / "MemoJournal", "--self-test")
        run(launcher_executable / "MemoJournal", "--notification-self-test")
        run(executable / "MemoJournalInstaller", "--verify-payload", launcher_resources)
        run("/usr/bin/ditto", "-c", "-k", "--sequesterRsrc", "--keepParent", app, archive)
        # Both formats contain this exact installer bundle. The image source is
        # an isolated directory, never the checkout or the whole output folder.
        image_source = temporary / "disk-image-source"
        image_source.mkdir()
        run("/usr/bin/ditto", app, image_source / app.name)
        run(
            "/usr/bin/hdiutil", "create", "-quiet", "-format", "UDZO",
            "-fs", "HFS+", "-volname", f"记忆手帐安装器 {version}",
            "-srcfolder", image_source, "-o", disk_image,
        )
        run("/usr/bin/hdiutil", "verify", "-quiet", disk_image)
        publish_artifacts(
            [(app, app_target), (archive, archive_target), (disk_image, disk_image_target)],
            temporary / "previous-artifacts",
        )
    return app_target, archive_target, disk_image_target


if __name__ == "__main__":
    if len(sys.argv) != 4:
        raise SystemExit("Usage: build.py PAYLOAD_DIRECTORY INSTALL_MANIFEST OUTPUT_DIRECTORY")
    built, zipped, disk_image = build(*(Path(value).resolve() for value in sys.argv[1:]))
    print(f"macOS installer: {built}")
    print(f"macOS ZIP download: {zipped}")
    print(f"macOS DMG download: {disk_image}")
