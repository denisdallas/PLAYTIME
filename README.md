# PLAYTIME

PLAYTIME is a multi-agent engineering and cybersecurity workspace built with React, TypeScript, Express, Vite, PostgreSQL/Drizzle, and server-sent events.

## Features

- Six specialized personas: Icarus (`secops`), Jack (`coder`), Persephone (`data-pm`), Jill (`writer`), Ivy (`researcher`), and Lilly (`lilly`)
- Isolated conversation threads per persona
- Streaming model responses
- Editable deliverable artifacts
- Workspace context rules
- GitHub, Vercel, MCP, and Lilly integration surfaces
- PostgreSQL persistence with a local file fallback

## Model Providers

The server routes chat requests through configurable OpenAI-compatible providers.

```env
GROQ_API_KEY=""
GROQ_MODEL="llama-3.3-70b-versatile"
OPENROUTER_API_KEY=""
OPENROUTER_MODEL="meta-llama/llama-3.3-70b-instruct"
AI_PROVIDER_TIMEOUT_MS="7000"
```

Keys are read only by the server and are never sent to the browser.

## Lilly Integration

Lilly is a separate service boundary for authorized assessment reporting. It is not compiled into or merged with PLAYTIME.

```env
LILLY_URL="http://127.0.0.1:8787"
LILLY_TOKEN=""
```

PLAYTIME exposes only read-only Lilly proxy routes:

- `GET /api/lilly/status`
- `GET /api/lilly/tasks`
- `GET /api/lilly/findings`
- `GET /api/lilly/assets`

Human-authorized execution is separate and disabled by default:

```env
LILLY_EXECUTION_ENABLED="false"
LILLY_AUTHORIZED_TARGETS="example.com,*.sandbox.example.com"
```

Execution requires a Lilly approval request, an exact authorization reference, an explicit approver identity, the exact approval phrase, and an approved target match. Approved requests create a bounded Lilly task and expire after 15 minutes.

Offensive execution is opt-in and available only through Lilly's separate human-approved request and approval routes.

## Integration status

The GitHub and Vercel panels are currently interface placeholders; they do not perform live repository synchronization or trigger deployments. Lilly status uses the configured sidecar endpoint. MCP entries are configuration records and should not be treated as proof that a server is reachable.

Do not enter production credentials into the GitHub or Vercel placeholder forms. Browser storage is not used for integration secrets. Live GitHub and Vercel operations require server-side credential handling and verified API endpoints before they can be enabled.

## Persistence

Set `DATABASE_URL` to use PostgreSQL. If it is omitted or unavailable, PLAYTIME stores data in `.data/playtime-store.json`.

## Development

```bash
bun install --frozen-lockfile
bun run dev
bun run lint
bun run test
bun run build
```
