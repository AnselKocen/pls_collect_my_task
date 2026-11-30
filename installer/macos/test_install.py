#!/usr/bin/env python3
"""Isolated macOS installer acceptance test; never opens the user's journal.

Cached acceptance: test_install.py INSTALLER.app VERIFIED_NODE_ARCHIVE [REPORT.json]
Cold download:     test_install.py INSTALLER.app --fresh-download --report REPORT.json

Both modes use private temporary directories, a minimal PATH, and explicitly
missing AI CLIs. When a ChatGPT application Node is present, also verify that
the installer discovers and reuses it without creating a downloads directory.
The optional --app-node path makes that reuse case mandatory at the given path.
"""

import argparse
from contextlib import contextmanager
import errno
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import socket
import subprocess
import tempfile
from urllib.parse import urlparse


def run(arguments, env, success=True, timeout=150):
    result = subprocess.run([str(value) for value in arguments], env=env, capture_output=True, text=True, timeout=timeout)
    if (result.returncode == 0) != success:
        raise RuntimeError(result.stdout + result.stderr)
    return result.stdout


def digest(filename):
    value = hashlib.sha256()
    with Path(filename).open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            value.update(chunk)
    return value.hexdigest()


def free_port():
    with socket.socket() as reservation:
        reservation.bind(("127.0.0.1", 0))
        return reservation.getsockname()[1]


def smoke(installed, support, env, port=None):
    output = run([installed / "Contents/MacOS/MemoJournal", "--smoke-test", support, str(port if port is not None else free_port())], env)
    assert "Native URLSession localhost health and service identity check passed" in output
    assert not (support / "control/.server-state.json").exists()
    assert not (support / "control/.server.pid").exists()
    return output


@contextmanager
def occupied_default_port():
    """Keep an owned listener, or observe an existing listener without sending data."""
    listener = socket.socket()
    mode = "test-owned listener"
    try:
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            listener.bind(("127.0.0.1", 3013))
            listener.listen(16)
        except OSError as error:
            if error.errno != errno.EADDRINUSE:
                raise
            listener.close()
            listener = None
            mode = "pre-existing listener (not modified)"
        with socket.create_connection(("127.0.0.1", 3013), timeout=2):
            pass
        yield mode
        with socket.create_connection(("127.0.0.1", 3013), timeout=2):
            pass
    finally:
        if listener is not None:
            listener.close()


def test_occupied_port(executable, work, env, archive, archive_name, timeout):
    support = work / "port-conflict-support"
    parent = work / "默认端口被占用 install"
    downloads = support / "runtime/downloads"
    downloads.mkdir(parents=True)
    shutil.copyfile(archive, downloads / archive_name)
    assert not (support / "launcher.json").exists()
    assert not (support / "control/.server-state.json").exists()
    with occupied_default_port() as listener_mode:
        run([executable, "--install-test", parent, support, "--private-runtime-test"], env, timeout=timeout)
        settings = json.loads((support / "launcher.json").read_text())
        selected = settings["port"]
        assert 1024 <= selected <= 65535 and selected != 3013, settings
        installed = parent / "记忆手帐.app"
        smoke(installed, support, env, port=selected)
        with socket.create_connection(("127.0.0.1", 3013), timeout=2):
            pass
        run([executable, "--install-test", parent, support, "--private-runtime-test"], env, timeout=timeout)
        assert json.loads((support / "launcher.json").read_text())["port"] == selected, "Reinstall changed the stored launcher port"
        smoke(installed, support, env, port=selected)
    return {"defaultPort": 3013, "originalListener": listener_mode, "selectedPort": selected, "persistedOnReinstall": True, "originalListenerStillAvailable": True}


