import { connection } from "next/server";

async function isRunning(baseUrl: string, path: string, service: string) {
  try {
    const response = await fetch(new URL(path, baseUrl), {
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
  const apiUrl = process.env.SYNAPSE_API_URL ?? "http://127.0.0.1:8080";
  const [api, ai] = await Promise.all([
    isRunning(apiUrl, "/health", "synapse-api"),
    isRunning(apiUrl, "/ai/health", "synapse-ai-engine"),
  ]);

  return Response.json({ api, ai }, {
    headers: { "Cache-Control": "no-store" },
  });
}
