# Changelog

## Unreleased

- Default `HIAPI_BASE_URL` and `HIAPI_SITE_URL` point at `https://api.hiapi.sh`.
  `https://api.hiapi.ai` keeps working during the transition; set either variable
  to override.

## 1.0.3 — 2026-12-01

- Follows the 2026-12-01 GPT Image 2.6 schema and prices.
- `aspect_ratio` is only sent when you ask for a ratio. Omitting it used to send
  `auto`; the schema dropped that value and now defaults to `1:1`, so the field is
  left out of the payload and the request is billed and shaped as `1:1` (square).
  An explicit `--aspect-ratio auto` is also omitted, with a warning.
- The contract now mirrors the new schema: `aspect_ratio` is a `pattern` over the
  15 ratios (plus `WIDTHxHEIGHT`, which the CLI does not send) with default `1:1`;
  the hidden server-computed `framing` field exists on both modes;
  `frame_count`/`frame_duration_ms` have their `default` keys back (9 / 200);
  `output_format: gif` forbids `aspect_ratio` instead of requiring `auto`;
  `--check-contract` also compares the `x-hiapi-size-tier` billing extension when
  it is exposed.
- `--estimate` / `--dry-run` / `--max-cost` price the new rows correctly: the
  lookup runs on a copy that fills the schema defaults (`1:1` when the ratio is
  omitted, 9 frames for a GIF) plus the fields the server derives for billing —
  framing (square below 1.3, standard up to 2, panorama above) and the billed
  resolution tier (3:1 at 4K outputs 3840×1280 and bills as 2K). The sent payload
  is never modified, and pricing rows captured before the change still estimate
  exactly as they did.
- Reference-image addon is `$0.0066` per image; the starting price is `$0.019`
  (`1:1`, 1K, low).
## 1.0.2 — 2026-11-19

- `--check-contract` and the live contract check pass again. The public schema
  dropped the `default` keys of the GIF-only `frame_count` and `frame_duration_ms`
  fields on 2026-11-11; the check now expects no default there and instead verifies
  that the field descriptions still say "Omitted uses 9." / "Omitted uses 200.",
  the values the CLI uses for its local sheet-size estimate.
- No generation, payload or pricing changes: the CLI still sends frame fields only
  when you pass them.

## 1.0.1 — 2026-11-19

- hiapi.ai links in `README.md`, `README.zh-CN.md`, `llms.txt` and the installer's
  closing message carry `utm_source` / `utm_medium` / `utm_campaign` parameters.
  No CLI, payload or pricing changes; existing 1.0.0 installs pick this up through
  the signed automatic update.

## 1.0.0 — 2026-11-06

- First release of the GPT Image 2.6 skill for `gpt-image-2.6-flare/text-to-image`,
  `gpt-image-2.6-flare/image-to-image`, `gpt-image-2.6-sunburst/text-to-image` and
  `gpt-image-2.6-sunburst/image-to-image`.
- `--svg` and `--gif` flags: SVG output is verified as vector text, GIF converts a
  non-auto `--aspect-ratio` into `frame_size` and warns (never blocks) about an
  oversized contact sheet.
- Local reference files: `--image`, `--mask`, `--markup` accept paths, are checked
  offline (type, size, RGBA mask, matching dimensions), uploaded through
  `/v1/uploads` only on the paid path, and cached by content hash so a retried
  idempotency key resends identical URLs.
- `--estimate` matches the most specific pricing rule, adds the reference-image
  addon, applies live promotions, and never invents a discount.
  `--max-cost` refuses to submit above the limit, and also when the estimate fails.
- Every JSON result, success or failure, carries a `next` field with a runnable
  command: missing key, 401/403, 402, 429, invalid request, `PROMPT_TOO_LONG`,
  ambiguous acceptance, timeout, expired download, and a blocked hard update.
- GPT Image 2.5 model IDs and `--route pro` are mapped onto 2.6 with a printed
  note; `MIGRATION.md` documents every flag change.
- Signed auto-update: Ed25519 manifest signature with a compiled-in public key,
  per-file sha256, 30-second download budget, file lock, backup outside the skills
  directory, rollback on failure, and a hard-upgrade re-exec that cannot loop.
- Live contract check compares the four public schemas (fields, required keys,
  enums, defaults, bounds, `allOf` rules) and the pricing-row structure, never
  amounts.
