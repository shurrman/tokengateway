# Project memory

## Duplicate tool_result fix (2026-12-24)

- Anthropic 400 "multiple tool_result blocks with id" came from a client history
  with duplicate results; the same conversation failed repeatedly. anthropic.ts
  dedupeToolResults keeps the last result per id within a message (both paths).
  Only identical-content duplicates are certain to be harmless; if they differ,
  the last wins (bodies are not logged, content unverified).
- Deployed to /opt/tokengateway-quota first (backup anthropic.ts.bak-dedupe-tool-result-20261224,
  sha256 ac09345c4c5e...); clone mirrors it. Restart PID 344001. Live retry of the
  affected conversation not yet confirmed.

## cache_control limit fix (2026-12-24)

- Anthropic allows at most 4 cache_control marks per request. anthropic.ts now
  counts tools in the budget and trims excess via trimCacheBreakpoints (oldest
  message marks first, then system, then tools), also for native clients.
- Production /opt/tokengateway-quota (no git there) was patched first; this clone
  mirrors it (dashboard/src/anthropic.ts sha256 bd76392c55b8...). After any
  server-side edit, sync this clone and compare sha256 of dashboard/src/*.ts.
- Server backup: anthropic.ts.bak-cache-trim-20261224. Confirmed 2026-12-24: the
  live Sivin request succeeds after the restart (reported by the user).

## Fallback removal (2026-11-10)

- User directive: traffic stays, but the unexpected fallback must go.
- litellm-plugin/sitecustomize.py: removed the Codex learned reroute
  (_CODEX_UNSUPPORTED, _codex_unsupported_model, _codex_remember_unsupported,
  400-retry lines in _codex_open/_codex_open_async). Upstream 400 now propagates.
  Static _CODEX_WIRE_ALIASES kept (honest family aliases). test_wire_contract.py
  asserts no silent remap via _codex_request_body; suite passes.
- dashboard: src/fallbacks.ts replaced by src/traffic.ts (trafficMonitor,
  TrafficSnapshot). /api/fallbacks -> /api/traffic. KPI bar keeps only 24h
  traffic KPI; "Fallbacks 24h" KPI and anthropic card fallback-chain lines
  removed. Same fallbacks.sqlite window preserved; FALLBACKS_DB_PATH honored as
  legacy env; TRAFFIC_DB_PATH is the new name.
- Verified: tsc --noEmit clean; bun test tests identical to pre-change baseline
  (32 pass, 4 pre-existing server.test.ts port-0 failures in full-suite run).
- Dashboard DEPLOYED on .35 2026-11-10: backup /root/tokengateway-before-traffic-20261110110234,
  server.ts + src/ui.ts + src/traffic.ts copied, src/fallbacks.ts removed, only
  tokengateway-quota restarted (PID 5657). LiteLLM MainPID 380 unchanged,
  dashboard :3737 healthy (401 unauth). Rolling SQLite window preserved.
- sitecustomize.py change needs NO deployment: verified on .35 the systemd
  LiteLLM (venv, PID 380 era) has no PYTHONPATH and no importable sitecustomize;
  config.yaml has no callbacks. The plugin is only a Kubernetes ConfigMap
  mechanism (upstream architecture). We run our own LiteLLM fork wheel
  (wsoft/1.108.0), so the plugin is not loaded anywhere; repo-only cleanup.

## Cursor card hides Total (2026-10-07)

- Live .35: deployed omniroute.ts (md5 72b1803c...), backup bak-hide-total-20261007123953; restarted only tokengateway-quota (PID 175280). Dashboard :3737 -> 401.
- User confirmed Total on the Cursor card is useless/misleading vs cursor.com
  (site shows Auto + Composer + API only; Total is not their sum).
- Adapter drops OmniRoute "Total" whenever any other measurable Cursor window
  exists; peak badge then follows Auto/API. Sole-Total legacy fallback kept.
- Verified with dashboard bun tests after the change.

## Cursor OAuth and dashboard card (2026-10-06)

- User completed native PKCE login through OmniRoute; token valid. Secrets remain
  in OmniRoute, never copied to TokenGateway credentials or repository.
- Added read-only omni-cursor account cards using the existing quota adapter.
  Live status and usage APIs show Cursor Pro with Auto + Composer / API
  normalized percentage windows (Total hidden when real buckets exist). Do not interpret normalized total=1 as $1.
- Deployed src/omniroute.ts and src/ui.ts with backup
  /root/tokengateway-before-cursor-20261006; restarted only tokengateway-quota.
  LiteLLM PID 154450 unchanged. Cursor catalog has 498 entries incl synthetic
  aliases, not 498 independently verified models. First cu/auto inference failed
  EAI_AGAIN resolving agentn.global.api5.cursor.sh; subsequent DNS check succeeded.
  Do not publish LiteLLM routes until real inference passes.
- Verification: adapter 4/4 and managed HTTP 5/5 pass, TypeScript and emitted
  inline JS node --check clean. Full suite 29 pass / 1 skip / four pre-existing
  server.test port-0 failures.

## Native Claude Code protocol preservation (2026-10-06)

- Native attribution/safeguards/client headers bypass claudeOAuthBody identity and
  cache rewriting; non-native Codex requests keep the existing bridge.
- Three regression tests red->green; TypeScript, emitted JS and mixed HTTP 5/5
  pass. Full suite: 28 pass, 1 skip, four known server.test.ts port-0 failures.
- Deployed only src/anthropic.ts on .35; backup
  /root/tokengateway-dashboard.bak-native-20261006; independent restart.
  LiteLLM PID 144660 stayed unchanged, health 200.
- Installed LiteLLM synthetic JSON and SSE safeguard roundtrips pass.
- Live native probe returned 503; journal shows account_on_hold OAuth errors
  BEFORE deployment (16:24-16:27); curl also observed upstream DNS timeout.
  Do not claim end-to-end auto-mode enabled or change credentials automatically.

## DeepSeek balance card (2026-09-22)

- Added an optional static-API-key DeepSeek card to the dashboard. The card
  connects via `POST /api/connect/deepseek`, stores the key in the private
  credential store, and renders `GET https://api.deepseek.com/user/balance`
  as currency/total/topped-up/granted rather than a percent-used quota bar.
- `ProviderConfig` now has `authMode: "oauth" | "api-key"`; OAuth-only paths
  narrow through `oauthConfig()` and `/api/login/deepseek` returns 400.
- When `LITELLM_ADMIN_KEY`/`LITELLM_ADMIN_KEY_FILE` is configured, connect also
  registers `deepseek-v4-pro` and `deepseek-v4-flash` in LiteLLM via
  `/model/new` or `/model/update`; disconnect deletes them via `/model/delete`.
  The systemd template now passes the admin credential as a LoadCredential file.
- Deployed to production `192.168.128.35` on 2026-09-22: created user
  `tokengateway-deepseek` with `proxy_admin` role and key in
  `/etc/tokengateway/litellm-admin-key`, copied dashboard sources and the unit,
  fixed `ExecStart` to `/opt/tokengateway-quota/bun`, and restarted only
  `tokengateway-quota`. End-to-end fake-key connect/disconnect test passed.
- Verification: `bun run tsc --noEmit` clean; `bun test tests` and
  `TEST_MANAGED_ANTHROPIC=1 bun test tests/server.test.ts` pass only with
  `require_escalated` because the sandbox blocks loopback port binding.
- No commit/push yet; user asked for implementation only.

## Managed Claude prompt caching (2026-09-17)

- Diagnosed `cached_input_tokens=0` from the Opus compaction incident. The
  Codex journal and LiteLLM spend logs agreed, and stored proxy requests had
  zero `cache_control` markers. The loss was before usage conversion: managed
  Claude routes use TokenGateway's native TypeScript proxy, not the Python
  `sitecustomize.py` bridge.
- `dashboard/src/anthropic.ts` now places `cache_control: {type: "ephemeral"}`
  on the last two cacheable user/assistant turns, skips thinking blocks,
  preserves existing markers, caps the request at four markers, and does not
  mutate the caller's input.
- Deployed to `/opt/tokengateway-quota/dashboard/src/anthropic.ts` on
  `litellm.wsoft`; backup is
  `/var/backups/tokengateway-cache-fix-20260917/anthropic.ts`. Restarted only
  `tokengateway-quota`; LiteLLM PID 16470 remained running and liveliness was
  HTTP 200. Two live probes still returned upstream HTTP 429, so nonzero cache
  creation/read is not yet claimed.
- Editing rule from the user: in this environment invoke `env apply_patch`
  immediately; do not first retry the ordinary apply_patch path that is known
  to fail with `bwrap: loopback: Failed RTM_NEWADDR`.

## Scope and decisions

- Fork: shurrman/tokengateway, upstream baseline ef6916f541ed890b21629d90109bd3a45c114433.
- On 2026-09-17 cherry-picked 7 upstream commits (eduardopessin/tokengateway:
  a51def3, c9ddcdb, 5054af1, b4356af, 25c9de6, 4b17b2d, c250369) onto
  feat/native-litellm-quota; no conflicts, 26 plugin tests pass. Upstream is
  registered as git remote `upstream`; fetch to see new changes.
- .gitignore extended with `.venv` and `__pycache__/` (pytest venv).
- Working branch: feat/native-litellm-quota. On 2026-09-17 the user authorized
  committing/pushing each phase, enabling autostart, testing token rotation,
  and then integrating Claude on the local LiteLLM.
- First stage selected by the user: quota panel for the existing local ChatGPT
  backend, not the full subscription plugin.
- Explicit user preference: bind services to 0.0.0.0 in this closed LAN.
  Keep the dashboard password and read-only OAuth integration.
- LiteLLM alone owns token refresh. Native quota mode rereads its auth file,
  discards refresh credentials, disables credential/login/logout APIs, and
  never imports the Python sitecustomize plugin.

## Local deployment verified 2026-09-17

- Host: 192.168.128.22. Local LiteLLM 1.100.1 listens on 0.0.0.0:4000.
- Production endpoint lightllm.wsoft leads through DEV to LXC 192.168.128.35;
  that production instance is outside this test deployment and was not changed.
- New tokengateway-quota.service runs as litellm, serving 0.0.0.0:3737.
  Active and enabled at boot after the user's approval on 2026-09-17.
- Installed runtime: /opt/tokengateway-quota/dashboard; Bun /usr/bin/bun (1.3.14).
- Auth input initially /var/lib/litellm/chatgpt/auth.json. After the separate
  user login on 2026-09-17 it is /var/lib/litellm/chatgpt-local/auth.json,
  still read-only in the dashboard's mount namespace.
- Dashboard username: quota. Password is generated in the root-only file
  /etc/tokengateway/dashboard-password and passed through LoadCredential.
  Do not copy its value or OAuth tokens into the repo, logs or agentmemory.
- Actual LAN-address checks: authenticated UI/status/usage HTTP 200,
  unauthenticated status HTTP 401, authenticated raw credentials HTTP 403.
- First live usage response returned a seven-day window at 24% used, without
  error. This is a point-in-time result, not a persistent quota value.
- During the initial quota-only phase LiteLLM was not restarted. It was later
  restarted to switch to the independent local session (see below).
- Verification: 12 Bun tests, 68 assertions, zero failures; TypeScript passed;
  embedded browser JavaScript parsed; systemd-analyze verify passed.

## Operational notes

- Managed Claude card/proxy deployed locally on 2026-09-17. Anthropic login
  remains pending; no Claude LiteLLM model has been added yet. Do not report
  end-to-end Claude success before live tests after login.
- Claude credentials belong to /var/lib/tokengateway-quota/credentials.json
  (systemd private StateDirectory). Separate inference key is loaded from
  /etc/tokengateway/anthropic-proxy-key; never print or commit it.
- Native ChatGPT remains read-only; dashboard password unchanged. LAN checks:
  combined status200, anonymous401, credentials403, Claude before login503.
- Pre-Claude runtime/unit backup: /var/backups/tokengateway-claude.16boxN.
- Installed LiteLLM main.py appends /v1/messages to Anthropic api_base; intended
  local base is http://127.0.0.1:3737/anthropic. Model ID must be verified after
  login rather than assumed from documentation or test fixtures.
- Claude verification: 21 tests/106 assertions plus 4 hybrid HTTP tests/28
  assertions; typecheck passed. Live inference and provider compatibility pending.

- Phase 2 (synthetic refresh integration test) committed/pushed as 34d3d79.
- User explicitly requested separation of local and working LiteLLM and
  completed a new device login on 2026-09-17. New state lives in
  /var/lib/litellm/chatgpt-local/auth.json, mode0600, directory0700 owned litellm.
  /etc/systemd/system/litellm.service.d/20-local-oauth.conf selects that path
  and UMask0077. The dashboard unit now reads the same new path read-only.
- Controlled LIVE refresh of the new independent session succeeded: both
  tokens changed; the same dashboard process picked up a new quota snapshot
  (25% weekly at that time), with no dashboard OAuth writes. Production .35
  auth-file checksum and the historical local shared auth file were unchanged.
  A streaming sol Responses call returned LOCAL_AUTH_OK. Session account IDs
  match, so quota is still shared at the ChatGPT account level.
- The shared-session warning below is historical and superseded for the new
  local path. Do not reactivate the historical shared session locally.

- Phase 1 committed as 57f40e0 and pushed to origin/feat/native-litellm-quota.
  HTTPS push had no credentials; the existing authenticated SSH identity is
  shurrman. Origin push URL now uses git@github.com:shurrman/tokengateway.git.
- Live read-only comparison on 2026-09-17 found identical access/refresh token
  fingerprints on .22 and production .35. Expiry: 2026-09-20T14:19:53Z.
  Do not force-refresh this shared session for a local test.
- scripts/test-litellm-rotation.ts exercises the installed LiteLLM 1.100.1
  authenticator against an in-memory OAuth transport with temporary synthetic
  tokens. Rotation/persistence and dashboard cache invalidation passed with
  the same dashboard instance and no dashboard writes. This synthetic phase
  preceded the successful separate login and live refresh described above.

- Open http://192.168.128.22:3737 directly from the LAN. For access details,
  installation, polling/error behavior and stop commands see docs/native-litellm.md.
- The panel caches successful quotas for five minutes, backs off failures for
  one minute and invalidates the cache when LiteLLM changes access token/account.
- Expired tokens and upstream rejections are displayed as errors. The panel
  deliberately cannot fix them by refreshing or starting a new OAuth session.
- Automatic tests use synthetic credentials and a loopback HTTP listener.
- Existing managed-OAuth/plugin refresh races and Kubernetes-only plugin
  persistence remain upstream limitations. The desktop client does not yet
  send the new Basic auth header. None is needed for the read-only quota mode.
- Filesystem tools may fail on this host with bwrap RTM_NEWADDR. Approved
  require_escalated exec works. For patches, an approved `env apply_patch`
  invocation works where exec's automatic apply_patch dispatch still fails.
## OmniRoute quota cards (2026-10-01)

- `dashboard/src/omniroute.ts` integrates Claude Code accounts read-only into
  status/usage for both native and managed modes. Session cookie stays server-side.
- `/api/usage/quota` lists accounts but its summary can say 100% remaining even
  when `/api/usage/<connectionId>` has actual usage; always use account windows.
- Configure OMNIROUTE_BASE_URL, OMNIROUTE_DASHBOARD_PASSWORD_FILE and optional
  OMNIROUTE_DASHBOARD_URL. Production drop-in:
  `/etc/systemd/system/tokengateway-quota.service.d/30-omniroute-quota.conf`.
  LoadCredential reads `/etc/omniroute/dashboard-password`; inference key cannot
  read management quota API (403). No OAuth token copy or refresh in TokenGateway.
- Backup `/var/backups/tokengateway-omni-20261001/`; only quota service restarted.
  Live status/usage 200, anonymous 401, UI script parses, LiteLLM PID unchanged.
- Bun full-suite shared-process issue: DeepSeek/server tests import the same
  server.ts instance and yield port 0 errors. Run each test file separately,
  plus TEST_MANAGED_ANTHROPIC=1 server tests. TypeScript passes.
- User authorized publishing this phase to origin/main on 2026-10-01.
