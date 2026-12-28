"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { disconnectConnector, pairConnector, pairingCode, usesLocalConnector } from "@/lib/companion";
import { PanelTitle } from "./shared";

const subscribe = () => () => {};

export function LocalConnection() {
  const hosted = useSyncExternalStore(subscribe, usesLocalConnector, () => false);
  const connected = useSyncExternalStore(subscribe, () => Boolean(pairingCode()), () => false);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [remember, setRemember] = useState(false);

  useEffect(() => {
    if (!usesLocalConnector()) return;
    const match = /^#pair=([a-f0-9]{48})$/.exec(window.location.hash);
    if (!match) return;
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    void pairConnector(match[1], true)
      .then(() => window.location.replace("/overview"))
      .catch((failure: Error) => {
        setCode(match[1]);
        setRemember(true);
        setError(failure.message);
      });
  }, []);

  async function connect(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await pairConnector(code.trim(), remember);
      window.location.replace("/overview");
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
    }}>Disconnect this browser</button> : <form className="sample-import" onSubmit={connect}>
      <p className="panel-copy">On your Mac, open <strong>Install Synapse Connector.command</strong> from the Synapse folder. When Chrome asks, allow loopback access. If you already have a pairing code, you can enter it below.</p>
      <label><span>Pairing code</span><input type="password" autoComplete="off" value={code} onChange={(event) => setCode(event.target.value)} required /></label>
      <button className="dash-button primary" disabled={busy}>{busy ? "Connecting…" : "Connect this computer"}</button>
      {error && <p className="panel-copy" role="alert">{error}</p>}
    </form>}
  </section>;
}
