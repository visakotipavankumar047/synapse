"""Import local Codex and Antigravity snapshots from the current Nessie workspace."""

import argparse
from http.client import HTTPConnection
import json
from pathlib import Path
import subprocess
from urllib.parse import urlencode, urlsplit

from connectors import service_env
from functions import redact


PROVIDERS = {"codex": "codex_chat", "antigravity": "antigravity_chat"}


def nessie(*args):
    try:
        result = subprocess.run(
            ["nessie", *map(str, args)], capture_output=True, check=True, timeout=20,
        )
        return json.loads(result.stdout)
    except FileNotFoundError:
        raise RuntimeError("Install the Nessie CLI and connect Codex and Antigravity in Nessie.") from None
    except (subprocess.SubprocessError, ValueError):
        raise RuntimeError(f"Nessie {args[0]} failed. Check `nessie status` and the connected sources.") from None


def pages(*args):
    offset = 0
    while True:
        page = nessie(*args, "--limit", 100, "--offset", offset, "--json")
        yield from page["nodes"]
        if not page["hasMore"]:
            return
        if not page["nodes"]:
            raise RuntimeError("Nessie returned an empty continuation page.")
        offset += len(page["nodes"])


def project_sessions(workspace):
    for root in pages("ls", "--owner", "me"):
        provider = (root.get("integration") or {}).get("provider")
        if root.get("kind") != "integration_root" or provider not in PROVIDERS:
            continue
        for node in pages("find", root["id"], "--type", "transcript", "--owner", "me", "--initiated", "human"):
            folder = node.get("workspacePath")
            if (
                node.get("kind") == PROVIDERS[provider]
                and folder
                and Path(folder).resolve().is_relative_to(workspace)
            ):
                yield provider, node


def read_messages(node_id):
    first = nessie("transcript", "get", node_id, "--offset", 0, "--limit", 1)
    total = first["totalChunks"]
    messages, remaining = [], 32000
    for index in range(total - 1, max(-1, total - 25), -1):
        chunk = first if index == 0 else nessie(
            "transcript", "get", node_id, "--offset", index, "--limit", 1,
        )
        role, _, content = chunk["content"].partition(":")
        if role not in {"user", "assistant"} or not content.strip():
            continue
        content = redact(content.strip())[:min(8000, remaining)].rstrip()
        if content:
            messages.append({"id": f"m{index + 1}", "role": role, "content": content})
            remaining -= len(content)
        if not remaining:
            break
    return list(reversed(messages))


def api_origin():
    origin = urlsplit(service_env().get("SYNAPSE_API_URL") or "http://127.0.0.1:8080")
    if (origin.scheme != "http" or origin.hostname not in {"127.0.0.1", "localhost", "::1"}
            or origin.username is not None or origin.query or origin.fragment
            or origin.path not in {"", "/"}):
        raise RuntimeError("Set SYNAPSE_API_URL to the local Rust API address printed by npm run dev.")
    return origin.hostname, origin.port or 80


def call_api(origin, path, body=None):
    connection = HTTPConnection(*origin, timeout=10)
    try:
        if body is None:
            connection.request("GET", path)
        else:
            payload = json.dumps(body, ensure_ascii=False).encode()
            connection.request("POST", path, payload, {"Content-Type": "application/json"})
        response = connection.getresponse()
        return response.status, json.loads(response.read())
    except (OSError, ValueError):
        raise RuntimeError("Could not read the local Synapse API. Start it with npm run dev.") from None
    finally:
        connection.close()


def existing_sessions(origin, project, source):
    external_ids, offset = set(), 0
    while True:
        query = urlencode({"project": project, "source": source, "limit": 100, "offset": offset})
        status, rows = call_api(origin, f"/sessions?{query}")
        if status != 200 or not isinstance(rows, list):
            raise RuntimeError("Restart the Synapse dev stack to use the agent import API.")
        external_ids.update(row["external_id"] for row in rows)
        if len(rows) < 100:
            return external_ids
        offset += len(rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", type=Path, default=Path(__file__).resolve().parents[2])
    parser.add_argument("--dry-run", action="store_true", help="Count matching sessions without importing.")
    args = parser.parse_args()
    workspace = args.workspace.resolve(strict=True)
    project = workspace.name

    sessions = list(project_sessions(workspace))
    print(f"Workspace: {project}")
    for provider in PROVIDERS:
        print(f"{provider}: {sum(source == provider for source, _ in sessions)} matching sessions")
    if args.dry_run or not sessions:
        return

    origin = api_origin()
    existing = {source: existing_sessions(origin, project, source) for source in PROVIDERS}
    imported, skipped = 0, 0
    for source, node in sessions:
        external_id = node.get("sourceId") or node["id"]
        if external_id in existing[source]:
            skipped += 1
            continue
        messages = read_messages(node["id"])
        if not messages:
            skipped += 1
            continue
        body = {
            "source": source, "external_id": external_id, "project": project,
            "title": redact(node.get("name") or f"{source} session")[:120], "messages": messages,
        }
        status, _ = call_api(origin, "/sessions", body)
        if status not in {200, 201}:
            raise RuntimeError(f"Synapse rejected a {source} session (HTTP {status}).")
        existing[source].add(external_id)
        imported += status == 201
        skipped += status == 200
    print(f"Imported {imported}; skipped {skipped} existing or empty sessions.")


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, OSError, ValueError) as error:
        raise SystemExit(str(error)) from None
