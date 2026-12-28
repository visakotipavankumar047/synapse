#!/usr/bin/env python3
"""Install or remove the per-user macOS Synapse connector."""

import argparse
import json
import os
import plistlib
import re
import secrets
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

LABEL = "com.synapse.local-connector"
SITE = "https://synapse-alpha-seven.vercel.app"
ROOT = Path(__file__).resolve().parent


def tool_path():
    home = Path.home()
    nvm = home / ".nvm/versions/node"
    versions = sorted(
        (folder for folder in nvm.glob("v*") if re.fullmatch(r"v\d+\.\d+\.\d+", folder.name)),
        key=lambda folder: tuple(map(int, folder.name[1:].split("."))),
        reverse=True,
    )
    folders = [os.environ.get("PATH", ""), str(home / ".cargo/bin"), str(home / ".local/bin")]
    folders.extend(str(version / "bin") for version in versions)
    folders.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"])
    return os.pathsep.join(folder for folder in folders if folder)


def run_launchctl(*args, check=True):
    return subprocess.run(
        ["/bin/launchctl", *args], check=check, capture_output=True, text=True, timeout=20,
    )


def pairing_code(path):
    if path.is_symlink():
        raise RuntimeError("The pairing file cannot be a symbolic link.")
    try:
        with open(path, "x", opener=lambda name, flags: os.open(name, flags, 0o600)) as file:
            file.write(secrets.token_hex(24) + "\n")
    except FileExistsError:
        pass
    if not path.is_file() or path.stat().st_uid != os.getuid():
        raise RuntimeError("The pairing file has unexpected ownership or type.")
    path.chmod(0o600)
    code = path.read_text().strip()
    if not re.fullmatch(r"[a-f0-9]{48}", code):
        raise RuntimeError("The pairing file is invalid. Uninstall and reinstall the connector.")
    return code


def wait_until_ready(code, log):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    request = urllib.request.Request(
        "http://127.0.0.1:8765/health",
        headers={"Origin": SITE, "Authorization": "Bearer " + code},
    )
    deadline = time.monotonic() + 300
    while time.monotonic() < deadline:
        try:
            with opener.open(request, timeout=3) as response:
                if json.load(response).get("api") is True:
                    return
        except urllib.error.HTTPError as error:
            if error.code == 401:
                raise RuntimeError("A manually started connector is using port 8765. Close it and reopen the installer.") from None
        except (OSError, ValueError):
            pass
        time.sleep(1)
    raise RuntimeError(f"The connector did not become ready. Check {log}.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--uninstall", action="store_true", help="Stop the login item and revoke its pairing code.")
    args = parser.parse_args()
    if sys.platform != "darwin":
        raise RuntimeError("This installer requires macOS.")

    home = Path.home()
    state = home / "Library/Application Support/Synapse Connector"
    plist = home / "Library/LaunchAgents" / (LABEL + ".plist")
    code_file = state / "pairing-code"
    domain = f"gui/{os.getuid()}"
    service = f"{domain}/{LABEL}"
    registered = run_launchctl("print", service, check=False).returncode == 0

    if args.uninstall:
        if registered:
            run_launchctl("bootout", service)
        plist.unlink(missing_ok=True)
        code_file.unlink(missing_ok=True)
        print("Synapse connector removed. Your SQLite database is still in the repository.")
        return

    path = tool_path()
    node = shutil.which("node", path=path)
    if not node or not shutil.which("cargo", path=path) or not shutil.which("python3", path=path):
        raise RuntimeError("Install Node.js, Rust and Python before setting up the Synapse connector.")

    state.mkdir(mode=0o700, parents=True, exist_ok=True)
    if state.is_symlink() or state.stat().st_uid != os.getuid():
        raise RuntimeError("The connector support folder must belong to your account.")
    state.chmod(0o700)
    code = pairing_code(code_file)
    log = state / "connector.log"
    configuration = {
        "Label": LABEL,
        "ProgramArguments": [node, str(ROOT / "scripts/dev.mjs"), "--companion", str(code_file)],
        "WorkingDirectory": str(ROOT),
        "EnvironmentVariables": {"PATH": path},
        "RunAtLoad": True,
        "KeepAlive": {"SuccessfulExit": False},
        "ThrottleInterval": 30,
        "StandardOutPath": str(log),
        "StandardErrorPath": str(log),
    }
    if registered:
        run_launchctl("bootout", service)

    plist.parent.mkdir(parents=True, exist_ok=True)
    with plist.with_suffix(".tmp").open("wb") as file:
        plistlib.dump(configuration, file)
    plist.with_suffix(".tmp").replace(plist)
    run_launchctl("bootstrap", domain, str(plist))
    print("Starting Synapse. The first start may take a few minutes.", flush=True)
    wait_until_ready(code, log)
    pairing_url = f"{SITE}/integrations#pair={code}"
    chrome = subprocess.run(
        ["/usr/bin/open", "-a", "Google Chrome", pairing_url], capture_output=True, timeout=15,
    )
    if chrome.returncode != 0:
        subprocess.run(["/usr/bin/open", pairing_url], check=True, capture_output=True, timeout=15)
    print("Synapse is ready. Allow loopback access in your browser when prompted.")


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as error:
        raise SystemExit(f"Could not update the macOS login item (exit {error.returncode}).") from None
    except (OSError, RuntimeError, subprocess.TimeoutExpired) as error:
        raise SystemExit(str(error)) from None
