const hostedOrigin = "https://synapse-alpha-seven.vercel.app";
const connectorOrigin = "http://127.0.0.1:8765";
const storageKey = "synapse.local-pairing";

export function usesLocalConnector() {
  return typeof window !== "undefined" && window.location.origin === hostedOrigin;
}

export function pairingCode() {
  return sessionStorage.getItem(storageKey);
}

export function disconnectConnector() {
  sessionStorage.removeItem(storageKey);
}

export function connectorFetch(path: string, code: string, init?: RequestInit) {
  const headers = new Headers(init?.headers);
  headers.set("Authorization", `Bearer ${code}`);
  const options: RequestInit & { targetAddressSpace: "loopback" } = {
    ...init,
    headers,
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    targetAddressSpace: "loopback",
  };
  return fetch(connectorOrigin + path, options);
}

export async function pairConnector(code: string) {
  if (!/^[a-f0-9]{48}$/.test(code)) throw new Error("Enter the full pairing code from your terminal.");
  let response;
  try {
    response = await connectorFetch("/health", code, { signal: AbortSignal.timeout(30000) });
  } catch {
    throw new Error("Start npm run connect on this computer and allow loopback access in your browser.");
  }
  if (response.status === 401) throw new Error("That code did not match. Use the code from the running connector.");
  if (!response.ok || (await response.json()).api !== true) {
    throw new Error("The connector could not reach the local Rust API.");
  }
  sessionStorage.setItem(storageKey, code);
}
