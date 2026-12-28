"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import {
  connectorApprovalUrl,
  disconnectConnector,
  pairingCode,
  redeemConnectorApproval,
  usesLocalConnector,
} from "@/lib/companion";
import { PanelTitle } from "./shared";

const subscribe = () => () => {};

function finishApproval(ticket: string) {
  return redeemConnectorApproval(ticket).then(() => window.location.replace("/overview"));
}

export function LocalConnection({ showWhenConnected = true, needsConnection = false } = {}) {
  const hosted = useSyncExternalStore(subscribe, usesLocalConnector, () => false);
  const connected = useSyncExternalStore(subscribe, () => Boolean(pairingCode()), () => false);
  const [retryTicket, setRetryTicket] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!usesLocalConnector()) return;
    const approval = /^#approved=([a-f0-9]{48})$/.exec(window.location.hash);
    if (!approval) return;
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    void finishApproval(approval[1]).catch((failure: Error) => {
      setRetryTicket(approval[1]);
      setError(failure.message);
    });
  }, []);

  async function retry() {
    setBusy(true);
    setError("");
    try {
      await finishApproval(retryTicket);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not connect this computer.");
    } finally {
      setBusy(false);
    }
  }

  const paired = connected && !needsConnection;
  if (!hosted || (paired && !showWhenConnected)) return null;
  return <section className="dash-panel">
    <PanelTitle title="Connect this computer" description="Read Codex, Gemini CLI, and Antigravity data from local SQLite." />
    {paired ? <button type="button" className="dash-button" onClick={() => {
      disconnectConnector();
      window.location.reload();
    }}>Disconnect this browser</button> : <>
      <ol className="panel-copy list-decimal pl-5">
        <li>Set up the connector on this computer once. Open <strong>Install Synapse Connector.cmd</strong> on Windows or <strong>Install Synapse Connector.command</strong> on macOS. On Linux, run <code>npm run connect</code>.</li>
        <li>Click <strong>Connect this computer</strong> below, then click <strong>Approve</strong> on the local page.</li>
        <li>If Chrome asks for loopback access, click <strong>Allow</strong>.</li>
      </ol>
      <a className="dash-button primary" href={connectorApprovalUrl}>Connect this computer</a>
      {retryTicket && <button type="button" className="dash-button" disabled={busy} onClick={retry}>
        {busy ? "Connecting…" : "Retry connection"}
      </button>}
      {error && <p className="panel-copy" role="alert">{error}</p>}
    </>}
  </section>;
}
