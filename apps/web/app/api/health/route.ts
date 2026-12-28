import { connection } from "next/server";
import { apiOrigin } from "@/lib/api-origin";

async function isRunning(origin: ReturnType<typeof apiOrigin>, path: string, service: string) {
  if (!origin) return false;

  try {
    const response = await fetch(new URL(path, origin.baseUrl), {
      headers: origin.headers,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) return false;

    const health = await response.json();
    return health?.service === service && health?.status === "running";
  } catch {
    return false;
  }
}

export async function GET() {
  await connection();
  const origin = apiOrigin();
  const [api, ai] = await Promise.all([
    isRunning(origin, "/health", "synapse-api"),
    isRunning(origin, "/ai/health", "synapse-ai-engine"),
  ]);

  return Response.json({ api, ai }, {
    headers: { "Cache-Control": "no-store" },
  });
}
