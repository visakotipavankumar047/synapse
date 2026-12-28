const hostedOrigin = "https://synapse-alpha-seven.vercel.app";
const connectorOrigin = "http://127.0.0.1:8765";
const storageKey = "synapse.local-pairing";

export const connectorApprovalUrl = `${connectorOrigin}/approve`;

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

export async function redeemConnectorApproval(ticket: string) {
  let response;
  try {
    response = await connectorFetch("/pair", ticket, { method: "POST", signal: AbortSignal.timeout(30000) });
  } catch {
    throw new Error("Start the Synapse connector on this computer and allow loopback access in Chrome.");
  }
  if (response.status === 401) throw new Error("Approval expired. Connect this computer again.");
  if (!response.ok) throw new Error("The connector could not finish pairing. Connect this computer again.");
  const { token } = await response.json();
  if (typeof token !== "string" || !/^[a-f0-9]{48}$/.test(token)) throw new Error("Invalid connector response.");
  disconnectConnector();
  localStorage.setItem(storageKey, token);
}
