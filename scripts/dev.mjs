import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { access, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { startCompanion } from "./companion.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const web = join(root, "apps", "web");
const ai = join(root, "services", "ai-engine");
const host = "127.0.0.1";
const windows = process.platform === "win32";
const children = new Set();
const shutdown = new AbortController();
let forceStop;
let companion;
const companionMode = process.argv[2] === "--companion";
const pairingFile = companionMode ? process.argv[3] : undefined;

function signalChildren(signal) {
  for (const child of children) {
    if (!child.pid) continue;
    if (windows) {
      if (child.exitCode === null && child.signalCode === null) {
        spawnSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      }
      continue;
    }
    try {
      // Next.js, Uvicorn reload, and package installers can launch children of their own.
      process.kill(-child.pid, signal);
    } catch (error) {
      if (error.code !== "ESRCH") console.error(`[synapse] Could not stop process group: ${error.message}`);
    }
  }
}

function stop(exitCode) {
  if (shutdown.signal.aborted) return;
  process.exitCode = exitCode;
  shutdown.abort();
  companion?.close();
  signalChildren("SIGTERM");
  forceStop = setTimeout(() => signalChildren("SIGKILL"), 6000);
  forceStop.unref();
}

process.on("SIGINT", () => stop(130));
process.on("SIGTERM", () => stop(143));

function launch(command, args, cwd, env = {}) {
  shutdown.signal.throwIfAborted();
  const child = spawn(command, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: "inherit",
    detached: !windows,
    windowsHide: true,
  });
  children.add(child);
  const finished = new Promise((resolve) => {
    child.once("error", (error) => resolve({ error }));
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  return { child, finished };
}

function exitReason({ error, code, signal }) {
  return error?.message ?? (signal ? `signal ${signal}` : `exit code ${code}`);
}

async function setup(name, command, args, cwd) {
  const task = launch(command, args, cwd);
  const result = await task.finished;
  shutdown.signal.throwIfAborted();
  if (result.code !== 0) throw new Error(`${name} failed: ${exitReason(result)}`);
  children.delete(task.child);
}

function start(name, command, args, cwd, env) {
  const task = launch(command, args, cwd, env);
  void task.finished.then((result) => {
    if (shutdown.signal.aborted) return;
    console.error(`[synapse] ${name} stopped: ${exitReason(result)}`);
    stop(1);
  });
}

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

async function prepareDependencies() {
  const next = join(web, "node_modules", "next", "dist", "bin", "next");
  if (!companionMode && !(await exists(next))) {
    console.log("[synapse] Installing frontend dependencies");
    if (windows) {
      await setup("npm ci", process.env.ComSpec || "cmd.exe", ["/d", "/c", "npm ci"], web);
    } else {
      await setup("npm ci", "npm", ["ci"], web);
    }
  }

  const python = join(ai, ".venv", windows ? "Scripts" : "bin", windows ? "python.exe" : "python");
  const stamp = join(ai, ".venv", ".synapse-requirements");
  const createdVenv = !(await exists(python));
  if (createdVenv) {
    console.log("[synapse] Creating the Python virtual environment");
    const interpreter = process.env.SYNAPSE_PYTHON || (windows ? "python" : "python3");
    await setup("Create Python virtual environment", interpreter, ["-m", "venv", ".venv"], ai);
  }
  const requirements = await readFile(join(ai, "requirements.txt"), "utf8");
  const installed = !createdVenv && (await exists(stamp)) ? await readFile(stamp, "utf8") : null;
  if (installed !== requirements) {
    console.log("[synapse] Installing AI engine dependencies");
    await setup("pip install", python, ["-m", "pip", "install", "-r", "requirements.txt"], ai);
    await writeFile(stamp, requirements);
  }
  return { next, python };
}

async function availablePort(preferred) {
  const server = createServer();
  try {
    server.listen({ host, port: preferred });
    await once(server, "listening");
  } catch (error) {
    if (error.code === "EADDRINUSE" && preferred !== 0) return availablePort(0);
    throw error;
  }
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitForHealth(url, service, path = "/health") {
  const deadline = Date.now() + 300_000;
  while (Date.now() < deadline) {
    shutdown.signal.throwIfAborted();
    try {
      const response = await fetch(url + path, {
        signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(1000)]),
      });
      if (response.ok) {
        const health = await response.json();
        if (health.service === service && health.status === "running") return;
      }
    } catch {
      shutdown.signal.throwIfAborted();
    }
    await delay(250, undefined, { signal: shutdown.signal });
  }
  throw new Error(`${service} did not become healthy at ${url}`);
}

try {
  const { next, python } = await prepareDependencies();
  const aiPort = await availablePort(8000);
  let apiPort = await availablePort(8080);
  while (apiPort === aiPort) apiPort = await availablePort(0);
  const aiUrl = `http://${host}:${aiPort}`;
  const apiUrl = `http://${host}:${apiPort}`;
  const databasePath = process.env.DATABASE_PATH || join(root, "data", "synapse.db");
  console.log(`[synapse] AI engine: ${aiUrl}`);
  console.log(`[synapse] Rust API:  ${apiUrl}`);
  console.log(`[synapse] SQLite:    ${databasePath}`);

  start("AI engine", python, [
    "-m", "uvicorn", "main:app", "--host", host, "--port", String(aiPort),
    ...(pairingFile || windows ? [] : ["--reload"]),
    "--timeout-graceful-shutdown", "4",
  ], ai, { PYTHONDONTWRITEBYTECODE: "1", SYNAPSE_API_URL: apiUrl });
  start("Rust API", "cargo", ["run", "--locked", "-p", "synapse-api"], root, {
    DATABASE_PATH: databasePath,
    SYNAPSE_API_BIND: `${host}:${apiPort}`,
    SYNAPSE_AI_URL: aiUrl,
  });

  await Promise.all([
    waitForHealth(aiUrl, "synapse-ai-engine"),
    waitForHealth(apiUrl, "synapse-api"),
  ]);
  await waitForHealth(apiUrl, "synapse-ai-engine", "/ai/health");

  if (companionMode) {
    companion = await startCompanion(apiUrl, pairingFile);
    if (shutdown.signal.aborted) companion.close();
  } else {
    const nextArgs = process.argv.slice(2);
    const hostname = nextArgs.some((arg) => arg === "-H" || arg === "--hostname" || arg.startsWith("--hostname="));
    console.log("[synapse] Both backends are ready. Starting Next.js");
    start("Next.js", process.execPath, [next, "dev", ...(hostname ? [] : ["--hostname", host]), ...nextArgs], web, {
      SYNAPSE_API_URL: apiUrl,
    });
  }
  if (!shutdown.signal.aborted) await once(shutdown.signal, "abort");
} catch (error) {
  if (!shutdown.signal.aborted) {
    console.error(`[synapse] ${error.message}`);
    stop(1);
  }
} finally {
  stop(0);
  const cleanupDeadline = Date.now() + 6500;
  while (Date.now() < cleanupDeadline) {
    const running = [...children].some((child) => {
      if (!child.pid) return false;
      if (windows) return child.exitCode === null && child.signalCode === null;
      try {
        process.kill(-child.pid, 0);
        return true;
      } catch (error) {
        return error.code === "EPERM";
      }
    });
    if (!running) break;
    await delay(100);
  }
  clearTimeout(forceStop);
}
