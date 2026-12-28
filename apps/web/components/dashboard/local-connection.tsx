"use client";

import { useState, useSyncExternalStore } from "react";
import { disconnectConnector, pairConnector, pairingCode, usesLocalConnector } from "@/lib/companion";
import { PanelTitle } from "./shared";

const subscribe = () => () => {};

export function LocalConnection() {
  const hosted = useSyncExternalStore(subscribe, usesLocalConnector, () => false);
  const connected = useSyncExternalStore(subscribe, () => Boolean(pairingCode()), () => false);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function connect(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await pairConnector(code.trim());
      window.location.reload();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not pair this computer.");
    } finally {
      setBusy(false);
    }
  }

  if (!hosted) return null;
  return <section className="dash-panel">
    <PanelTitle title="This computer" description="Read Codex, Gemini CLI, and Antigravity sessions from local SQLite." />
    {connected ? <button type="button" className="dash-button" onClick={() => {
      disconnectConnector();
      window.location.reload();
    }}>Disconnect this tab</button> : <form className="sample-import" onSubmit={connect}>
      <p className="panel-copy">Run <code>npm run connect</code> in the Synapse repository on this computer. Enter the code it prints and allow loopback access when prompted.</p>
      <label><span>Pairing code</span><input type="password" autoComplete="off" value={code} onChange={(event) => setCode(event.target.value)} required /></label>
      <button className="dash-button primary" disabled={busy}>{busy ? "Connecting…" : "Connect this computer"}</button>
      {error && <p className="panel-copy" role="alert">{error}</p>}
    </form>}
  </section>;
}
