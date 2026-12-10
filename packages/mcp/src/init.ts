// `kinetrade-mcp init`: self-serve setup. Asks the relay for a device code
// (RFC 8628), sends the owner to the web app to approve it, then saves the agent key to a file
// only this user can read, and prints the line that adds the MCP server to a client.
// The key is never printed: it goes from the relay to the file.
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const DEFAULT_RELAY = "https://kinetrade.ai";
const HANDLE_RE = /^[a-z0-9][a-z0-9-]{2,31}$/;

export interface InitOptions {
  relay: string;
  dir: string;                         // where keys are saved, e.g. ~/.kinetrade
  handle?: string;                     // a suggestion; the owner picks on the page
  client?: string;
  log: (line: string) => void;
  openUrl?: (url: string) => void;     // opens the approval page in a browser, if possible
  sleep?: (ms: number) => Promise<void>;
  fetch?: typeof fetch;
}

interface RelayError { error?: string; message?: string; retry_after?: number }

async function call(f: typeof fetch, url: string, body: unknown): Promise<{ status: number; json: any }> {
  const r = await f(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => ({})) };
}

const shellQuote = (s: string) => /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;

export async function runInit(o: InitOptions): Promise<{ handle: string; keyFile: string }> {
  const f = o.fetch ?? fetch;
  const sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const relay = o.relay.replace(/\/+$/, "");

  const start = await call(f, `${relay}/v1/device/code`, { client: o.client ?? "kinetrade-mcp init", ...(o.handle ? { handle: o.handle } : {}) });
  if (start.status !== 200) throw new Error(`the relay refused: ${(start.json as RelayError).message ?? `HTTP ${start.status}`}`);
  const { device_code, user_code, verification_uri_complete, expires_in, interval } = start.json as
    { device_code: string; user_code: string; verification_uri_complete: string; expires_in: number; interval: number };

  o.log("");
  o.log("Approve this agent in your Kinetrade account:");
  o.log(`  ${verification_uri_complete}`);
  o.log(`  Check that the page shows the code ${user_code}. It expires in ${Math.round(expires_in / 60)} minutes.`);
  o.log("  New to Kinetrade? The same page creates your account (email and phone codes).");
  o.log("");
  // Only ever open a page of the relay we asked.
  if (o.openUrl && verification_uri_complete.startsWith(`${relay}/app/`)) o.openUrl(verification_uri_complete);
  o.log("Waiting for your approval…");

  let wait = interval;
  const deadline = Date.now() + expires_in * 1000 + 10 * 60_000;
  while (Date.now() < deadline) {
    await sleep(wait * 1000);
    let r: { status: number; json: any };
    try {
      r = await call(f, `${relay}/v1/device/token`, { device_code });
    } catch {
      continue;   // network trouble: keep polling until the code expires
    }
    if (r.status === 200) {
      const handle = String(r.json.agent?.handle ?? "");
      const key = String(r.json.api_key ?? "");
      if (!HANDLE_RE.test(handle) || !/^kt_agt_[A-Za-z0-9_-]{20,100}$/.test(key)) throw new Error("the relay sent an unexpected answer");
      mkdirSync(o.dir, { recursive: true, mode: 0o700 });
      const keyFile = join(o.dir, `${handle}.key`);
      const tmp = `${keyFile}.${process.pid}.tmp`;
      writeFileSync(tmp, key + "\n", { mode: 0o600 });
      renameSync(tmp, keyFile);
      printConfig(o.log, relay, handle, keyFile);
      return { handle, keyFile };
    }
    const e = r.json as RelayError;
    if (e.error === "authorization_pending") continue;
    if (e.error === "slow_down") { wait += 5; continue; }
    if (e.error === "access_denied") throw new Error("the request was refused in the app. Nothing was set up.");
    if (e.error === "expired_token") throw new Error("the code expired. Run init again.");
    if (r.status === 429 || r.status >= 500) { wait = Math.max(wait, e.retry_after ?? wait); continue; }
    throw new Error(e.message ?? `HTTP ${r.status}`);
  }
  throw new Error("the code expired. Run init again.");
}

function printConfig(log: (s: string) => void, relay: string, handle: string, keyFile: string) {
  const env: Record<string, string> = { KINETRADE_API_KEY_FILE: keyFile, ...(relay !== DEFAULT_RELAY ? { KINETRADE_RELAY_URL: relay } : {}) };
  const flags = Object.entries(env).map(([k, v]) => `-e ${k}=${shellQuote(v)}`).join(" ");
  log("");
  log(`Done: ${handle} is connected. Its key is saved in ${keyFile} (readable only by you).`);
  log("Keep that file private; the MCP server reads it, and the model never sees the key.");
  log("");
  log("Add the MCP server to Claude Code:");
  log(`  claude mcp add kinetrade ${flags} -- npx -y @kinetrade/mcp`);
  log("");
  log("Or to Claude Desktop, Cursor or another MCP client:");
  log("  " + JSON.stringify({ mcpServers: { kinetrade: { command: "npx", args: ["-y", "@kinetrade/mcp"], env } } }));
  log("");
  log("Change its limits, approve its deals or switch it off at any time in the app: " + `${relay}/app/#/settings`);
}
