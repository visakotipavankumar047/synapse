import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, request } from "node:http";

const host = "127.0.0.1";
const port = 8765;
const loopback = `http://${host}:${port}`;
const site = "https://synapse-alpha-seven.vercel.app";
const readable = /^(?:\/health|\/sync|\/analytics|\/usage|\/projects|\/decisions|\/sessions(?:\/[0-9a-f-]{36})?)$/i;

const approvalPage = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect this computer · Synapse</title>
<style>
  body {font: 1rem system-ui, sans-serif; color-scheme: light dark; margin: 3rem auto; padding: 0 1.2rem; max-width: 32rem}
  h1 {font-size: 1.5rem} button, a {font: inherit; margin-right: 0.8rem} button {padding: 0.4rem 0.8rem}
</style>
<main><h1>Allow Synapse to read this computer’s data?</h1>
<p>Approval lets <strong>synapse-alpha-seven.vercel.app</strong> display your local Codex, Gemini CLI, and Antigravity data in this browser. Your SQLite database stays on this computer.</p>
<form method="post" action="/approve"><button type="submit">Approve</button><a href="${site}/integrations">Cancel</a></form></main></html>`;

export async function startCompanion(apiUrl, pairingFile) {
  const code = pairingFile
    ? (await readFile(pairingFile, "utf8")).trim()
    : randomBytes(24).toString("hex");
  if (!/^[a-f0-9]{48}$/.test(code)) throw new Error("The connector pairing file is invalid. Reinstall the connector.");
  const expected = Buffer.from(`Bearer ${code}`);
  const approvals = new Map();
  const server = createServer(async (incoming, response) => {
    function reply(status, data) {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(data));
    }

    const target = incoming.url ?? "";
    if (incoming.headers.host !== `${host}:${port}`) {
      reply(403, { message: "Use the Synapse loopback address." });
      return;
    }
    if (!target.startsWith("/") || target.startsWith("//") || target.includes("\\")) {
      reply(400, { message: "Invalid request path." });
      return;
    }
    const url = new URL(target, loopback);
    if (url.pathname === "/approve") {
      response.setHeader("Cache-Control", "no-store");
      // Preserve the local form's Origin while omitting the referrer on the return to Vercel.
      response.setHeader("Referrer-Policy", "same-origin");
      response.setHeader("X-Frame-Options", "DENY");
      response.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://synapse-alpha-seven.vercel.app");
      if (incoming.method === "GET") {
        response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        response.end(approvalPage);
      } else if (incoming.method === "POST" && incoming.headers.origin === loopback) {
        incoming.resume();
        const now = Date.now();
        for (const [ticket, expires] of approvals) {
          if (expires <= now) approvals.delete(ticket);
        }
        if (approvals.size >= 32) approvals.delete(approvals.keys().next().value);
        const ticket = randomBytes(24).toString("hex");
        approvals.set(ticket, now + 120000);
        response.writeHead(303, { Location: `${site}/integrations#approved=${ticket}` }).end();
      } else {
        reply(403, { message: "Approve the connection from the local Synapse page." });
      }
      return;
    }

    if (incoming.headers.origin !== site) {
      reply(403, { message: "This origin cannot access the Synapse connector." });
      return;
    }

    response.setHeader("Access-Control-Allow-Origin", site);
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Vary", "Origin");
    if (incoming.method === "OPTIONS") {
      response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      response.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
      if (incoming.headers["access-control-request-private-network"] === "true") {
        response.setHeader("Access-Control-Allow-Private-Network", "true");
      }
      response.writeHead(204).end();
      return;
    }

    if (url.pathname === "/pair" && incoming.method === "POST") {
      const ticket = /^Bearer ([a-f0-9]{48})$/.exec(incoming.headers.authorization ?? "")?.[1];
      const expires = ticket && approvals.get(ticket);
      if (ticket) approvals.delete(ticket);
      if (!expires || expires <= Date.now()) {
        reply(401, { message: "Approval expired. Connect this computer again." });
        return;
      }
      reply(200, { token: code });
      return;
    }

    const token = Buffer.from(incoming.headers.authorization ?? "");
    if (token.length !== expected.length || !timingSafeEqual(token, expected)) {
      reply(401, { message: "Reconnect this computer from Integrations." });
      return;
    }

    const read = incoming.method === "GET" && readable.test(url.pathname);
    const sync = incoming.method === "POST" && url.pathname === "/sync";
    const importing = incoming.method === "POST" && url.pathname === "/sessions";
    if (!read && !sync && !importing) {
      reply(403, { message: "This action is available in the local Synapse dashboard." });
      return;
    }

    if (url.pathname === "/health") {
      const check = async (path, service) => {
        try {
          const result = await fetch(apiUrl + path, { signal: AbortSignal.timeout(4000), redirect: "error" });
          const payload = result.ok ? await result.json() : null;
          return payload?.service === service && payload?.status === "running";
        } catch {
          return false;
        }
      };
      const [api, ai] = await Promise.all([
        check("/health", "synapse-api"),
        check("/ai/health", "synapse-ai-engine"),
      ]);
      reply(200, { api, ai });
      return;
    }

    let body;
    if (importing) {
      const chunks = [];
      let length = 0;
      try {
        for await (const chunk of incoming) {
          length += chunk.length;
          if (length > 256 * 1024) {
            reply(413, { message: "Session payload is too large." });
            return;
          }
          chunks.push(chunk);
        }
      } catch {
        if (!response.destroyed) reply(400, { message: "Could not read the session payload." });
        return;
      }
      body = Buffer.concat(chunks);
    }

    const upstream = request(apiUrl + url.pathname + url.search, {
      method: incoming.method,
      headers: body ? { "Content-Type": "application/json", "Content-Length": body.length } : {},
      signal: AbortSignal.timeout(12000),
    }, (result) => {
      if (!result.headers["content-type"]?.startsWith("application/json")) {
        result.resume();
        reply(502, { message: "Local Synapse returned an unexpected response." });
        return;
      }
      response.setHeader("Content-Type", "application/json");
      response.writeHead(result.statusCode);
      result.on("error", () => response.destroy());
      result.pipe(response);
    });
    upstream.on("error", () => {
      if (!response.headersSent && !response.destroyed) reply(502, { message: "The local Rust API is unavailable." });
      else response.destroy();
    });
    response.on("close", () => upstream.destroy());
    upstream.end(body);
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  if (pairingFile) {
    console.log(`[synapse] Installed connector ready on ${host}:${port}`);
  } else {
    console.log(`[synapse] Open ${site}/integrations and select Connect this computer.`);
  }
  return server;
}