def test_application_runtime(executable, work, env, application_node, timeout):
    support = work / "existing-app-support"
    parent = work / "已有应用 Node 复用 install"
    assert not support.exists()
    before = application_node.stat()
    run([executable, "--install-test", parent, support], env, timeout=timeout)
    record = json.loads((support / "runtime.json").read_text())
    assert record["source"] == "existing", record
    assert Path(record["nodePath"]).resolve() == application_node.resolve(), record
    assert not (support / "runtime/downloads").exists(), "Reusing an installed runtime must not download another runtime"
    smoke(parent / "记忆手帐.app", support, env)
    assert not (support / "runtime/downloads").exists(), "Launcher startup unexpectedly downloaded a runtime"
    after = application_node.stat()
    assert (before.st_size, before.st_mtime_ns) == (after.st_size, after.st_mtime_ns), "Existing application runtime was modified"
    version = run([application_node, "-p", "process.versions.node"], env).strip()
    return {"path": str(application_node), "version": version, "source": record["source"], "downloadsCreated": False}


def parse_arguments():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("installer", type=Path)
    parser.add_argument("archive", type=Path, nargs="?")
    parser.add_argument("legacy_report", type=Path, nargs="?")
    parser.add_argument("--report", type=Path)
    parser.add_argument("--fresh-download", action="store_true", help="Start without a runtime archive cache and perform a real download")
    parser.add_argument("--app-node", type=Path, help="Require discovery and reuse of this installed application Node")
    parser.add_argument("--install-timeout", type=float, default=1200, help="Installer timeout, including all official and mirror attempts (seconds)")
    args = parser.parse_args()
    if not args.fresh_download and args.archive is None:
        parser.error("Pass a verified archive for cached acceptance, or use --fresh-download")
    if args.install_timeout <= 0:
        parser.error("--install-timeout must be positive")
    if args.report and args.legacy_report:
        parser.error("Use either the positional report path or --report")
    return args


