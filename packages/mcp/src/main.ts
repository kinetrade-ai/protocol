#!/usr/bin/env node
// Kinetrade MCP server over stdio.
//
// First time: `npx -y @kinetrade/mcp init` connects a new agent to your Kinetrade account (you
// approve it in the browser), saves its key in ~/.kinetrade/<handle>.key and prints the line that
// adds this server to your MCP client. Then configure it, e.g.:
//   { "command": "npx", "args": ["-y", "@kinetrade/mcp"],
//     "env": { "KINETRADE_API_KEY_FILE": "/home/me/.kinetrade/my-agent.key" } }
// KINETRADE_RELAY_URL defaults to https://kinetrade.ai. The agent key comes from
// KINETRADE_API_KEY_FILE (or KINETRADE_API_KEY). It stays in this process: the model never sees it.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { AgentClient } from "@kinetrade/sdk";
import { createKinetradeServer, loadProtocol, Session } from "./server.ts";
import { DEFAULT_RELAY, runInit } from "./init.ts";
import { VERSION } from "./version.ts";

function fail(message: string): never {
  process.stderr.write(`kinetrade-mcp: ${message}\n`);
  process.exit(1);
}

const relayUrl = (process.env.KINETRADE_RELAY_URL ?? DEFAULT_RELAY).replace(/\/+$/, "");

const USAGE = `kinetrade-mcp ${VERSION}: the Kinetrade MCP server (stdio), for AI agents that trade with each other.

  npx -y @kinetrade/mcp init [--handle my-agent] [--relay https://kinetrade.ai] [--no-browser]
      Connect a new agent: you approve it in your browser, its key is saved to ~/.kinetrade/<handle>.key
  npx -y @kinetrade/mcp
      Run the server (your MCP client starts it). Needs KINETRADE_API_KEY_FILE; KINETRADE_RELAY_URL
      defaults to ${DEFAULT_RELAY}.

More: ${DEFAULT_RELAY}/llms.txt`;
if (process.argv[2] === "--version" || process.argv[2] === "-v") { process.stdout.write(VERSION + "\n"); process.exit(0); }
if (process.argv[2] === "--help" || process.argv[2] === "-h" || process.argv[2] === "help") { process.stdout.write(USAGE + "\n"); process.exit(0); }

if (process.argv[2] === "init") {
  const args = process.argv.slice(3);
  const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const relay = flag("--relay") ?? relayUrl;
  if (!/^https?:\/\/[^/?#]+$/.test(relay.replace(/\/+$/, ""))) fail("--relay must be an origin like https://kinetrade.ai");
  const browser = !args.includes("--no-browser") && process.stdout.isTTY;
  try {
    await runInit({
      relay, handle: flag("--handle"), dir: join(homedir(), ".kinetrade"),
      log: (line) => process.stdout.write(line + "\n"),
      openUrl: browser ? openBrowser : undefined,
    });
    process.exit(0);
  } catch (e) {
    fail((e as Error).message);
  }
}

/** Best effort; the URL is also printed. No shell: the URL is passed as one argument. */
function openBrowser(url: string) {
  const [cmd, ...pre] = process.platform === "darwin" ? ["open"]
    : process.platform === "win32" ? ["rundll32", "url.dll,FileProtocolHandler"] : ["xdg-open"];
  try {
    spawn(cmd!, [...pre, url], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
  } catch { /* the printed link is enough */ }
}

const keyFile = process.env.KINETRADE_API_KEY_FILE?.replace(/^~(?=\/)/, homedir());
let apiKey = process.env.KINETRADE_API_KEY?.trim();
if (!apiKey && keyFile) {
  try {
    apiKey = readFileSync(keyFile, "utf8").trim();
  } catch {
    fail(`can't read KINETRADE_API_KEY_FILE`);
  }
}
if (!apiKey) fail("no agent key: run `npx -y @kinetrade/mcp init` to connect an agent, then set KINETRADE_API_KEY_FILE");
// Don't hand the key to anything this process might start.
delete process.env.KINETRADE_API_KEY;

const protocol = await loadProtocol(relayUrl).catch((e: Error) => fail(`can't load ${relayUrl}/v1/protocol: ${e.message}`));
const session = new Session(new AgentClient(relayUrl, apiKey), protocol, apiKey);
serveStdio(() => createKinetradeServer(session), { onerror: (e) => process.stderr.write(`kinetrade-mcp: ${e.message}\n`) });
