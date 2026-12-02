# Contributing

Thanks for considering a contribution to PLAYTIME.

## Contribution guidelines
- Discuss substantial changes in an issue before opening a pull request.
- Keep changes focused and document the reason for each behavioural change.
- Never commit API keys, access tokens, database credentials, local data, or real assessment evidence.
- Do not represent simulated integrations as live connections or deployments.
- Keep security-sensitive actions explicit, bounded, and subject to human authorization.

## Local verification
```bash
bun install --frozen-lockfile
bun run lint
bun run test
bun run build
```

Describe the verification performed and clearly identify any tests that require external services.
