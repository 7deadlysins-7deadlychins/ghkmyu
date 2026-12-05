# Security Policy

## Supported Versions

| Version | Supported          |
| ------- | ------------------ |
| 1.0.x   | :white_check_mark: |
| < 1.0   | :x:                |

## Reporting a Vulnerability

Please **do not** open a public issue for security-sensitive reports.

Instead, either:

- Open a private security advisory via the repository's **Security → Advisories → "Report a vulnerability"** ([new advisory](https://github.com/sumitaich1998/ai-game-engine/security/advisories/new)), or
- Contact the maintainer directly.

We'll acknowledge your report as soon as we can and keep you updated on a fix. Thanks for disclosing responsibly.

## Security Model of the AI Game Master

The AI Game Master is an **optional** layer, and it's important to understand what it does before you enable it.

- The optional bridge (`server/bridge.mjs`) runs the Cursor `agent` CLI **locally on your machine**.
- The `run_code` action executes **model-authored JavaScript inside your own browser tab**.

Because of this, the AI Game Master is designed for **local, single-player use**:

- The bridge should bind to **`localhost` only** and **must NOT be exposed to the public internet**.
- Only run it on your own machine, and only with prompts you trust.

The **static game by itself (no bridge)** executes **no model-authored code** and is safe to host publicly — for example, the GitHub Pages demo.
