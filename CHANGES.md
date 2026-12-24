# Changes

## 2026-12-24 - Collapse duplicate tool_result blocks

- dashboard/src/anthropic.ts: dedupeToolResults keeps only the last tool_result
  per tool_use_id inside each message, on both the OAuth-bridge and native
  client paths. Anthropic otherwise answers 400 "each tool_use must have a single
  result", and a client history that already holds the duplicate keeps failing on
  every retry (seen on claude-sonnet-5-6 via LiteLLM /v1/responses).
- dashboard/tests/managed-anthropic.test.ts: regression test, fails on the
  previous code. Verified: tsc clean; bun test tests = 35 pass, 4 pre-existing
  server.test.ts port-0 failures. Server sha256 ac09345c4c5e... matches.
- Duplicates across different messages are not touched.

## 2026-12-24 - Enforce Anthropic's four cache_control breakpoint limit

- dashboard/src/anthropic.ts: the breakpoint budget now counts tools as well as
  messages, and the new trimCacheBreakpoints drops the oldest marks (messages
  first, then system, then tools; nested tool_result marks included) whenever a
  request would carry more than four. It also runs on the native-client early
  return, so oversized client-supplied layouts are trimmed instead of rejected
  upstream. Motivation: opencode requests to claude-opus-5-5/5-6 failed with the
  five-breakpoint error.
- dashboard/tests/managed-anthropic.test.ts: two regression tests (tools counted,
  native six-marker request trimmed); both fail on the previous code.
- Verified: bun run tsc --noEmit clean; bun test tests = 34 pass, 4 pre-existing
  server.test.ts port-0 failures (same as baseline). Deployed to the production
  server before this commit; server file sha256 bd76392c55b8... matches.

## 2026-11-10 - Remove unexpected fallbacks, keep traffic KPI

- litellm-plugin: dropped the Codex learned-reroute fallback
  (_CODEX_UNSUPPORTED / _codex_remember_unsupported). A 400 "model is not
  supported" from the account now propagates to the client instead of silently
  rerouting the request to gpt-5.5. Static honest family aliases
  (codex/gpt-5/gpt-6) are unchanged, so is the wire contract test, now asserting
  no silent remap through _codex_request_body.
- dashboard: fallback observability removed. /api/fallbacks is replaced by
  /api/traffic (src/traffic.ts, trafficMonitor): the KPI bar keeps only the 24h
  traffic KPI (requests / fresh tokens / cached share); the "Fallbacks 24h" KPI
  and the fallback-chain lines on Anthropic cards are gone. The rolling SQLite
  window is preserved (same fallbacks.sqlite file, legacy fallback_group column
  tolerated, FALLBACKS_DB_PATH still honored as a legacy env name).
- Verified: python3 litellm-plugin/test_wire_contract.py passes;
  cd dashboard && bun run tsc --noEmit is clean; bun test tests matches the
  pre-change baseline exactly (32 pass, 4 pre-existing server.test.ts port-0
  failures in the full-suite run, 0 in a single-file run).

## 2026-10-07 - Hide misleading Cursor Total quota window

- Cursor cards now show Auto + Composer and API only, matching cursor.com.
- OmniRoute Total is dropped whenever real buckets exist; it remains only as a
  legacy single-window fallback. Peak badge no longer follows the synthetic Total.

## 2026-10-06 - Read-only Cursor account cards through OmniRoute

- Render Cursor accounts alongside Claude Code accounts using the existing private
  OmniRoute management adapter; OAuth tokens stay in OmniRoute.
- Display normalized quota percentages and reset times, never inferred dollar
  budgets. Disconnected and unavailable accounts have explicit error cards.
- Production deployed with backups; only TokenGateway restarted, LiteLLM unchanged.
- OAuth login and live dashboard status/usage verified. Inference verification
  remains a separate gate before publishing any Cursor routes in LiteLLM.

## 2026-10-06 - Native Claude Code protocol preservation

- Preserve native Claude Code bodies (system attribution, tool IDs, safeguards,
  unknown fields and client cache layout) instead of applying the Codex OAuth bridge.
- Detect native requests by attribution, safeguards or Claude Code client headers.
- Forward anthropic-* and x-claude-code-* headers and x-app without forwarding
  gateway credentials. Preserve streamed safeguard results and upstream errors.
- Existing non-native OAuth/cache behavior is unchanged. Three new regression
  tests pass; TypeScript and mixed-mode HTTP tests pass. Full suite retains four
  pre-existing server.test.ts port-0 failures.
- Deployed on 192.168.128.35 with backup and independent TokenGateway restart;
  LiteLLM PID unchanged, health 200. Installed LiteLLM passes synthetic JSON/SSE
  safeguard tests. Live verification is blocked by pre-existing Anthropic
  account_on_hold OAuth failure and an observed upstream DNS timeout.

## 2026-09-22 - DeepSeek balance card

- Add an optional DeepSeek card to the dashboard for static API keys.
- Connect from the card by pasting the key; the credential is stored in the
  same private credential store as managed OAuth providers.
- Fetch `https://api.deepseek.com/user/balance` and show currency, total,
  topped-up, and granted balance instead of a quota-percentage bar.
- Keep DeepSeek out of the OAuth flow: `ProviderConfig` now distinguishes
  `oauth` from `api-key`, and `/api/login/deepseek` is rejected explicitly.
