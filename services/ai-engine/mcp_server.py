import argparse
from hmac import compare_digest

import uvicorn
from mcp.server.mcpserver import MCPServer
from mcp.server.transport_security import TransportSecuritySettings
from starlette.datastructures import Headers
from starlette.responses import JSONResponse

from connectors import rust_health, service_env

server = MCPServer("Synapse")


@server.tool()
def synapse_health() -> dict[str, bool]:
    """Check the Rust API and Python AI engine through the Rust API."""
    return rust_health()


def run_http() -> None:
    token = service_env().get("SYNAPSE_MCP_TOKEN") or ""
    if not token:
        raise SystemExit("Set SYNAPSE_MCP_TOKEN before starting the MCP HTTP server.")
    expected = f"Bearer {token}".encode()

    app = server.streamable_http_app(
        json_response=True,
        stateless_http=True,
        host="0.0.0.0",
        transport_security=TransportSecuritySettings(
            enable_dns_rebinding_protection=True,
            allowed_hosts=["127.0.0.1:9000", "localhost:9000"],
            allowed_origins=["http://127.0.0.1:9000", "http://localhost:9000"],
        ),
    )

    async def authenticated(scope, receive, send):
        if scope["type"] == "http":
            header = Headers(scope=scope).get("authorization", "").encode()
            if not compare_digest(header, expected):
                response = JSONResponse(
                    {"error": "Unauthorized"},
                    status_code=401,
                    headers={"WWW-Authenticate": "Bearer"},
                )
                await response(scope, receive, send)
                return
        await app(scope, receive, send)

    uvicorn.run(authenticated, host="0.0.0.0", port=9000, timeout_graceful_shutdown=10)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--http", action="store_true", help="Run the bearer-authenticated HTTP transport")
    if parser.parse_args().http:
        run_http()
    else:
        server.run()
