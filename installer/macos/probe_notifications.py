#!/usr/bin/env python3
"""Run a real UNUserNotificationCenter callback in an isolated test bundle.

Does not request notification permission, use the production bundle identity,
read journal data, contact the journal service, or clear unrelated notifications.
"""

import json
import os
from pathlib import Path
import platform
import plistlib
import shutil
import subprocess
import sys
import tempfile
import uuid


def main():
    source = Path(__file__).resolve().parent
    with tempfile.TemporaryDirectory(prefix="memo-notification-probe-", dir="/tmp") as directory:
        root = Path(directory)
        app = root / "IsolatedNotificationProbe.app"
        executable = app / "Contents/MacOS/IsolatedNotificationProbe"
        executable.parent.mkdir(parents=True)
        existing_identity = "--existing-identity" in sys.argv
        identity = "com.memo.journal.browser-launcher" if existing_identity else "com.memo.journal.notification-probe." + uuid.uuid4().hex
        info = {"CFBundleIdentifier":identity,"CFBundleName":"记忆手帐独立通知验收","CFBundleExecutable":executable.name,"CFBundlePackageType":"APPL","CFBundleVersion":"1","CFBundleShortVersionString":"1.0","LSUIElement":True,"LSMinimumSystemVersion":"11.0"}
        with (app / "Contents/Info.plist").open("wb") as handle:
            plistlib.dump(info, handle)
        architecture = "arm64" if platform.machine() == "arm64" else "x86_64"
        subprocess.run(["/usr/bin/xcrun","swiftc","-swift-version","5","-parse-as-library","-target",architecture + "-apple-macosx11.0","-module-cache-path",str(Path(tempfile.gettempdir()) / "memo-journal-swift-module-cache"),str(source / "Common.swift"),str(source / "Notifications.swift"),str(source / "NotificationSystemProbe.swift"),"-o",str(executable)], check=True)
        subprocess.run(["/usr/bin/codesign","--force","--sign","-",str(app)],check=True)
        report = root / "callback-report.json"
        env = {**os.environ,"MEMO_NOTIFICATION_PROBE_REPORT":str(report)}
        if existing_identity:
            env["MEMO_NOTIFICATION_PROBE_ONLY_AUTHORIZED"] = "1"
        subprocess.run([str(executable)],env=env,timeout=35,check=True)
        value = json.loads(report.read_text())
        assert value["bundleIdentifier"] == identity and value["requestedAuthorization"] is False
        assert value.get("actualSubmissionCallback") is True or (existing_identity and value.get("skippedReason")), value
        assert value.get("ownPendingAfterCleanup") is False and value.get("ownDeliveredAfterCleanup") is False, value
        report_arguments = [value for value in sys.argv[1:] if not value.startswith("--")]
        if report_arguments:
            Path(report_arguments[0]).write_text(json.dumps(value,ensure_ascii=False,indent=2) + "\n")
        print(json.dumps(value,ensure_ascii=False,indent=2))


if __name__ == "__main__":
    main()
