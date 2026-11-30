# Contributing

## Development setup

Use Node.js 20 or newer.

```bash
npm ci
npm test
npm run lint
```

Do not use a real WhatsApp account or send real messages in automated tests.
Use mocked Baileys events and temporary profile data instead.

## Change guidelines

- Keep changes narrow and preserve profile-scoped auth and data.
- Add a regression test for every bug fix and observable behavior change.
- Keep JSON command output machine-readable: logs and diagnostics belong on stderr.
- Run `npm pack --dry-run` after package or documentation changes.
- Do not commit `.wa_auth/`, `data/`, logs, environment files, or benchmark artifacts.

## Pull requests

Describe the user-visible behavior, test evidence, compatibility implications,
and any storage/auth migration. Do not publish, tag, or alter release metadata
as part of a pull request unless maintainers explicitly request it.

All contributors must follow the [Code of Conduct](CODE_OF_CONDUCT.md).
