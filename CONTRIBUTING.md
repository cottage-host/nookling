# Contributing to Nookling

Thanks for helping out. Bug reports, ideas, docs fixes and code are all welcome.

## Before you start

- **Bugs:** search the [issues](https://github.com/cottage-host/nookling/issues) first. If it's new, open one with steps to reproduce, what you expected, and the Nookling version you run (the image tag, such as `2026.12.0` or `edge`).
- **Features:** open an issue or a discussion before writing a large change, so we can agree on the approach. Small fixes can go straight to a pull request.
- **Security issues:** don't open a public issue. See [SECURITY.md](SECURITY.md).

## Development setup

You need Node 26 (see `.nvmrc`), pnpm (via `corepack enable`) and Docker.

```sh
pnpm install
cp .env.example .env
docker compose -f docker-compose.dev.yml -p nookling-dev up -d   # Postgres on :5434, Mailpit on :8026
pnpm --filter @nookling/server dev      # API on :3000
pnpm --filter @nookling/web dev         # admin + portal on :5173
pnpm --filter @nookling/widget dev      # rebuilds the messenger on change
```

The server connects to the dev Postgres by default. To catch outgoing email in Mailpit, set `SMTP_HOST=localhost` and `SMTP_PORT=1026` in `.env`, then open http://localhost:8026.

The [README](README.md#develop) describes the layout of the repository.

## Making a change

1. Fork the repository and create a branch from `develop`. Pull requests target `develop`, which is the default branch. `main` only holds released code.
2. Keep the change focused. Unrelated cleanups are easier to review as separate pull requests.
3. If you change `apps/server/src/db/schema.ts`, run `pnpm db:generate` and commit the new migration in `apps/server/drizzle`.
4. Check that everything passes:

   ```sh
   pnpm typecheck
   pnpm test
   pnpm build
   ```

5. Check UI changes in light and dark themes and at phone width (about 390px). The admin, portal and messenger all need to work on phones.
6. Open a pull request into `develop` that explains what changed and why. Add screenshots for UI changes.

Bug and security fixes also go into `develop`. Maintainers then bring them to `main` and release them as a patch, usually within days. Features ship in the next monthly release. Maintainers label each pull request (`bug`, `enhancement`, `breaking` and so on), and the release notes are grouped by those labels. See [Releases](README.md#releases).

## Style

- TypeScript throughout. Follow the patterns in the surrounding code.
- Keep comments short and explain *why*, not *what*.
- Interface text is sentence case, plain and short.
- Commit messages: a short summary line in the imperative ("Add snooze presets"), then a body if it needs one.

## License

Nookling is licensed under [AGPL-3.0](LICENSE). By contributing, you agree that your contributions are licensed under the same terms.
