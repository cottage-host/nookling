<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/wordmark-dark.svg">
    <img src="assets/wordmark.svg" height="72" alt="Nookling">
  </picture>
</p>

<p align="center">
  A self-hosted customer communication suite: shared inbox, live chat messenger, help center, feedback boards, changelog and status page, in one Docker Compose stack.
</p>

<p align="center">
  <a href="https://nookling.cottage.host">Website</a> ·
  <a href="https://nookling.cottage.host/docs">Docs</a> ·
  <a href="#run-it">Run it</a> ·
  <a href="#develop">Develop</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

<p align="center">
  <a href="https://cottage.host/deploy/nookling"><img src="https://cottage.host/badge.svg" alt="Deploy on Cottage"></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/screenshot-inbox-dark.png">
    <img src="assets/screenshot-inbox-light.png" alt="The Nookling inbox: team inboxes, tags and priority in the list, a conversation with an internal note, quick replies and assignment history, and the customer's details and company">
  </picture>
</p>

Nookling is an open-source alternative to Intercom and Featurebase. The [documentation](https://nookling.cottage.host/docs) covers setup, configuration, the messenger, email and the API in full.

| Module | What it does | Similar to |
| --- | --- | --- |
| **Inbox and messenger** | Shared team inbox for live chat, email and portal conversations. Assignment, snooze, tags, notes, saved replies, read receipts and typing indicators. An embeddable messenger with Home, Messages, Help and News tabs and notification sounds. | Intercom |
| **Email channel** | Each team can have its own address: email to it (over IMAP or an inbound webhook) becomes conversations in the team's inbox, and replies go out as threaded email from that address. Unread chat replies are emailed to customers who left. | Intercom / Help Scout |
| **Help center** | Collections and articles with full-text search, reactions and a table of contents. Also available inside the messenger. | Intercom Articles |
| **Feedback** | Boards, voting, comments, statuses, merging, moderation and email updates to voters. Includes a public roadmap. | Featurebase |
| **Changelog** | Release notes with categories, reactions, scheduling, an RSS feed, and email to subscribers and to voters on shipped requests. | Featurebase |
| **Status page** | Components with built-in HTTP monitors, 90-day uptime bars, incidents, maintenance windows, subscriptions, RSS and a badge. | Statuspage / Instatus |
| **AI (optional)** | Ollie, an AI agent that answers customers in the messenger from your help center and private snippets, cites the articles it used and hands over to your team. AI writing tools in the reply box, conversation summaries and a Copilot panel for teammates. Works with Claude or any OpenAI-compatible server, including models you run yourself. Each part has its own switch. | Intercom Fin and Copilot |
| **Platform** | Companies with revenue on feedback, custom domains, Slack, GitHub and Linear integrations, REST API with keys and signed webhooks, CSV import and export (contacts, posts, articles, changelog, conversations) plus a JSON backup, and OpenID Connect single sign-on for teammates and portal users. | Intercom / Featurebase |

## Run it

The quickest way to run Nookling is a managed install on Cottage:

[![Deploy on Cottage](https://cottage.host/badge.svg)](https://cottage.host/deploy/nookling)

To host it yourself, Nookling ships as a multi-arch image (`linux/amd64`, `linux/arm64`) at `ghcr.io/cottage-host/nookling`. You need Docker with Compose.

```sh
curl -O https://raw.githubusercontent.com/cottage-host/nookling/main/docker-compose.yml
curl -o .env https://raw.githubusercontent.com/cottage-host/nookling/main/.env.example
# edit .env: set APP_URL and SECRET_KEY (openssl rand -hex 32), plus SMTP/IMAP
docker compose up -d
```

Open `APP_URL/admin` to create your workspace and owner account. The public portal is at `APP_URL/`. For a step-by-step walkthrough, see the [quickstart](https://nookling.cottage.host/docs/quickstart), and for every setting, [configuration](https://nookling.cottage.host/docs/configuration).

The compose file uses the `latest` tag, which is always the newest release. To control when you move to a new monthly release, set `NOOKLING_VERSION` in `.env` to a month, such as `2026.12`. You still get that month's bug and security fixes. To upgrade, run `docker compose pull && docker compose up -d`. Migrations run on startup. See [Releases](#releases) for every tag.

To build the image from source instead, clone the repository and run `docker compose up -d --build`.

### Add the messenger to your site

Copy the snippet from **Settings → Messenger** in the admin. It looks like this:

```html
<script>
  window.nooklingSettings = { user_id: "123", email: "jane@example.com", name: "Jane", user_hash: "…" };
</script>
<script async src="https://support.example.com/widget.js"></script>
```

`user_hash` is `HMAC-SHA256(identity secret, user_id)` as hex, computed on your server. To require it, turn on **Require verification**.

### Events and page visits

Send what people do in your app as events. They show on the contact, and workflows can start from them ("When a customer triggers an event") or test them in conditions:

```js
Nookling("trackEvent", "export_failed", { format: "csv", error_code: "E42" });
```

From your backend, `POST /api/v1/events` with `name`, `metadata`, and `external_id`, `email` or `contact_id`. Metadata is up to 20 flat keys.

"When a customer visits a page" workflows start when someone opens a matching URL, optionally after some seconds on it. The messenger reports pages only while such a workflow is live. Both triggers can use **Start a conversation** to message the person first, as Ollie, a teammate or the workspace. Each has a cap on how often one person gets it.

### Email

- **System email:** set `SMTP_*`. Nookling uses it for sign-in links, invites and staff notifications, and for replies from teams without their own server.
- **Team addresses:** in **Settings → Teams**, give each team its own address (billing@, sales@ …). Nookling checks the mailbox over IMAP and new email lands in that team's inbox. Replies go out from the address through the team's own SMTP server, or through the system server with Reply-To set to the team's address. Passwords are encrypted with `SECRET_KEY`.
- **Inbound webhook:** instead of IMAP, set `INBOUND_EMAIL_SECRET` and point your provider's inbound webhook at `APP_URL/api/email/inbound?secret=…`. Each email goes to the team whose address it was sent to.

### Single sign-on

In **Settings → Security**, enter your OpenID Connect provider's issuer URL, client ID and secret. Register the redirect URI shown there with your provider. This works with Authentik, Keycloak, Pocket ID, Authelia, Zitadel, Google Workspace, Microsoft Entra and others. If the provider goes down while password sign-in is turned off, set `ALLOW_PASSWORD_LOGIN=true` and restart.

### API and webhooks

Create keys and webhook endpoints in **Settings → API & webhooks**. The API reference is in the admin, and the OpenAPI document is at `APP_URL/api/v1/openapi.json`.

### Slack

1. Set `APP_URL` to your public https address. Slack only sends events to https URLs.
2. In **Settings → Integrations → Slack**, copy the app manifest.
3. At api.slack.com/apps, choose **Create New App → From a manifest**, pick your workspace and paste the manifest.
4. Copy the Client ID, Client secret and Signing secret from the app's Basic Information page into Nookling and save.
5. Click **Add to Slack** and approve.
6. Pick a channel for each event. Public channels are joined automatically. For a private channel, run `/invite @Nookling` in it first. **Send test message** checks the setup.

Teammates can answer customers by replying in a conversation's Slack thread. Their Slack email must match their Nookling account.

### GitHub and Linear

- **GitHub:** in **Settings → Integrations → GitHub**, paste a fine-grained personal access token with *Issues: read and write* (a GitHub App installation token also works) and pick a default repository. In the repository's **Settings → Webhooks**, add the payload URL and secret shown on the page, with content type `application/json` and the *Issues* and *Pull requests* events.
- **Linear:** in **Settings → Integrations → Linear**, paste a personal API key and pick a default team. In Linear's **Settings → API → Webhooks**, add the URL shown for *Issues* events, then paste Linear's signing secret back into the page.

Teammates can then create or link issues from a feedback post or a conversation. When every issue linked to a post is done, the post moves to the status you mapped (by default *Complete*), and voters get the usual status email. If your server can't receive webhooks, leave the 10-minute check on. `GITHUB_API_URL` and `LINEAR_API_URL` point the integrations at GitHub Enterprise or a proxy.

### AI

AI is off until you turn it on in **Settings → AI**. Pick a provider:

- **Claude:** paste an API key from the [Claude Console](https://platform.claude.com/settings/keys), or set `ANTHROPIC_API_KEY` in `.env`, and choose a model.
- **OpenAI-compatible:** any server with a `/chat/completions` endpoint, like OpenAI, OpenRouter, or Ollama and LM Studio on your own hardware. Enter its base URL, an API key if it needs one, and the model's ID.

Keys are encrypted with `SECRET_KEY`. Then turn on the parts you want: **Ollie AI agent** (set it up under **Settings → Ollie AI agent**), writing tools in the reply box, summaries and Copilot. Nookling sends the conversation and the matching help articles and snippets to the provider when a feature runs, and nothing at all while AI is off. Ollie answers only from published help articles (an article can opt out) and the snippets you write, and it hands the conversation to your team when it can't help, when the customer asks for a person, or after a set number of answers. A workflow's **Let Ollie answer** step hands it a conversation if you'd rather choose when it answers.

### Custom domains

Serve the public parts on your own hostnames, like Featurebase or Intercom help centers do:

| Domain | Serves |
| --- | --- |
| `help.acme.com` | Help center at `/`, articles at `/articles/…` |
| `feedback.acme.com` | Feedback boards and posts, plus the roadmap and changelog unless they have their own domain |
| `changes.acme.com` | Changelog at `/`, entries at `/<slug>` |
| `roadmap.acme.com` | Roadmap at `/` |
| `status.acme.com` | Status page at `/`, incidents at `/incidents/…` |

1. In **Settings → Custom domains**, add the hostname and choose what it serves.
2. At your DNS provider, create a `CNAME` from that hostname to `APP_URL`'s host (or an `A` record to its IP).
3. Click **Check DNS**. Nookling resolves the name and requests `http(s)://<domain>/api/health` with a random token, so a domain is only marked verified when it really reaches this install.

The admin stays on `APP_URL` (`/admin` on a custom domain redirects there), and `/api` works on every host. Once a domain is verified, public pages opened on `APP_URL` (its home page included) redirect to the domain they belong on. Emails, RSS feeds and API `url` fields link to the verified domain for each area. Portal sign-in works on custom domains: cookies are host-only, magic links come back to the domain they were requested on, and SSO runs through `APP_URL`'s callback and then hands the session back.

**HTTPS with the bundled Caddy.** Point DNS for `APP_URL`'s host and your custom domains at the server, set `TRUST_PROXY=true` in `.env`, then run:

```sh
docker compose --profile caddy up -d
```

Caddy (`deploy/Caddyfile`) listens on ports 80 and 443 and gets certificates on demand. Before it requests one, it asks `GET /api/domains/tls-check?domain=…`, which only answers `200` for `APP_URL`'s host and verified custom domains. Plain HTTP serves only `/api/health` (for the domain check) and redirects everything else to HTTPS. If Caddy runs on ports 80/443, drop the app's own `ports:` mapping or bind it to `127.0.0.1`.

**Using nginx, Traefik or another proxy.** Forward each custom domain to the app with the original `Host` header, plus `X-Forwarded-Proto`, and set `TRUST_PROXY=true`. Only set it when the app can't be reached except through the proxy, because it makes Nookling trust `X-Forwarded-Host` and `X-Forwarded-Proto`. You'll need a certificate for each domain: list them in your proxy, or use its ACME support. nginx:

```nginx
server {
  listen 443 ssl;
  server_name help.acme.com status.acme.com feedback.acme.com;
  ssl_certificate     /etc/letsencrypt/live/acme/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/acme/privkey.pem;
  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;     # websockets (/ws)
    proxy_set_header Connection "upgrade";
  }
}
```

Traefik (labels on the `app` service):

```yaml
labels:
  - traefik.http.routers.nookling.rule=Host(`support.acme.com`) || Host(`help.acme.com`) || Host(`status.acme.com`)
  - traefik.http.routers.nookling.tls.certresolver=letsencrypt
  - traefik.http.services.nookling.loadbalancer.server.port=3000
```

If `APP_URL` uses `https://`, custom domains must use HTTPS too, because session cookies are marked `Secure`.

## Develop

Requirements: Node 26, pnpm and Docker.

```sh
pnpm install
docker compose -f docker-compose.dev.yml -p nookling-dev up -d   # Postgres on :5434, Mailpit on :8026
pnpm --filter @nookling/server dev      # API on :3000 (reads ../../.env)
pnpm --filter @nookling/web dev         # admin + portal on :5173, proxies /api and /ws
pnpm --filter @nookling/widget dev      # rebuilds the messenger on change
```

Layout:

- `apps/server`: Hono API, WebSockets, Drizzle (Postgres) and background workers (email, monitors, snoozes)
- `apps/web`: React admin (`/admin`) and public portal (`/`)
- `apps/widget`: the embeddable messenger (a tiny loader plus a Preact iframe app)

After changing `apps/server/src/db/schema.ts`, run `pnpm db:generate`. Migrations run automatically on startup.

The owl is drawn once, in `apps/widget/src/shared/owl.ts` (launcher, admin rail and animations). After changing it, run `node scripts/build-icons.ts /tmp/icon.svg` to rewrite the static SVG icons, then render the PNGs from the large copy, e.g. on macOS: `sips -s format png /tmp/icon.svg --resampleWidth 512 --out apps/web/public/icons/icon-512.png` (also 192 and 180 for `apple-touch-icon.png`).

## Contributing

Bug reports, ideas and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). To report a security issue, follow [SECURITY.md](SECURITY.md) instead of opening a public issue.

## Releases

Nookling uses calendar versioning: `YEAR.MONTH.PATCH`, such as `2026.12.0`. There's no leading zero on the month, so January 2027 is `2027.1.0`.

- **Feature releases** come out once a month, as `YEAR.MONTH.0`. They can include larger changes, so read the release notes before upgrading.
- **Bug and security fixes** come out as soon as they're ready, as patch releases of the current month: `2026.12.1`, `2026.12.2` and so on.

| Image tag | What you get |
| --- | --- |
| `latest` | The newest release, including fixes. This is the default in `docker-compose.yml`. |
| `2026.12` | The December 2026 release and its fixes. Move to the next month when you're ready. |
| `2026.12.1` | Exactly this release. |
| `edge` | The `develop` branch, rebuilt on every change. New features arrive here first, and so do new bugs. |

### Branches

- `develop` is the default branch. Pull requests go here, and it publishes the `edge` image.
- `main` holds released code only. Every release is a tag on `main`.

### Cutting a release

For maintainers. Pushing a tag on `main` runs the checks, publishes the image tags above and creates a GitHub release. Its notes list the merged pull requests, grouped by label (`breaking`, `security`, `enhancement`, `bug`, `documentation`, `dependencies`). Pull requests labelled `release` (the monthly `develop` → `main` merge) are left out, so a fix release's pull request takes its `bug` or `security` label instead. A tag with a suffix, such as `v2027.1.0-rc.1`, is published as a prerelease and doesn't move `latest`.

**Monthly release:** open a pull request from `develop` to `main` with the `release` label, merge it with **Create a merge commit** (not squash, so the branches stay in step), then tag the merge:

```sh
git switch main && git pull
git tag v2026.12.0
git push origin v2026.12.0
```

**Fix release:** merge the fix into `develop` as usual, then bring it to `main` and tag the next patch:

```sh
git switch -c fix/export-timeout origin/main
git cherry-pick <commit>
git push -u origin fix/export-timeout     # pull request into main, labelled bug or security
git switch main && git pull
git tag v2026.12.1
git push origin v2026.12.1
```

If a fix is still needed after the month has changed, it's released as a patch of the latest monthly release. Only the latest monthly release gets fixes.

## License

[AGPL-3.0](LICENSE). You can self-host, modify and share it. If you run a modified version as a service, you must make your source available to its users.
