export function apiOrigin() {
  return process.env.SYNAPSE_API_SERVICE_URL || (process.env.VERCEL === "1"
    ? undefined
    : process.env.SYNAPSE_API_URL || "http://127.0.0.1:8080");
}

export function apiEndpoint(baseUrl: string, path: string) {
  const base = new URL(baseUrl);
  base.pathname = base.pathname.replace(/\/+$/, "") + "/" + path;
  return base;
}
