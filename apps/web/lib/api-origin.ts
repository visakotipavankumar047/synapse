export function apiOrigin() {
  const baseUrl = process.env.SYNAPSE_API_URL ??
    (process.env.SYNAPSE_RUNTIME === "workers" ? undefined : "http://127.0.0.1:8080");
  if (!baseUrl) return null;

  const headers = new Headers();
  const accessId = process.env.SYNAPSE_ACCESS_CLIENT_ID;
  const accessSecret = process.env.SYNAPSE_ACCESS_CLIENT_SECRET;

  if (accessId && accessSecret) {
    headers.set("CF-Access-Client-Id", accessId);
    headers.set("CF-Access-Client-Secret", accessSecret);
  }

  return { baseUrl, headers };
}
