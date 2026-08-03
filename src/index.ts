#!/usr/bin/env node
/**
 * EvalFlow MCP server.
 *
 * Exposes the EvalFlow API (LLM prompt evaluation) as MCP tools that any
 * MCP-capable CLI or AI agent (Claude Code, Cursor, etc.) can call.
 *
 * Auth: a long-lived `ef_live_...` key obtained through the browser device
 * flow (`evalflow-mcp login`) and stored in ~/.evalflow/credentials.json.
 * Nothing expires, so there is no token to re-paste.
 *
 * Config via environment:
 *   EVALFLOW_API_BASE_URL  - base URL of the EvalFlow backend
 *   EVALFLOW_API_KEY       - use this key instead of the stored one (CI)
 *   EVALFLOW_TOKEN         - legacy raw bearer token, still honoured
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { runCli } from "./cli.js";
import { clearCredential, credentialsPath, resolveToken } from "./credentials.js";
import {
  persistGrant,
  pollUntilAuthorized,
  requestDeviceCode,
  type DeviceCodeGrant,
} from "./device-auth.js";

const BASE_URL = (
  process.env.EVALFLOW_API_BASE_URL || "https://evalflow-7vnk.onrender.com"
).replace(/\/+$/, "");

/** How long a single evalflow_login call waits before handing control back. */
const LOGIN_TOOL_WAIT_MS = 60_000;

const SIGNED_OUT_HINT =
  "Not signed in to EvalFlow. Run `evalflow-mcp login` in a terminal, " +
  "or call the evalflow_login tool and I'll walk you through the browser approval.";

/** Raised when the backend rejects our key, so tools can say something useful. */
class AuthError extends Error {}

