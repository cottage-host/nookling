# Security policy

## Reporting a vulnerability

Please don't report security issues in public issues, discussions or pull requests.

Report them privately through GitHub: go to the repository's **Security** tab and choose **Report a vulnerability**. Include what you found, how to reproduce it, and the version you tested.

We'll acknowledge the report within a few days, keep you updated while we work on a fix, and credit you in the release notes if you'd like.

## Supported versions

Nookling releases monthly, with versions such as `2026.12.0`. Security fixes come out as patch releases of the latest monthly release (`2026.12.1`, and so on) as soon as they're ready. Older months don't get fixes.

To stay covered, run the `latest` tag or the current month's tag (such as `2026.12`), and pull regularly with `docker compose pull && docker compose up -d`.
