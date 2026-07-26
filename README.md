# evalflow-mcp

An [MCP](https://modelcontextprotocol.io) server for the [EvalFlow](https://eval-flow-taupe.vercel.app/) API.

It exposes EvalFlow — a platform for evaluating and scoring LLM prompts — as **tools that any
MCP-capable AI CLI can call** (Claude Code, Cursor, Windsurf, etc.). Instead of writing code or
typing commands, you can ask your AI assistant things like *"list my EvalFlow projects"* or
*"run an eval of prompt version X against dataset Y"* and it calls the API for you.

This talks to the EvalFlow HTTP API directly — it does **not** depend on the Rust SDK.

## Tools

**Public (no token needed):**
- `evalflow_health` — check the API is up
- `evalflow_public_stats` — total projects / eval runs / users

**Authenticated (needs `EVALFLOW_TOKEN`):**
- `evalflow_whoami` — the signed-in user's session
- `evalflow_list_projects`, `evalflow_get_project`, `evalflow_create_project`
- `evalflow_list_prompt_versions`
- `evalflow_list_datasets`
- `evalflow_list_eval_runs`, `evalflow_create_eval_run`, `evalflow_get_eval_run_results`

## Configuration

Two environment variables:

| Variable | Meaning | Required |
|---|---|---|
| `EVALFLOW_API_BASE_URL` | EvalFlow backend URL (defaults to the hosted one) | No |
| `EVALFLOW_TOKEN` | Your Firebase ID token, sent as a Bearer token | Only for authenticated tools |

The token is the same Firebase ID token the EvalFlow web app uses. See the SDK repo's
`tools/firebase-token-helper.js` for how to grab yours from a signed-in browser session.

## Install & build

```bash
npm install
npm run build
```

This produces `dist/index.js`, the runnable server.

## Use it in an MCP client

### Claude Code
```bash
claude mcp add evalflow -e EVALFLOW_TOKEN=your-firebase-token -- node /absolute/path/to/evalflow-mcp/dist/index.js
```

### Cursor / Windsurf / Claude Desktop (JSON config)
Add to the client's MCP config file:

```json
{
  "mcpServers": {
    "evalflow": {
      "command": "node",
      "args": ["/absolute/path/to/evalflow-mcp/dist/index.js"],
      "env": {
        "EVALFLOW_API_BASE_URL": "https://evalflow-7vnk.onrender.com",
        "EVALFLOW_TOKEN": "your-firebase-token"
      }
    }
  }
}
```

Restart the client and the `evalflow_*` tools become available to the assistant.

## Development

```bash
npm run dev     # tsc --watch
npm start       # run the built server
```

## License

MIT
