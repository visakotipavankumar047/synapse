import { NextRequest } from "next/server";
import { apiOrigin } from "@/lib/api-origin";

const ALLOWED_ROOTS = new Set(["sessions", "projects", "decisions", "analytics", "usage", "sync", "search", "ai"]);

async function proxy(request: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params;
  if (!path.length || !ALLOWED_ROOTS.has(path[0])) {
    return Response.json({ error: "not_found", message: "Unknown API endpoint." }, { status: 404 });
  }

  const origin = apiOrigin();
  if (!origin) {
    return Response.json(
      { error: "api_unconfigured", message: "Synapse API origin is not configured." },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }
  const { baseUrl, headers } = origin;
  const callsAi = request.method === "POST" &&
    (path[0] === "ai" || path[0] === "search" || (path[0] === "sessions" && path[2] === "extract"));

  const init: RequestInit = {
    method: request.method,
    headers,
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(callsAi ? 55_000 : 15_000),
  };

  if (request.method !== "GET" && request.method !== "HEAD") {
    headers.set("content-type", request.headers.get("content-type") ?? "application/json");
    init.body = await request.text();
  }

  try {
    const target = new URL(`/${path.map(encodeURIComponent).join("/")}`, baseUrl);
    target.search = request.nextUrl.search;
    const upstream = await fetch(target, init);
    const body = await upstream.text();
    return new Response(body, {
      status: upstream.status,
      headers: {
        "content-type": upstream.headers.get("content-type") ?? "application/json",
        "cache-control": "no-store",
      },
    });
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      return Response.json({ error: "api_timeout", message: "Synapse API did not respond in time." }, { status: 504 });
    }
    return Response.json(
      { error: "api_unavailable", message: "Synapse API is unavailable." },
      { status: 502, headers: { "cache-control": "no-store" } },
    );
  }
}

export const GET = proxy;
export const POST = proxy;