/** Minimal typed HTTP helper against the EvalFlow API. */
async function api(
  method: string,
  path: string,
  body?: unknown,
  options: { authenticated?: boolean } = {}
): Promise<unknown> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };

  // Resolved per call, not once at startup: signing in from another terminal
  // while the server is running should just start working.
  const credential = resolveToken(BASE_URL);
  if (credential) {
    headers["Authorization"] = `Bearer ${credential.token}`;
  } else if (options.authenticated) {
    throw new AuthError(SIGNED_OUT_HINT);
  }

  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  const text = await res.text();

  if (res.status === 401 || res.status === 403) {
    // The key never expires, so a rejection means it was revoked (or the
    // legacy EVALFLOW_TOKEN finally aged out). Retrying is pointless; say so.
    throw new AuthError(
      credential?.source === "stored"
        ? "EvalFlow rejected the stored key — it was most likely revoked from the dashboard. " +
          "Run `evalflow-mcp login` to authorize again."
        : `EvalFlow rejected the key supplied via ${credential?.source ?? "the environment"}. ` +
          "If this is a legacy Firebase ID token it has expired; run `evalflow-mcp login` " +
          "to switch to a key that doesn't."
    );
  }

  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText}: ${text}`);
  }
  return text ? JSON.parse(text) : null;
}

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

const textResult = (text: string, isError = false): ToolResult => ({
  content: [{ type: "text" as const, text }],
  ...(isError ? { isError: true } : {}),
});

/** Wrap a handler so any error is returned as MCP tool-error content, not a crash. */
function tool(fn: () => Promise<unknown>): Promise<ToolResult> {
  return fn()
    .then((data) => textResult(JSON.stringify(data, null, 2)))
    .catch((err: unknown) => {
      if (err instanceof AuthError) return textResult(err.message, true);
      return textResult(`EvalFlow request failed: ${String(err)}`, true);
    });
}

/** Authenticated calls short-circuit with a sign-in hint when there's no key. */
const authedTool = (fn: () => Promise<unknown>): Promise<ToolResult> => tool(fn);

const server = new McpServer({ name: "evalflow", version: "0.2.1" });

// ---- Auth tools ----

// A login started by one tool call and finished by the next; the device code
// stays valid for its full window, so a timeout can resume rather than restart.
let pendingLogin: DeviceCodeGrant | null = null;

server.tool(
  "evalflow_login",
  "Sign in to EvalFlow. Shows a short code for the user to approve in their browser, " +
    "then stores a long-lived key. Call again if it reports it is still waiting.",
  {},
  async (): Promise<ToolResult> => {
    try {
      if (!pendingLogin) {
        pendingLogin = await requestDeviceCode(
          BASE_URL,
          `${process.env.EVALFLOW_CLIENT_NAME || "EvalFlow MCP"} (${process.platform})`
        );
      }

      const outcome = await pollUntilAuthorized(BASE_URL, pendingLogin.device_code, {
        timeoutMs: LOGIN_TOOL_WAIT_MS,
        intervalMs: pendingLogin.interval * 1000,
      });

      switch (outcome.status) {
        case "authorized": {
          const stored = persistGrant(BASE_URL, outcome.grant);
          pendingLogin = null;
          return textResult(
            `Signed in to EvalFlow${stored.email ? ` as ${stored.email}` : ""}. ` +
              `The key is saved to ${credentialsPath()} and does not expire. ` +
              `It can be revoked from the EvalFlow account page.`
          );
        }
        case "pending":
          return textResult(
            `Waiting for browser approval.\n\n` +
              `  Open:  ${pendingLogin.verification_uri}\n` +
              `  Enter: ${pendingLogin.user_code}\n\n` +
              `Direct link: ${pendingLogin.verification_uri_complete}\n\n` +
              `Tell the user to approve it, then call evalflow_login again to finish.`
          );
        case "denied":
          pendingLogin = null;
          return textResult("The sign-in request was denied in the browser.", true);
        case "expired":
          pendingLogin = null;
          return textResult("The code expired. Call evalflow_login again for a fresh one.", true);
        default:
          pendingLogin = null;
          return textResult(`Sign-in failed: ${outcome.message}`, true);
      }
    } catch (err) {
      pendingLogin = null;
      return textResult(`Could not start sign-in: ${String(err)}`, true);
    }
  }
);

server.tool(
  "evalflow_auth_status",
  "Report whether this machine is signed in to EvalFlow, and as whom.",
  {},
  async (): Promise<ToolResult> => {
    const credential = resolveToken(BASE_URL);
    if (!credential) return textResult(SIGNED_OUT_HINT);

    try {
      const session = await api("GET", "/api/auth/session", undefined, { authenticated: true });
      return textResult(
        `Signed in to ${BASE_URL} (key source: ${credential.source}).\n` +
          JSON.stringify(session, null, 2)
      );
    } catch (err) {
      if (err instanceof AuthError) return textResult(err.message, true);
      return textResult(`Could not verify the session: ${String(err)}`, true);
    }
  }
);

server.tool(
  "evalflow_logout",
  "Forget the EvalFlow key stored on this machine. Does not revoke it server-side.",
  {},
  async (): Promise<ToolResult> => {
    const removed = clearCredential(BASE_URL);
    return textResult(
      removed
        ? `Removed the stored key for ${BASE_URL}. It still exists server-side — ` +
            `revoke it from the EvalFlow account page to disable it everywhere.`
        : `There was no stored key for ${BASE_URL}.`
    );
  }
);

// ---- Public tools (no key required) ----

server.tool(
  "evalflow_health",
  "Check that the EvalFlow API is reachable and healthy.",
  {},
  () => tool(() => api("GET", "/health"))
);

server.tool(
  "evalflow_public_stats",
  "Get public platform stats: total projects, eval runs, and users.",
  {},
  () => tool(() => api("GET", "/api/public/stats"))
);

// ---- Authenticated tools ----

server.tool(
  "evalflow_whoami",
  "Return the authenticated user's session (uid, email, admin flag).",
  {},
  () => authedTool(() => api("GET", "/api/auth/session", undefined, { authenticated: true }))
);

server.tool(
  "evalflow_list_projects",
  "List all projects for the authenticated user.",
  {},
  () => authedTool(() => api("GET", "/api/projects/", undefined, { authenticated: true }))
);

server.tool(
  "evalflow_get_project",
  "Get a single project by id.",
  { project_id: z.string().describe("The project id") },
  ({ project_id }) =>
    authedTool(() => api("GET", `/api/projects/${project_id}`, undefined, { authenticated: true }))
);

server.tool(
  "evalflow_create_project",
  "Create a new project.",
  {
    name: z.string().describe("Project name"),
    description: z.string().optional().describe("Optional project description"),
  },
  ({ name, description }) =>
    authedTool(() =>
      api("POST", "/api/projects/", { name, description }, { authenticated: true })
    )
);

server.tool(
  "evalflow_list_prompt_versions",
  "List prompt versions in a project.",
  { project_id: z.string().describe("The project id to list prompt versions for") },
  ({ project_id }) =>
    authedTool(() =>
      api(
        "GET",
        `/api/prompt-versions/?project_id=${encodeURIComponent(project_id)}`,
        undefined,
        { authenticated: true }
      )
    )
);

server.tool(
  "evalflow_list_datasets",
  "List datasets in a project.",
  { project_id: z.string().describe("The project id to list datasets for") },
  ({ project_id }) =>
    authedTool(() =>
      api("GET", `/api/datasets/?project_id=${encodeURIComponent(project_id)}`, undefined, {
        authenticated: true,
      })
    )
);

server.tool(
  "evalflow_list_eval_runs",
  "List evaluation runs in a project.",
  { project_id: z.string().describe("The project id to list eval runs for") },
  ({ project_id }) =>
    authedTool(() =>
      api("GET", `/api/eval-runs/?project_id=${encodeURIComponent(project_id)}`, undefined, {
        authenticated: true,
      })
    )
);

server.tool(
  "evalflow_create_eval_run",
  "Dispatch a new evaluation run for a prompt version against a dataset.",
  {
    project_id: z.string().describe("The project id"),
    prompt_version_id: z.string().describe("The prompt version to evaluate"),
    dataset_id: z.string().describe("The dataset to evaluate against"),
    config_json: z
      .record(z.any())
      .describe("Run configuration as a JSON object (e.g. judge settings)"),
  },
  ({ project_id, prompt_version_id, dataset_id, config_json }) =>
    authedTool(() =>
      api(
        "POST",
        "/api/eval-runs/",
        { project_id, prompt_version_id, dataset_id, config_json },
        { authenticated: true }
      )
    )
);

server.tool(
  "evalflow_get_eval_run_results",
  "Get the per-row results (scores, pass/fail, latency) for an eval run.",
  { eval_run_id: z.string().describe("The eval run id") },
  ({ eval_run_id }) =>
    authedTool(() =>
      api("GET", `/api/eval-runs/${eval_run_id}/results`, undefined, { authenticated: true })
    )
);

/**
 * Set the exit code and let the event loop drain, rather than calling
 * process.exit(). Forcing an exit right after a fetch aborts libuv on Windows
 * ("Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)") because undici's
 * pooled sockets are still closing, which replaces our status code with 127.
 */
function finish(code: number): void {
  process.exitCode = code;
}

async function main() {
  const command = process.argv[2];
  if (command && !command.startsWith("-")) {
    return finish(await runCli(command, BASE_URL));
  }
  if (command === "--help" || command === "-h") {
    return finish(await runCli("help", BASE_URL));
  }

  const transport = new StdioServerTransport();
  await server.connect(transport);

  // stderr is safe for logs; stdout is reserved for the MCP protocol.
  const credential = resolveToken(BASE_URL);
  console.error(
    `evalflow-mcp running against ${BASE_URL} ` +
      (credential ? `(authenticated via ${credential.source})` : "(signed out)")
  );
}

main().catch((err) => {
  console.error("Fatal:", err);
  finish(1);
});
