# PLAYTIME

PLAYTIME is a local, single-user AI workspace for engineering and cybersecurity tasks. It brings persona-based conversations, streamed model responses, editable artifacts, workspace context, and a separately configured Lilly integration into one React and Express application.

## Features

- Six specialized personas: Icarus (`secops`), Jack (`coder`), Persephone (`data-pm`), Jill (`writer`), Ivy (`researcher`), and Lilly (`lilly`).
- Streaming responses through configured Groq and OpenRouter providers.
- Editable artifacts, conversation history, and workspace context.
- Read-only Lilly status and assessment data routes. Optional execution requests require explicit target scope and a separate approval flow.
- GitHub, Vercel, and MCP integration screens are interface placeholders; they do not perform live synchronization or deployment actions.

## Current limits

This is a single-user prototype. It has no account login or per-user workspace isolation. Do not expose it to untrusted users or enter real customer, production, or confidential data.

Application records currently use the local JSON file `.data/playtime-store.json`. PostgreSQL/Drizzle schema and connection-check code are present, but reads and writes are not yet connected to PostgreSQL. Setting `DATABASE_URL` does not make application records durable or multi-instance safe.

The repository does not contain a live dataset or bundled user conversations. Local data is ignored by Git.

## Model providers

Configure one or more server-side providers. Keys are read by the Express server and are never sent to the browser.

- `GROQ_API_KEY`, with optional `GROQ_MODEL`
- `OPENROUTER_API_KEY`, with optional `OPENROUTER_MODEL`
- `AI_PROVIDER_TIMEOUT_MS` to bound provider requests

## Lilly integration

Lilly is a separate service boundary, not bundled with PLAYTIME. Read-only proxy routes use `LILLY_URL` and optional `LILLY_TOKEN`. Execution remains disabled unless `LILLY_EXECUTION_ENABLED=true`; target scopes must be listed in `LILLY_AUTHORIZED_TARGETS`, and each execution requires Lilly's separate approval process. Do not use these controls as a substitute for authorizing a real target.

## Run locally

Requirements: Bun 1.x and Node.js 22 or later.

```sh
bun install --frozen-lockfile
bun run dev
```

Copy `.env.example` to `.env` if you need to configure a provider or Lilly. The app runs at [http://localhost:3000](http://localhost:3000).

## Checks

```sh
bun run lint
bun run test
bun run build
```

GitHub Actions runs type checking, tests, and a production build for pushes and pull requests targeting `main`.

## License

Application code is licensed under MIT. Original starter-context text in `DEFAULT_WORKSPACE_CONTEXT` in `src/lib/database/client.ts` is licensed under CC BY 4.0. References to external standards and third-party marks are not included in that grant. See [LICENSE](LICENSE), [LICENSE-MIT](LICENSE-MIT), and [LICENSE-CC-BY-4.0](LICENSE-CC-BY-4.0).
