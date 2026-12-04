# Gemini conversational assistant — private demo, not deployed

Status (2026-12-03): local implementation with mocked provider tests. No live Gemini content-generation request, Cloudflare deployment, or real model quality evaluation has been performed. A read-only authenticated model metadata lookup succeeded. The checked-in frontend endpoint is blank, the gateway is disabled, and quota settings are zero. Database PR #1 is separate and unchanged.

## Provider and $0 feasibility

Selected: `gemini-3.5-flash-lite`, configured with `GEMINI_MODEL`. The official [model page](https://aistudio.google.com/docs/models/gemini-3.5-flash-lite) lists it as stable and supporting native function calling. The [Standard pricing table](https://aistudio.google.com/docs/pricing#gemini-3.5-flash-lite) lists free input and output on the Free Tier. This implementation uses the official Gemini REST API, not Vertex AI, a proxy provider, or a simulated intent router. Only this reviewed model ID is allowlisted; other IDs fail closed pending a fresh free-tier review. There is no automatic model fallback, retry, paid tier, grounding, caching service, or search API.

[Google rate limits](https://aistudio.google.com/docs/rate-limits) are project-wide, not per key, and daily request quotas reset at Pacific midnight. Current documentation directs users to AI Studio for their actual model/project limits; this repository does not invent a universal RPM/TPM/RPD allowance. An operator must verify all three and leave billing unlinked. The [billing guide](https://aistudio.google.com/docs/billing) says new accounts start Free; upgrading requires linking billing. Free quota failure is not a reason to activate billing. Other applications sharing that project can still consume its quota. A config confirmation flag cannot prove account billing status: operator account review is required before any real request.

[Workers Free limits](https://developers.cloudflare.com/workers/platform/limits/) include 100,000 requests/day and 10 ms CPU per Worker invocation. [SQLite-backed Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) are available on Free: 100,000 requests/day and 13,000 GB-s/day; exceeding a free limit fails operations instead of generating paid overage. Limits reset at UTC midnight. The Worker does admission checks; the Durable Object performs catalog/tool work and atomic budget accounting. Local execution compatibility has been tested with Wrangler 4.171.0/workerd 1.20261201.1. Production CPU and memory limits remain unmeasured. The `fetch_redirect_error` compatibility flag is required for the gateway’s fail-closed redirect handling. Use only an account on Workers Free, never upgrade or activate paid add-ons. This is a feasible small-demo design, not a verified public deployment.

## Terms and deployment blocker

[Google's current terms](https://aistudio.google.com/docs/terms) require adult use and prohibit API clients likely to be accessed by under-18s. Clients made available in the EEA, Switzerland or UK require paid services. Free-service prompts/responses may be used to improve products and reviewed by humans; do not submit sensitive, personal or confidential data.

The general student-facing Bulletin cannot simply enable this for everyone under the $0 constraint. Keep this invitation-only local demo for eligible adult US testers. A checkbox alone does not establish compliance for a public site. Before remote rollout, maintainers must resolve age/audience eligibility, regional access, privacy disclosure and abuse controls; approval and actual free-account verification are required. The gateway enforces a shared private demo token and US Cloudflare country metadata, with a loopback-only local exception. No public deployment is authorized or represented as ready.

## Architecture

Browser conversation → private gateway POST `/chat` → global Durable Object budget → Gemini native functionCall → validated deterministic tool → native functionResponse → Gemini final `respond_to_user` → verified IDs → browser catalog cards.

The gateway reads only `https://kpi-driven-team.github.io/kpi-driven/data/events.json`. It does not query Neon or receive database credentials. It works with the same JSON contract whether published from JSON ingestion or future database export. No database schema changes are needed. IndexedDB still stores preferences, bookmarks and event cache. Conversations and the private access code are memory-only; only aggregate quota counters persist server-side. The dev adapter stores counters in ignored `gateway/.local/`, while Cloudflare uses one global SQLite-backed Durable Object with storage transactions. These are gateway quota counters, not new application database tables.

`agent.js` sends `tools.functionDeclarations` and `toolConfig.functionCallingConfig.mode=ANY` to the [official generateContent endpoint](https://aistudio.google.com/api-reference/generate-content/generate-content). Native model content parts, including thought signatures, are preserved for subsequent tool responses. Plain-text JSON pretending to be a tool call is rejected. Gemini selects tools/arguments and generates the final prose. No natural-language keyword classifier routes production requests.

| Tool | Deterministic behavior |
| --- | --- |
| search_events | New complete structured constraints, real catalog lookup |
| recommend_events | Existing `js/engine.js:rankEvents`, optional previously shown ID exclusion |
| filter_events | Patch prior constraints, explicit clearing supported |
| get_event_details | Verified ID or one-based last displayed position |
| get_user_preferences | Only topic labels/frequency the user explicitly shares |
| propose_preference_update | Returns a proposal; only a separate browser confirmation saves it |
| respond_to_user | Final model-generated text and IDs retrieved this turn, no invented card metadata |

Filters support the seven existing topics, topic exclusions, inclusive Berkeley dates, time windows, free food and location. Topics OR-match; other constraints intersect. Staff/graduate restrictions and expiry use the existing engine. No arbitrary SQL, shell, filesystem, web-fetch tool, or user/model supplied URL exists. The catalog is untrusted descriptive data. Prompt instructions constrain its use; this does not prove immunity to prompt injection or hallucinated prose. Cards are mechanically grounded, prose judgments remain model output and require live evaluation.

Bounds: 16 KB incoming JSON, 700-character current message, eight history entries, five cards, four model rounds/eight tool calls, 32 KB model request, 64 KB model response, 1,024 output tokens. Invalid arguments produce a bounded native tool error; the model may correct them within the same limits. Each attempted model request reserves the persistent budget first, including failed requests. Global rate is at most three calls per rolling minute and 80% of configured project RPM/TPM; daily cap is at most twelve calls and 80% of configured RPD, resetting Pacific midnight. One conversation turn usually consumes at least two calls. Small quotas can reject a turn partway through; no filters are relaxed and no fabricated response is substituted.

CORS is an origin allowlist, not authentication. The private access token is additional admission control. It is not a user account or suitable public identity system. A leaked token can exhaust the tiny demo budget. Rotate manually if compromised. No raw messages, credentials, provider error bodies, or event payloads are logged by application code. Keep platform observability disabled and do not capture request headers/bodies in debugging tools.

## Local mocked demo (no API key)

Requires a recent Node version with built-in fetch and Web Crypto (Node 22+).

```sh
cd /Users/jianfuzhao/Desktop/kpi-driven
npm test
PORT=8095 node gateway/dev.mjs --mock
```

Open `http://localhost:8095`. The mock server overrides only the served public endpoint configuration; no source config changes. Open Ask the Bulletin, check the demo consent checkbox, enter any dummy test access code, and send a message. This is explicitly a fixed test transport: it executes real recommendation tools but does not interpret messages or call Gemini. Every assistant result is marked **TEST TRANSPORT — no live Gemini request**. It must never be presented as LLM quality evidence. Ctrl-C stops the server. Use a different port for the real demo to avoid a service worker caching test configuration.

## Secure real-key setup — manual checkpoint

STOP before this step until an eligible operator is ready. Never paste a Gemini API key into chat, commit it, put it in browser JavaScript, or add it to a public URL.

1. In [Google AI Studio](https://aistudio.google.com/api-keys), select a dedicated project that remains on the Gemini API Free tier. Do not link Cloud Billing, add payment details, activate a paid trial, or upgrade. Creating a key/project is a manual operator action; none has been performed here. Verify the selected model is available to that project and record its current RPM, TPM and RPD from [active limits](https://aistudio.google.com/rate-limit). If free access is unavailable, stop.
2. Locally run the following commands; they contain no key:

   ```sh
   cd /Users/jianfuzhao/Desktop/kpi-driven
   cp gateway/.dev.vars.example gateway/.dev.vars
   chmod 600 gateway/.dev.vars
   git check-ignore gateway/.dev.vars
   ```

3. Open `gateway/.dev.vars` in a local editor. Set `GEMINI_API_KEY` there only. Generate a separate random private demo access code with `openssl rand -hex 32` and save it as `DEMO_ACCESS_TOKEN`. This code is not the Gemini key; only the demo code is entered in the browser. Set `GEMINI_MODEL=gemini-3.5-flash-lite`, `DEMO_ENABLED=true`, `FREE_TIER_CONFIRMED=true`, and replace the three zero quota values with the limits actually verified in AI Studio. Keep `LOCAL_DEVELOPMENT=true`. Do not copy `.env` or `.env.ci` into this gateway.
4. For the real local demo only, change `js/chat-config.js` to `export const CHAT_ENDPOINT = 'http://localhost:8080/chat';` (public URL only, no credentials). Keep the shipped default blank unless rollout is separately approved. Run `node gateway/dev.mjs` and open `http://localhost:8080`. The server binds to loopback, reads ignored local variables, persists the budget, and uses the official published catalog. Do not run the mock server for a live test.
5. An eligible adult tester checks the privacy/eligibility consent, optionally shares saved topics, enters the private demo code, and asks a generic campus-event question. No real Gemini request has been made by this implementation session. Report only sanitized status/tool success and manual answer quality; do not share keys or raw private prompts. Stop on unavailable/quota errors. Restore the public endpoint to blank after testing.

No Wrangler install is needed for the Node-only local demo. `wrangler.toml` is a deployment template, not a provisioning script. Before any future separately approved Cloudflare deployment, verify Free plan, test the exact Workers runtime locally, keep `LOCAL_DEVELOPMENT` unset, set exact HTTPS allowed origins, store `GEMINI_API_KEY` and `DEMO_ACCESS_TOKEN` using [Cloudflare secrets](https://developers.cloudflare.com/workers/configuration/secrets/), and use the declared SQLite Durable Object migration. Do not put secrets under `[vars]`. Do not run deploy commands without approval. Existing Pages workflows intentionally do not deploy this gateway.

## Verification, troubleshooting and limits

`npm test` runs all Node tests plus offline Python regressions. `tests/chat.test.js` mocks native Gemini responses and covers the native loop/signatures, filters, follow-ups, proposals, fabricated IDs, malformed tools, prompt-injection-shaped descriptions, loop bounds, quotas, provider errors, origins/auth and disabled config. It does not verify Google's live schema acceptance or model intelligence. The Node dev storage adapter is not a substitute for real Durable Object runtime verification.

- `demo_not_configured`: endpoint disabled, missing key/token, Free confirmation absent or model unapproved.
- `quota_not_configured`: missing/zero/invalid project quota or durable storage unavailable. Do not bypass this check.
- `demo_budget_exhausted`: rolling minute or daily local cap reached. Wait; do not reset production counters to evade limits.
- `provider_quota_exhausted`: Google rejected quota; another app may be consuming the project allowance. No paid fallback.
- `catalog_unavailable`: fixed published JSON failed to fetch or validate. No empty/fabricated catalog fallback.
- Browser `AI unavailable`: safe board remains usable with its existing cached catalog. No offline LLM exists.
- A response references an ID absent/expired in the browser's catalog: reject it; refresh the board instead of inventing facts.

Conversation state is bounded and sent by the browser, not signed or authoritative. It controls only that caller's catalog search, never permissions. Date constraints are limited to 90 days, daytime windows cannot wrap midnight, there is no arbitrary full-text search tool, and only five results are shown. Audience classification and free-food detection inherit existing source/tag limitations. Preferences require explicit confirmation; no newsletter redesign, authentication, cross-device sync or database writes were added.

Proposed commit: `feat(chat): add private Gemini native-tool event assistant`

Proposed PR: `Add a Gemini conversational event assistant with a disabled private gateway`

PR scope: separate branch from canonical main; preserve database PR #1. Include gateway sources/config example, frontend chat modules/hooks/styles/service-worker entries, mocked tests and this documentation. Exclude `.dev.vars`, `.env*`, `.venv`, `.local`, `.wrangler`, generated feeds/screenshots and all credentials. Rollback: restore blank `CHAT_ENDPOINT` and disabled gateway settings; the board, recommender and newsletter continue independently. No commit, push, PR submission or deployment has been authorized for this feature.

## Local Workers verification checkpoint (2026-12-03)

An authenticated model metadata GET returned HTTP 200 for `models/gemini-3.5-flash-lite` with `generateContent` support. This confirms key/model access, not project billing status or successful native function calling. Live generation was blocked because all three configured project quotas remained zero. No generated tokens or live tool calls were recorded.

Actual local Wrangler/workerd checks passed for missing/wrong authentication (401), denied origin (403), invalid JSON/unknown fields/missing consent (400), oversized request (413), and zero quota (503 `quota_not_configured`). Runtime testing found and fixed the missing `fetch_redirect_error` compatibility flag. An isolated actual-workerd SQLite Durable Object test used synthetic provider failures: five concurrent requests produced one reserved provider attempt and four budget rejections; the cap survived a runtime restart. These synthetic failures are not live Gemini evidence. Regression tests passed: 44 JavaScript and 11 Python.

Before live conversation verification, the operator must replace zero quota settings in ignored `.dev.vars` with the actual model/project Free RPM, TPM and RPD shown in AI Studio, leaving billing unlinked. Do not guess limits or disable budget enforcement. The requested four-turn live conversation, model-selected arguments, catalog grounding and actual token usage remain unverified. No remote provisioning or deployment occurred.

## Review readiness and reproducible offline runtime checks

Live Gemini generation is explicitly deferred at the user's request. The native API request/tool loop is implemented and tested with synthetic provider responses; its actual acceptance by Gemini, independent semantic tool selection, answer quality, the requested four-turn live conversation and token usage remain **unverified**. This is ready for review as a disabled implementation, not ready for AI activation or public deployment. Keep checked-in `CHAT_ENDPOINT` blank, `DEMO_ENABLED=false`, `FREE_TIER_CONFIRMED=false` and all three quota values zero. Do not disable budget enforcement to make a test pass. Ignored local credentials are never part of the PR.

The optional runtime test does not read `.dev.vars`, never contacts Gemini or the network, uses synthetic credentials/provider failures, and creates disposable isolated local SQLite storage. Install the reviewed tooling separately from repository dependencies:

```sh
npm install --prefix /tmp/bulletin-worker-tools --save-exact wrangler@4.171.0 --no-audit --no-fund
node gateway/verify-runtime.mjs --tooling /tmp/bulletin-worker-tools
```

This runs actual local workerd through Miniflare. It checks the disabled gateway, authentication/origins, malformed/oversized requests, zero quotas, concurrent budget reservations, persistence across runtime restart, and sanitized provider 503/429 responses. All provider failures in this suite are synthetic; they are not live integration evidence. `npm test` remains dependency-free and separate from this optional tooling. No Cloudflare account/login or remote resource is required.

For PR review, include this test command and the known live-verification gap. After review, any future activation still requires verified unbilled project quotas, an explicitly authorized live test, age/region/privacy review, and separately authorized deployment. The existing database PR #1 is independent; do not add this contribution to that branch.
