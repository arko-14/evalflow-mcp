# evalflow-mcp

An [MCP](https://modelcontextprotocol.io) server for the [EvalFlow](https://eval-flow-taupe.vercel.app/) API.

It exposes EvalFlow — a platform for evaluating and scoring LLM prompts — as **tools that any
MCP-capable AI CLI can call** (Claude Code, Cursor, Windsurf, etc.). Instead of writing code or
typing commands, you can ask your AI assistant things like *"list my EvalFlow projects"* or
*"run an eval of prompt version X against dataset Y"* and it calls the API for you.

This talks to the EvalFlow HTTP API directly — it does **not** depend on the Rust SDK.

## Sign in once

```bash
npx evalflow-mcp@latest login
```

That's the whole setup — `npx` fetches the package, so there is nothing to install first.
(`@latest` matters only if you have run an older version before; npx caches aggressively.)

It prints a short code and opens your browser:

```
  Sign in to EvalFlow
  ------------------
  1. Open:  https://eval-flow-taupe.vercel.app/device
  2. Enter: ZR5F-9NKL

  Waiting for approval (expires in 15 min)...
```

Approve it in the browser and the server receives a long-lived `ef_live_…` key, saved to
`~/.evalflow/credentials.json`. **It does not expire.** Every MCP client on the machine picks it
up — no token to copy, paste, or refresh.

**Don't have an EvalFlow account?** The approval page will offer to create one, then return you to
the code you started with. Your code is held for 15 minutes while you sign up.

To check or undo:

```bash
npx evalflow-mcp status   # who am I signed in as?
npx evalflow-mcp logout   # forget the key on this machine
```

Revoke a key for good from **Account → API keys** in the EvalFlow dashboard. That kills it
everywhere immediately.

You can also sign in from inside your assistant — ask it to call `evalflow_login` and it will
show you the code and wait.

## Tools

**Auth:**
- `evalflow_login` — start the browser approval flow
- `evalflow_auth_status` — check who you're signed in as
- `evalflow_logout` — forget the local key

**Public (no sign-in needed):**
- `evalflow_health` — check the API is up
- `evalflow_public_stats` — total projects / eval runs / users

**Authenticated:**
- `evalflow_whoami` — the signed-in user's session
- `evalflow_list_projects`, `evalflow_get_project`, `evalflow_create_project`
- `evalflow_list_prompt_versions`
- `evalflow_list_datasets`
- `evalflow_list_eval_runs`, `evalflow_create_eval_run`, `evalflow_get_eval_run_results`

## Configuration

| Variable | Meaning | Required |
|---|---|---|
| `EVALFLOW_API_BASE_URL` | EvalFlow backend URL (defaults to the hosted one) | No |
| `EVALFLOW_API_KEY` | An `ef_live_…` key to use instead of the stored one | Only for CI |
| `EVALFLOW_CLIENT_NAME` | Label shown for this client on your account page | No |
| `EVALFLOW_CREDENTIALS_PATH` | Override where the key is stored | No |
| `EVALFLOW_TOKEN` | **Deprecated.** Raw Firebase ID token; expires hourly | No |

### CI and containers

There's no browser in CI, so run `evalflow-mcp login` on a normal machine, copy the
`access_token` out of `~/.evalflow/credentials.json`, and set it as `EVALFLOW_API_KEY`. Give CI
its own key so you can revoke it without touching your laptop.

## Install & build

```bash
npm install
npm run build
```

This produces `dist/index.js`, the runnable server.

## Use it in an MCP client

### Claude Code
```bash
claude mcp add evalflow -- npx -y evalflow-mcp
```

Run `npx evalflow-mcp@latest login` once, either before or after. No token goes in the client
config, so it is safe to commit and share.

### Cursor / Windsurf / Claude Desktop (JSON config)
```json
{
  "mcpServers": {
    "evalflow": {
      "command": "npx",
      "args": ["-y", "evalflow-mcp"]
    }
  }
}
```

Restart the client and the `evalflow_*` tools become available to the assistant.

## How the sign-in works

A standard [RFC 8628](https://datatracker.ietf.org/doc/html/rfc8628) device authorization flow.
MCP's own OAuth support only covers HTTP-transport servers — this one runs over stdio, so the
server acts as the OAuth client against EvalFlow directly:

1. The server asks the backend for a device code and a short user code.
2. You approve the user code in a signed-in browser tab.
3. The backend mints an `ef_live_…` key bound to your uid and hands it to the polling server, once.
4. The server stores it and sends it as a Bearer token from then on.

The key is stored server-side as a SHA-256 hash — EvalFlow cannot show it to you again, and a
database leak doesn't expose usable keys. Minting and revoking keys requires an interactive
sign-in, so a leaked key cannot mint more of itself.

## Development

```bash
npm run dev     # tsc --watch
npm start       # run the built server
```

## License

MIT
