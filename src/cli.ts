/**
 * Terminal commands: `evalflow-mcp login | logout | status`.
 *
 * This is the primary way to authenticate — run it once and every MCP client
 * on the machine picks up the key. Output goes to stdout here because no MCP
 * transport is attached when running as a CLI.
 */
import { spawn } from "node:child_process";

import { clearCredential, credentialsPath, loadCredential, resolveToken } from "./credentials.js";
import { persistGrant, pollUntilAuthorized, requestDeviceCode } from "./device-auth.js";

function openBrowser(url: string): void {
  try {
    const [command, args] =
      process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : process.platform === "darwin"
          ? ["open", [url]]
          : ["xdg-open", [url]];

    spawn(command, args as string[], { detached: true, stdio: "ignore" }).unref();
  } catch {
    // Headless box or locked-down shell — the printed URL is the fallback.
  }
}

async function login(baseUrl: string): Promise<number> {
  const clientName = `${process.env.EVALFLOW_CLIENT_NAME || "EvalFlow MCP"} (${process.platform})`;

  let grant;
  try {
    grant = await requestDeviceCode(baseUrl, clientName);
  } catch (err) {
    console.error(`\n  Could not reach EvalFlow at ${baseUrl}`);
    console.error(`  ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }

  console.log("");
  console.log(`  Sign in to EvalFlow`);
  console.log(`  ------------------`);
  console.log(`  1. Open:  ${grant.verification_uri}`);
  console.log(`  2. Enter: ${grant.user_code}`);
  console.log("");
  console.log(`  Or go straight there: ${grant.verification_uri_complete}`);
  console.log(`  Waiting for approval (expires in ${Math.round(grant.expires_in / 60)} min)...`);

  openBrowser(grant.verification_uri_complete);

  const outcome = await pollUntilAuthorized(baseUrl, grant.device_code, {
    timeoutMs: grant.expires_in * 1000,
    intervalMs: grant.interval * 1000,
  });

  switch (outcome.status) {
    case "authorized": {
      const stored = persistGrant(baseUrl, outcome.grant);
      console.log("");
      console.log(`  Signed in${stored.email ? ` as ${stored.email}` : ""}.`);
      console.log(`  Key saved to ${credentialsPath()}`);
      console.log(`  Revoke it any time from your EvalFlow account page.`);
      console.log("");
      return 0;
    }
    case "denied":
      console.error(`\n  Request denied in the browser.\n`);
      return 1;
    case "expired":
      console.error(`\n  The code expired. Run 'evalflow-mcp login' again.\n`);
      return 1;
    case "pending":
      console.error(`\n  Timed out waiting for approval. Run 'evalflow-mcp login' again.\n`);
      return 1;
    default:
      console.error(`\n  Sign-in failed: ${outcome.message}\n`);
      return 1;
  }
}

function logout(baseUrl: string): number {
  const removed = clearCredential(baseUrl);
  console.log(
    removed
      ? `\n  Signed out of ${baseUrl}.\n  The key still exists server-side — revoke it from your account page to kill it for good.\n`
      : `\n  No stored key for ${baseUrl}.\n`
  );
  return 0;
}

async function status(baseUrl: string): Promise<number> {
  const resolved = resolveToken(baseUrl);
  console.log("");
  console.log(`  Backend: ${baseUrl}`);
  console.log(`  Store:   ${credentialsPath()}`);

  if (!resolved) {
    console.log(`  Status:  signed out — run 'evalflow-mcp login'\n`);
    return 1;
  }

  const stored = loadCredential(baseUrl);
  console.log(`  Source:  ${resolved.source}`);
  if (stored?.email) console.log(`  Account: ${stored.email}`);

  try {
    const res = await fetch(`${baseUrl}/api/auth/session`, {
      headers: { Authorization: `Bearer ${resolved.token}` },
    });
    if (res.ok) {
      const session = (await res.json()) as { email?: string; uid?: string };
      console.log(`  Status:  active (${session.email || session.uid})\n`);
      return 0;
    }
    if (res.status === 401 || res.status === 403) {
      console.log(`  Status:  rejected — the key was revoked. Run 'evalflow-mcp login'.\n`);
      return 1;
    }
    console.log(`  Status:  backend returned HTTP ${res.status}\n`);
    return 1;
  } catch (err) {
    console.log(`  Status:  could not reach backend (${err instanceof Error ? err.message : err})\n`);
    return 1;
  }
}

export async function runCli(command: string, baseUrl: string): Promise<number> {
  switch (command) {
    case "login":
      return login(baseUrl);
    case "logout":
      return logout(baseUrl);
    case "status":
      return status(baseUrl);
    default:
      console.log(`
  evalflow-mcp — MCP server for the EvalFlow API

  Usage:
    evalflow-mcp            Run the MCP server (what your client invokes)
    evalflow-mcp login      Authorize this machine in a browser
    evalflow-mcp logout     Forget the key stored on this machine
    evalflow-mcp status     Show who you're signed in as

  Environment:
    EVALFLOW_API_BASE_URL   Backend URL (default ${baseUrl})
    EVALFLOW_API_KEY        Use this ef_live_ key instead of the stored one
`);
      // An explicit help request succeeded; a typo'd command did not.
      return ["help", "--help", "-h", ""].includes(command) ? 0 : 1;
  }
}
