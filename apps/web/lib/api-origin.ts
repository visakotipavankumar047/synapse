export function apiOrigin() {
  return process.env.SYNAPSE_API_URL ||
    (process.env.VERCEL === "1" ? undefined : "http://127.0.0.1:8080");
}
