#!/usr/bin/env node
/**
 * EvalFlow MCP server.
 *
 * Exposes the EvalFlow API (LLM prompt evaluation) as MCP tools that any
 * MCP-capable CLI or AI agent (Claude Code, Cursor, etc.) can call.
 *
 * Config via environment:
 *   EVALFLOW_API_BASE_URL  - base URL of the EvalFlow backend
 *   EVALFLOW_TOKEN         - the user's Firebase ID token (Bearer), optional
 *                            (public tools work without it)
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const BASE_URL = (
  process.env.EVALFLOW_API_BASE_URL || "https://evalflow-7vnk.onrender.com"
).replace(/\/+$/, "");
const TOKEN = process.env.EVALFLOW_TOKEN || "";

/** Minimal typed HTTP helper against the EvalFlow API. */
async function api(
  method: string,
  path: string,
  body?: unknown
): Promise<unknown> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (TOKEN) headers["Authorization"] = `Bearer ${TOKEN}`;

  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText}: ${text}`);
  }
  return text ? JSON.parse(text) : null;
}

/** Wrap a handler so any error is returned as MCP tool-error content, not a crash. */
function tool(
  fn: () => Promise<unknown>
): Promise<{ content: { type: "text"; text: string }[]; isError?: boolean }> {
  return fn()
    .then((data) => ({
      content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
    }))
    .catch((err: unknown) => ({
      content: [
        { type: "text" as const, text: `EvalFlow request failed: ${String(err)}` },
      ],
      isError: true,
    }));
}

const server = new McpServer({ name: "evalflow", version: "0.1.0" });

// ---- Public tools (no token required) ----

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

// ---- Authenticated tools (require EVALFLOW_TOKEN) ----

server.tool(
  "evalflow_whoami",
  "Return the authenticated user's session (uid, email, admin flag).",
  {},
  () => tool(() => api("GET", "/api/auth/session"))
);

server.tool(
  "evalflow_list_projects",
  "List all projects for the authenticated user.",
  {},
  () => tool(() => api("GET", "/api/projects/"))
);

server.tool(
  "evalflow_get_project",
  "Get a single project by id.",
  { project_id: z.string().describe("The project id") },
  ({ project_id }) => tool(() => api("GET", `/api/projects/${project_id}`))
);

server.tool(
  "evalflow_create_project",
  "Create a new project.",
  {
    name: z.string().describe("Project name"),
    description: z.string().optional().describe("Optional project description"),
  },
  ({ name, description }) =>
    tool(() => api("POST", "/api/projects/", { name, description }))
);

server.tool(
  "evalflow_list_prompt_versions",
  "List prompt versions in a project.",
  { project_id: z.string().describe("The project id to list prompt versions for") },
  ({ project_id }) =>
    tool(() =>
      api("GET", `/api/prompt-versions/?project_id=${encodeURIComponent(project_id)}`)
    )
);

server.tool(
  "evalflow_list_datasets",
  "List datasets in a project.",
  { project_id: z.string().describe("The project id to list datasets for") },
  ({ project_id }) =>
    tool(() =>
      api("GET", `/api/datasets/?project_id=${encodeURIComponent(project_id)}`)
    )
);

server.tool(
  "evalflow_list_eval_runs",
  "List evaluation runs in a project.",
  { project_id: z.string().describe("The project id to list eval runs for") },
  ({ project_id }) =>
    tool(() =>
      api("GET", `/api/eval-runs/?project_id=${encodeURIComponent(project_id)}`)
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
    tool(() =>
      api("POST", "/api/eval-runs/", {
        project_id,
        prompt_version_id,
        dataset_id,
        config_json,
      })
    )
);

server.tool(
  "evalflow_get_eval_run_results",
  "Get the per-row results (scores, pass/fail, latency) for an eval run.",
  { eval_run_id: z.string().describe("The eval run id") },
  ({ eval_run_id }) =>
    tool(() => api("GET", `/api/eval-runs/${eval_run_id}/results`))
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // stderr is safe for logs; stdout is reserved for the MCP protocol.
  console.error(`evalflow-mcp running against ${BASE_URL}`);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