def main():
    args = parse_arguments()
    installer = args.installer.resolve()
    archive = args.archive.resolve() if args.archive is not None else None
    resources = installer / "Contents/Resources"
    executable = installer / "Contents/MacOS/MemoJournalInstaller"
    manifest = json.loads((resources / "install-manifest.json").read_text())
    architecture = "arm64" if platform.machine() == "arm64" else "x64"
    expected = manifest["runtime"]["platforms"]["darwin-" + architecture]
    if archive is not None:
        assert digest(archive) == expected["sha256"], "Input archive does not match the pinned official SHA256"
    archive_name = Path(urlparse(expected["url"]).path).name
    application_node = args.app_node or Path("/Applications/ChatGPT.app/Contents/Resources/node")
    if args.app_node and not application_node.is_file():
        raise RuntimeError("Required installed application Node is missing: " + str(application_node))
    checks = []
    evidence = {"mode": "fresh-download" if args.fresh_download else "verified-cache", "inputArchive": str(archive) if archive else None}
    env = {**os.environ, "PATH": "/usr/bin:/bin"}
    env.pop("ELECTRON_RUN_AS_NODE", None)
    with tempfile.TemporaryDirectory(prefix="memo-macos-acceptance-", dir="/tmp") as work:
        work = Path(work).resolve()
        for key in ("CLAUDE_CLI", "CODEX_CLI", "CODEBUDDY_CLI"):
            env[key] = str(work / ("explicitly-missing-" + key))
        if application_node.is_file():
            evidence["existingApplicationRuntime"] = test_application_runtime(executable, work, env, application_node, args.install_timeout)
            checks.append("Minimal PATH discovers installed application Node; source=existing; no private downloads; native service starts and stops")
        else:
            evidence["existingApplicationRuntime"] = {"skipped": True, "reason": "No installed ChatGPT application Node on this host"}
        support = work / "support"
        downloads = support / "runtime/downloads"
        cached = downloads / (archive_name + ".partial")
        if args.fresh_download:
            assert not support.exists(), "Cold download acceptance must start with a completely new support directory"
        else:
            downloads.mkdir(parents=True)
            shutil.copyfile(archive, cached)
        parent = work / "中文与空格 install"
        output = run([executable, "--install-test", parent, support, "--private-runtime-test"], env, timeout=args.install_timeout)
        evidence["initialInstallOutput"] = output[-16000:]
        assert not cached.exists()
        downloaded = downloads / archive_name
        assert downloaded.exists()
        assert digest(downloaded) == expected["sha256"], "Runtime download differs from the pinned official SHA256"
        evidence["verifiedArchive"] = {"bytes": downloaded.stat().st_size, "sha256": digest(downloaded)}
        log = support / "control/runtime-download.log"
        if args.fresh_download:
            log_text = log.read_text()
            assert "source=https://" in log_text and "official SHA256 matched" in log_text, "Cold install did not exercise a real verified transfer"
            evidence["downloadLog"] = log_text[-16000:]
            checks.append("Completely empty cache downloads a real official-or-mirror archive, verifies the pinned official SHA256, and extracts private Node")
        record = json.loads((support / "runtime.json").read_text())
        node = Path(record["nodePath"])
        assert record["source"] == "private" and node.resolve().is_relative_to(support.resolve()), {"record": record, "support": str(support), "nodeCanonical": str(node.resolve())}
        runtime_files = {str(value.relative_to(node.parent.parent)) for value in node.parent.parent.rglob("*") if value.is_file()}
        assert runtime_files == {"bin/node", "LICENSE"}
        if not args.fresh_download:
            checks.append("Official SHA256 archive cache, complete partial promotion, private Node extraction without npm or headers")
        version = run([node, "-p", "process.versions.node"], env).strip()
        assert version == manifest["runtime"]["version"], version
        installed = parent / "记忆手帐.app"
        store = installed / "Contents/Resources/app/storage/store.js"
        seed = "const {Store}=require(process.argv[1]);const s=new Store(process.argv[2]);s.update('memos',v=>v.memos.push({id:'installer-preserved-note',content:'安装升级保留测试 🌱',tags:[],createdAt:'2026-11-29T00:00:00Z'}));s.close();"
        read = "const {Store}=require(process.argv[1]);const s=new Store(process.argv[2]);if(!s.read('memos').memos.some(v=>v.id==='installer-preserved-note'&&v.content==='安装升级保留测试 🌱'))process.exit(2);s.close();"
        run([node, "-e", seed, store, support / "data"], env)
        run([executable, "--install-test", parent, support, "--private-runtime-test"], env, timeout=args.install_timeout)
        assert (parent / ".记忆手帐.previous.app").is_dir()
        run([node, "-e", read, store, support / "data"], env)
        run(["/usr/bin/codesign", "--verify", "--strict", installed], env)
        checks.append("Chinese and space installation path, reinstall with previous program backup, existing SQLite record retained, signature retained")
        smoke(installed, support, env)
        run([node, "-e", read, store, support / "data"], env)
        checks.append("Native private Node start, URLSession localhost health/identity, clean stop, user record retained, no model calls")
        corrupt = work / "corrupted-resources"
        corrupt.mkdir()
        shutil.copy2(resources / "install-manifest.json", corrupt / "install-manifest.json")
        shutil.copytree(installed / "Contents/Resources/app", corrupt / "app")
        with (corrupt / "app/package.json").open("ab") as handle:
            handle.write(b"\nTAMPERED\n")
        run([executable, "--verify-payload", corrupt], env, success=False)
        run([node, "-e", read, store, support / "data"], env)
        checks.append("Tampered program payload rejected; active program and SQLite record retained")
        if not args.fresh_download:
            evidence["occupiedDefaultPort"] = test_occupied_port(executable, work, env, archive, archive_name, args.install_timeout)
            checks.append("First install selects and persists an independent port when 3013 is occupied; packaged service starts/stops; original listener remains available")
    report = {"platform": "darwin-" + architecture, "version": manifest["app"]["version"], "checks": checks, "passed": True, "evidence": evidence, "limitations": ["Intel binary is cross-compiled; this test uses the current Mac architecture", "Gatekeeper trust requires Developer ID signing and notarization", "Notification permission and menu interactions require a desktop session"]}
    report_path = args.report or args.legacy_report
    if report_path:
        report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
