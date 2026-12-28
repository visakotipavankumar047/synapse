import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, request } from "node:http";

const host = "127.0.0.1";
const port = 8765;
const site = "https://synapse-alpha-seven.vercel.app";
const readable = /^(?:\/health|\/sync|\/analytics|\/usage|\/projects|\/decisions|\/sessions(?:\/[0-9a-f-]{36})?)$/i;

export async function startCompanion(apiUrl, pairingFile) {
  const code = pairingFile
    ? (await readFile(pairingFile, "utf8")).trim()
    : randomBytes(24).toString("hex");
  if (!/^[a-f0-9]{48}$/.test(code)) throw new Error("The connector pairing file is invalid. Reinstall the connector.");
  const expected = Buffer.from(`Bearer ${code}`);
  const server = createServer(async (incoming, response) => {
    function reply(status, data) {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(data));
    }

    if (incoming.headers.host !== `${host}:${port}` || incoming.headers.origin !== site) {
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

    const token = Buffer.from(incoming.headers.authorization ?? "");
    if (token.length !== expected.length || !timingSafeEqual(token, expected)) {
      reply(401, { message: "Pair again using the code in your Synapse terminal." });
      return;
    }

    const target = incoming.url ?? "";
    if (!target.startsWith("/") || target.startsWith("//") || target.includes("\\")) {
      reply(400, { message: "Invalid request path." });
      return;
    }

    const url = new URL(target, `http://${host}:${port}`);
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
    console.log(`[synapse] Open ${site}/integrations and enter this pairing code:`);
    console.log(`[synapse] ${code}`);
  }
  return server;
}
