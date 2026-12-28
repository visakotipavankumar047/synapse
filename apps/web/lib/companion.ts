const hostedOrigin = "https://synapse-alpha-seven.vercel.app";
const connectorOrigin = "http://127.0.0.1:8765";
const storageKey = "synapse.local-pairing";

export function usesLocalConnector() {
  return typeof window !== "undefined" && window.location.origin === hostedOrigin;
}

export function pairingCode() {
  return localStorage.getItem(storageKey) || sessionStorage.getItem(storageKey);
}

export function disconnectConnector() {
  localStorage.removeItem(storageKey);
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

export async function pairConnector(code: string, remember = false) {
  if (!/^[a-f0-9]{48}$/.test(code)) throw new Error("Invalid pairing code. Open the Synapse connector installer again.");
  let response;
  try {
    response = await connectorFetch("/health", code, { signal: AbortSignal.timeout(30000) });
  } catch {
    throw new Error("Start the Synapse connector on this computer and allow loopback access in Chrome.");
  }
  if (response.status === 401) throw new Error("That code did not match. Use the code from the running connector.");
  if (!response.ok || (await response.json()).api !== true) {
    throw new Error("The connector could not reach the local Rust API.");
  }
  disconnectConnector();
  (remember ? localStorage : sessionStorage).setItem(storageKey, code);
}
