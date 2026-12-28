"""Install the Synapse connector for the current Windows user."""

import argparse
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SITE = "https://synapse-alpha-seven.vercel.app"


def paths():
    local = Path(os.environ["LOCALAPPDATA"]) / "Synapse Connector"
    return local, local / "pairing-code", local / "run-id", local / "connector.log"


def read_text(path):
    try:
        return path.read_text(encoding="utf-8").strip()
    except FileNotFoundError:
        return ""


def shortcut(pythonw, *, remove=False):
    env = os.environ.copy()
    env["SYNAPSE_STARTUP_TARGET"] = str(pythonw)
    env["SYNAPSE_STARTUP_ARGS"] = subprocess.list2cmdline([str(Path(__file__).resolve()), "--start"])
    command = """
$ErrorActionPreference = 'Stop'
$startup = [Environment]::GetFolderPath('Startup')
if ([string]::IsNullOrWhiteSpace($startup)) { throw 'Could not find the current user startup folder.' }
$filename = Join-Path $startup 'Synapse Connector.lnk'
"""
    if remove:
        command += "if (Test-Path -LiteralPath $filename) { Remove-Item -LiteralPath $filename }"
    else:
        command += """
$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut($filename)
$link.TargetPath = $env:SYNAPSE_STARTUP_TARGET
$link.Arguments = $env:SYNAPSE_STARTUP_ARGS
$link.Description = 'Start the local Synapse connector'
$link.Save()
"""
    subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", command],
                   env=env, check=True, timeout=20, creationflags=subprocess.CREATE_NO_WINDOW)


def tool_path():
    default_cargo = Path.home() / ".cargo" / "bin"
    return os.pathsep.join([os.environ.get("PATH", ""), str(default_cargo)])


def supervise():
    # Import here so the installer can be inspected and its pure code tested on other OSes.
    import msvcrt

    state, secret, run_id, log = paths()
    generation = read_text(run_id)
    if not generation or not secret.is_file():
        return

    with (state / "connector.lock").open("a+b") as lock:
        lock.seek(0)
        for _ in range(100):
            if read_text(run_id) != generation:
                return
            try:
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
                break
            except OSError:
                time.sleep(0.2)
        else:
            return

        env = os.environ.copy()
        env["PATH"] = tool_path()
        env["SYNAPSE_PYTHON"] = str(Path(sys.executable).with_name("python.exe"))
        node = shutil.which("node", path=env["PATH"])
        with log.open("ab") as output:
            if not node or not shutil.which("cargo", path=env["PATH"]):
                output.write(b"Node.js and Rust must be available to the current Windows user.\n")
                return
            process = subprocess.Popen(
                [node, str(ROOT / "scripts" / "dev.mjs"), "--companion", str(secret)],
                cwd=ROOT, env=env, stdout=output, stderr=subprocess.STDOUT,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
            while process.poll() is None and read_text(run_id) == generation:
                time.sleep(0.5)
            if process.poll() is None:
                subprocess.run(
                    ["taskkill.exe", "/PID", str(process.pid), "/T", "/F"],
                    stdout=output, stderr=subprocess.STDOUT,
                    creationflags=subprocess.CREATE_NO_WINDOW, timeout=15,
                )
                process.wait(timeout=10)


def wait_for_connector(code, log):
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
        except (OSError, ValueError):
            pass
        time.sleep(1)
    raise RuntimeError(f"The connector did not become ready. Stop any manually started connector and check {log}.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--start", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--uninstall", action="store_true", help="Remove the startup shortcut and pairing credential.")
    args = parser.parse_args()
    if sys.platform != "win32":
        raise RuntimeError("This installer requires Windows.")

    if args.start:
        supervise()
        return

    state, secret, run_id, log = paths()
    pythonw = Path(sys.executable).with_name("pythonw.exe")
    if args.uninstall:
        shortcut(pythonw, remove=True)
        run_id.unlink(missing_ok=True)
        secret.unlink(missing_ok=True)
        print("Synapse connector removed. Your SQLite database was kept.")
        return

    path = tool_path()
    if not all(shutil.which(tool, path=path) for tool in ("node", "cargo")) or not pythonw.is_file():
        raise RuntimeError("Install Node.js, Rust, and Python for your Windows account, then reopen the installer.")

    state.mkdir(parents=True, exist_ok=True)
    try:
        with secret.open("x", encoding="utf-8") as file:
            file.write(secrets.token_hex(24))
    except FileExistsError:
        pass
    code = read_text(secret)
    if not re.fullmatch(r"[a-f0-9]{48}", code):
        raise RuntimeError("The pairing credential is invalid. Uninstall and reinstall the connector.")

    shortcut(pythonw)
    generation = secrets.token_hex(16)
    pending = state / f"run-id-{generation}"
    pending.write_text(generation, encoding="utf-8")
    pending.replace(run_id)
    subprocess.Popen(
        [str(pythonw), str(Path(__file__).resolve()), "--start"],
        cwd=ROOT, creationflags=subprocess.CREATE_NO_WINDOW,
    )
    print("Starting Synapse. The first start may take a few minutes.", flush=True)
    wait_for_connector(code, log)
    webbrowser.open(SITE + "/integrations")
    print("Synapse is ready. In Chrome, select Connect this computer, then Approve.")


if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError, subprocess.SubprocessError) as error:
        raise SystemExit(str(error)) from None
