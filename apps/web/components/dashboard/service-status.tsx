"use client";

import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { PanelTitle } from "./shared";

type Health = { api: boolean; ai: boolean };

export default function ServiceStatus() {
  const [health, setHealth] = useState<Health | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const checking = health === null && !failed;

  useEffect(() => {
    const controller = new AbortController();

    fetch("/api/health", { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error("Health request failed");
        return response.json();
      })
      .then((result: Health) => {
        if (!controller.signal.aborted) setHealth(result);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });

    return () => controller.abort();
  }, [attempt]);

  function refresh() {
    setHealth(null);
    setFailed(false);
    setAttempt((current) => current + 1);
  }

  const services = [
    { name: "Rust API", available: health?.api },
    { name: "Python AI Engine", available: health?.ai },
  ];

  return (
    <section className="dash-panel" id="service-status">
      <PanelTitle title="Local service status" description="Live checks from this Synapse instance">
        <button className="dash-button" onClick={refresh} disabled={checking}><RefreshCw size={15} aria-hidden="true" />Refresh</button>
      </PanelTitle>
      <div className="service-health" aria-live="polite">
        {services.map(({ name, available }) => (
          <div className="service-health-row" key={name}><strong>{name}</strong><span data-available={available}>
            {available === true ? "Running" : available === false ? "Unavailable" : checking ? "Checking…" : "Unknown"}
          </span></div>
        ))}
        {failed && <p>Couldn’t load service status. Try refreshing.</p>}
      </div>
    </section>
  );
}