- Native read-only and managed-Anthropic paths are unchanged; component and
  HTTP tests still pass.
- Connect now also registers `deepseek-v4-pro` and `deepseek-v4-flash` in
  LiteLLM through `/model/new` or `/model/update`, and disconnect removes them
  through `/model/delete`. The dashboard uses `LITELLM_BASE_URL` and a
  `LITELLM_ADMIN_KEY_FILE` credential; without that key the card still saves
  the DeepSeek key for balance but reports that LiteLLM registration was not
  performed.
- Deployed to production on 2026-09-22 with a proxy_admin service key and an
  end-to-end fake-key connect/disconnect check; the temporary models were
  removed and `/v1/models` stayed at 16.

## 2026-09-17 - Native Anthropic prompt-cache breakpoints

- Add two rolling `cache_control: ephemeral` breakpoints to the last cacheable
  conversation turns in the managed Anthropic proxy.
- Preserve existing client breakpoints, skip thinking blocks, avoid mutating
  the caller's request, and enforce Anthropic's four-breakpoint ceiling.
- Diagnose the prior zero cache usage end to end: production spend logs stored
  zero cache read/write tokens because the native TypeScript proxy sent zero
  `cache_control` markers; LiteLLM 1.100.1 already maps Anthropic cache usage
  into Responses `input_tokens_details` correctly.
- Deploy the proxy change to `litellm.wsoft`; live cache creation/read remains
  unverified while Anthropic returns HTTP 429 throttling errors.

## 2026-09-17 - Sync upstream tokengateway fixes

Cherry-picked 7 upstream commits from eduardopessin/tokengateway onto
feat/native-litellm-quota (no conflicts, plugin tests green):

- reasoning the subscriptions bill for (thinking/adaptive display fixes, drop
  redact-thinking beta for Anthropic) + contract tests
- close the OAuth parity gaps the wire disagreed with (adaptive default, model
  exclusion list)
- follow the tool tail with cache breakpoints (avoid re-reading 62-67% prompt)
- multimodal input + thinking-loop guard for Gemini
- pin deployment ids / drop models a subscription cannot serve (gpt-5.4)
- docs: reasoning visibility and /v1/responses route wiring

## 2026-09-17 - Claude reasoning bridge verification

- Document LiteLLM's existing `reasoning_effort` to Anthropic `thinking` mapping.
- Add a regression test confirming native `thinking` and `output_config` survive
  the TokenGateway OAuth identity rewrite.

## 2026-09-17 - Managed Claude alongside native ChatGPT

- Add an opt-in Anthropic card and native Messages/models proxy protected by
  a separate inference key; retain read-only ChatGPT and blocked credential APIs.
- Centralize managed OAuth refresh, persist credentials atomically as mode0600,
  refuse corrupt-store overwrites, and require durable storage in systemd.
- Preserve native SSE responses and tool blocks; retry one authorization failure,
  never refresh on rate limits. Bind quota cache to the access credential.
- Deploy the local card with private systemd state and test authentication over
  the LAN. Claude user login and live LiteLLM inference remain pending.
- Verification: 21 component/native HTTP tests (106 assertions), plus 4 isolated
  hybrid HTTP tests (28 assertions); TypeScript passes.

## 2026-09-17 - Separate local ChatGPT session

- Complete a fresh user-authorized device login into chatgpt-local; switch
  only the local LiteLLM and quota panel to that state directory.
- Test a real refresh of the new session: access/refresh tokens rotated,
  the panel followed without restart, and production OAuth remained unchanged.
- Verify a streaming Responses request through local LiteLLM succeeds.

## 2026-09-17 - Native refresh integration test

- Exercise the installed LiteLLM authenticator against a mocked OAuth transport
  and verify read-through cache invalidation in the same dashboard instance.
- Confirm local/production OAuth state is shared; live forced refresh was not
  attempted. Native refresh tested on synthetic credentials only.
- Enable the deployed quota service at boot; publish the initial implementation
  in the fork's feat/native-litellm-quota branch.

## 2026-09-17 - Native LiteLLM quota panel

- Add a read-only adapter for LiteLLM ChatGPT auth.json, with no refresh token
  propagation, auth writes, login/logout or raw-credential APIs.
- Keep native LiteLLM Responses routing unchanged. Fetch only ChatGPT quotas,
  with account header, concurrent-request deduplication, bounded polling and
  cache invalidation when LiteLLM rotates its access token.
- Require HTTP Basic authentication on dashboard routes; bind to 0.0.0.0
  for the user's closed LAN.
  Update Compose/Kubernetes environment wiring for the new requirement.
- Show cached snapshot times and auth/upstream errors instead of healthy empty
  quota results. Escape displayed account metadata and quota errors.
- Add a systemd service, native deployment guide and regression tests.
- Full subscription-plugin integration and desktop Basic auth support remain
  outside this phase.
## 2026-10-01 - Read-only OmniRoute Claude Code quota cards

- Add separate account cards with real quota windows, reset times, plan,
  snapshot timestamp and a link to OmniRoute; no login/logout controls.
- Server-only management session, five-minute cache, deduplicated polling,
  sanitized failures and independent account errors; no OAuth credential import.
- Deployed on .35 with systemd LoadCredential for the existing OmniRoute
  dashboard password. Restarted only TokenGateway; LiteLLM PID unchanged.
