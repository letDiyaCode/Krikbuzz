# Krikbuzz Live architecture

Part 01 design for the India AI Open Competition. See the [wire contracts](API.md) for exact competition fields and proposed extensions. All runtime behavior below is planned. The decisions under “Open decisions” need confirmation before the affected work begins.

## System and deployment

Run a modular monolith with one Node process initially. Express and ws share the HTTP server, application services and database access. This lets the simulator and HTTP commands use one write path. Strict TypeScript domain functions accept state and commands and return transitions without depending on Express, Prisma, sockets or Gemini.

```mermaid
flowchart LR
  V[Vercel · Next.js] -->|HTML and React assets| B[Mobile or desktop browser]
  subgraph R[Render · always-on Node service]
    H[Express HTTP] --> A[Application modules]
    S[Scheduler] --> E[Match engine]
    A -->|Admin command| E
    E --> P[Prisma repositories]
    A --> P
    W[ws subscriptions and replay] -->|Read history| P
    P -->|After commit| W
    J[Commentary worker] --> P
  end
  B -->|HTTPS| H
  B <-->|WSS| W
  P --> D[(Supabase PostgreSQL)]
  A -->|Moderation and grounded questions| G[Gemini]
  J --> G
  J -->|Saved commentary| W
```

Deploy frontend and backend separately. The browser connects directly to Render for HTTPS and WSS. Allow the deployed frontend origin in CORS and validate browser socket origins separately. Keep the database URL, JWT signing secret and Gemini key on Render. Only public API and socket origins belong in the browser bundle. Document names in .env.example during setup and keep local .env files out of Git.

Choose an always-on plan with WebSocket support and place the backend near the database. Use a bounded connection pool, apply migrations once before rollout and check database readiness before starting the simulator. On shutdown stop scheduling, finish active writes and close sockets so clients reconnect. A sleeping service cannot meet the continuous demo requirement. A single instance still has downtime risk during crashes or deployments.

## Frontend boundaries

Next.js renders the page shell and navigation. React client components own interactive state. Tailwind provides mobile-first layouts. Keep the live score and prediction deadline visible on narrow screens, with feed, rankings, chat and questions accessible by keyboard. Provide labeled controls, focus indicators, text status cues, polite announcements for score changes and an option to pause feed scrolling.

| Owner | Inputs and responsibilities |
| --- | --- |
| Auth forms and session | Submit signup/login, keep bearer token in memory, clear on expiry and prompt for login. Server authorizes every protected command. |
| Match dashboard | Load match summaries and link to the selected match. Show an empty state when none exist. |
| Match page store | Initialize score and cursor from the same snapshot. Keep one socket per active match, dispose it on navigation and merge events by identity. |
| Scoreboard and feed | Render authoritative totals, ordered deliveries and commentary keyed by sequence. Show commentary as pending until available. |
| Prediction panel and rankings | Use server target and deadline state, disable duplicate submissions and refetch standings after scoring. Show a closed-over response if server state advances. |
| Fan chat | Merge history and socket messages by ID, show pending submission, moderation rejection and retry timing. |
| Ask the Match | Send questions and display the answer, unavailable data or service failure separately. |

Use a shared HTTP client for validation errors, loading, empty results and retries of reads. During reconnect show the last score as stale. Back off with jitter, resume from the last contiguous applied sequence and refresh chat, standings and pending commentary. Never advance the ball cursor from another event type.

## Backend boundaries

| Owner | Responsibilities |
| --- | --- |
| HTTP adapters | Parse and validate inputs, authenticate, authorize, map errors, expose health and invoke services. |
| Authentication | Normalize email, hash with bcrypt, issue expiring JWTs, verify identity and enforce current roles. Public signup always creates a fan. |
| Match and innings | Read snapshots and history, manage teams, active cycle, innings transitions, target and result. |
| Match engine | Generate valid outcomes, apply scoring and batter changes, produce a new state and delivery record. |
| Predictions | Validate the upcoming target under lock, enforce uniqueness and settle completed overs once. |
| Leaderboard | Aggregate settled points for the selected cycle, order ties deterministically. |
| Chat | Enforce per-user limits across matches, request moderation, persist accepted messages and notify subscribers. |
| AI | Isolate Gemini calls, process commentary jobs, moderate chat and answer supported statistical queries. |
| Realtime engine | Track subscriptions, replay persisted events, order live delivery and bound slow-client buffers. |
| Repositories | Provide transactional writes and indexed reads. PostgreSQL holds authoritative history and recoverable snapshots. |

## Data model

Proposed logical ERD. A match is a stable public stream. A cycle identifies one contest within it. This separation keeps the public ID `demo` and its sequence valid across restarts and new contests.

```mermaid
erDiagram
  TEAM ||--o{ PLAYER : fields
  MATCH ||--o{ CYCLE : hosts
  TEAM ||--o{ CYCLE : home
  TEAM ||--o{ CYCLE : away
  CYCLE ||--o{ INNINGS : contains
  TEAM ||--o{ INNINGS : bats
  INNINGS ||--o{ DELIVERY : records
  MATCH ||--o{ DELIVERY : sequences
  PLAYER ||--o{ DELIVERY : strikes
  PLAYER ||--o{ DELIVERY : bowls
  DELIVERY ||--|| COMMENTARY_JOB : schedules
  ACCOUNT ||--o{ PREDICTION : submits
  INNINGS ||--o{ PREDICTION : targets
  ACCOUNT ||--o{ CHAT_MESSAGE : sends
  MATCH ||--o{ CHAT_MESSAGE : scopes
  ACCOUNT {
    string id PK
    string email UK
    string passwordHash
    string name
    string role
  }
  TEAM {
    string id PK
    string name
  }
  PLAYER {
    string id PK
    string teamId FK
    string name
  }
  MATCH {
    string id PK
    int lastSeq
    datetime nextDueAt
  }
  CYCLE {
    string id PK
    string matchId FK
    string homeTeamId FK
    string awayTeamId FK
    string status
    int oversLimit
  }
  INNINGS {
    string id PK
    string cycleId FK
    int number
    string battingTeamId FK
    int runs
    int wickets
    int legalBalls
    string strikerId FK
    string nonStrikerId FK
    string bowlerId FK
    string status
  }
  DELIVERY {
    string id PK
    string matchId FK
    string inningsId FK
    int seq
    int over
    string strikerId FK
    string nonStrikerId FK
    string bowlerId FK
    int batRuns
    int wides
    int noBalls
    int byes
    int legByes
    boolean legal
    string dismissal
    string dismissedPlayerId FK
    json scoreAfter
    string commentary
    datetime createdAt
  }
  COMMENTARY_JOB {
    string deliveryId PK, FK
    string status
    int attempts
    datetime retryAt
  }
  PREDICTION {
    string id PK
    string userId FK
    string inningsId FK
    int over
    string bucket
    int points
    string status
  }
  CHAT_MESSAGE {
    string id PK
    string matchId FK
    string userId FK
    string message
    datetime createdAt
  }
```

- Enforce unique delivery (matchId, seq), innings (cycleId, number) and prediction (userId, inningsId, over). Ensure delivery match ownership agrees with its innings through relational constraints. Allow one active cycle per match and one active innings per cycle.
- Index delivery (inningsId, over), prediction (inningsId, over, status), chat (matchId, createdAt, id) and pending jobs by retry time. Use the unique stream index for ordered range scans.
- Constrain counts to nonnegative integers and roles, buckets and settlement states to supported values. Pending and void predictions have null points. A settled miss has zero points.
- Preserve delivery facts and score after each ball for deterministic replay. Update commentary separately. Derive batting runs from batRuns by striker, total extras from components and rankings from settled predictions. Use a consistent database snapshot for multi-query reads.

## Match and prediction flow

```mermaid
sequenceDiagram
  participant T as Scheduler or admin
  participant E as Match service
  participant D as PostgreSQL
  participant W as WebSocket hub
  participant A as AI worker
  T->>E: Request a delivery
  E->>D: Begin and lock match row
  D-->>E: Current innings, lastSeq and due time
  E->>E: Check eligibility and compute transition
  E->>D: Save ball, score, sequence, settlements and job
  D-->>E: Commit
  E->>W: Notify committed sequence
  W-->>W: Drain ordered deliveries to subscribers
  A->>D: Claim pending commentary job
  A->>A: Request Gemini line from delivery facts
  A->>D: Save line and mark complete
  A->>W: Notify commentary by match and sequence
```

1. Schedule the demo independently of connected users. Target a two-second cadence to leave headroom under the three-second maximum gap. Persist nextDueAt and recheck it under the match lock to prevent competing schedulers advancing the same tick. Recover overdue work on startup and monitor actual commit gaps.
2. Serialize admin and automatic writes on the same row. Allocate lastSeq + 1 in the transaction so rollback consumes no sequence. On failure retry from persisted state. Never broadcast uncommitted results.
3. Before a delivery, the one-based over is floor(legalBalls / 6) + 1. Add bat runs and every extra exactly once. Wides and no-balls are illegal. Ordinary balls, standalone byes and leg-byes are legal. A no-ball with byes remains illegal. Restrict generated dismissals to valid combinations. Rotate strike using completed running runs, account for the dismissed player and switch ends after six legal balls.
4. Display completed overs and remainder separated by a dot. Run rate is 6 × runs / legalBalls, displayed as zero before the first legal ball. End an over only on a legal ball reaching a multiple of six. End innings on the configured limit, all out or a successful chase. Persist final score before advancing to the next innings or cycle.
5. Offer the next unstarted over while the current over is in progress. Before any attempt in an innings, offer over one. Serialize prediction acceptance on the same match lock, recheck cycle, innings, target and absence of a delivery for that over. Even an opening wide locks the over. A unique constraint rejects concurrent duplicates. Once the last over of the chase starts or the chase ends early, accept explicit next-cycle picks for innings 1, over 1. Store these picks against a pending innings. Rollover activates that same innings under the match lock on the first delivery attempt, keeping the previous standings separate.
6. On completion sum all over runs including extras. For ordered buckets 0–5, 6–10 and 11+, award 10 for an exact match, 3 for distance one and 0 for distance two. Settle pending rows only, in the delivery transaction. Proposed policy voids unfinished and unplayed overs. Notify clients to refresh standings after commit.

### Prediction bucket rules

Use the exact bucket strings below. Reject whitespace, alternate spellings and Prisma enum names. Classify a nonnegative safe integer representing the sum of `Ball.totalRuns` across every attempt, including wides and no-balls. For example, nine bat runs, one wide and one leg-bye total 11, so the actual bucket is `11+`.

| Prediction | Actual 0–5 runs | Actual 6–10 runs | Actual 11 or more |
| --- | ---: | ---: | ---: |
| `0-5` | 10 | 3 | 0 |
| `6-10` | 3 | 10 | 3 |
| `11+` | 0 | 3 | 10 |

Five and ten are inclusive upper bounds. Six and eleven start the next bucket. Exact matches earn 10 points, adjacent buckets earn 3 and opposite extremes earn 0.

## Replay and live handoff

```mermaid
sequenceDiagram
  participant C as Browser
  participant H as Hub
  participant D as PostgreSQL
  C->>H: Subscribe with last applied sequence S
  H->>H: Register buffering subscriber
  H->>D: Read committed high-water mark H
  H->>D: Read S < seq <= H in ascending batches
  D-->>H: Historical deliveries
  H-->>C: Replay ordered balls
  H->>H: Drop overlap, drain contiguous buffer, switch to live
  H-->>C: Next committed ball
```

Register before reading the high-water mark. Use one serialized send queue per subscriber and perform the final buffer check and mode change without yielding. Suppress sequences already queued. On a gap, fetch the missing range before sending later balls. With Redis enabled, a batched database check every two seconds repairs a lost post-commit notification even without a later ball. On process loss reconnect from client state.

Bound socket buffered bytes and replay memory. Disconnect slow consumers for cursor-based recovery. The browser ignores duplicates and requests recovery on gaps. This gives ordered, once-applied state despite transport retries. For first load use a current snapshot with its own sequence and recent feed to avoid replaying the entire demo. The mandatory history API still returns every requested later ball.

### Multi-instance broadcasting and reliability checks

Set the same server-only `REDIS_URL` and PostgreSQL database on every backend. Use a private Redis service dedicated to the environment and TLS (`rediss://`) in production. Leave the URL empty for single-instance operation. Set `SIMULATOR_ENABLED=true` on exactly one instance and `false` on every replica. Keep chat writes on one instance while rate limits are process-local.

After commit, the writer broadcasts locally and publishes to `krikbuzz:v1:match:<id>`. Each backend uses separate publisher and subscriber connections. It subscribes while it has local viewers, ignores its own origin and forwards validated remote events only to local subscribers. Per-socket sequence checks suppress overlap with PostgreSQL replay. Redis Pub/Sub has no durable queue. Reconciliation runs during an outage and on subscriber recovery. Chat and commentary have no ball cursor and use HTTP refresh on client reconnection.

Run `npm run test:cluster` from `backend` with `TEST_DATABASE_URL` pointing to a migrated test database and Redis 7 available as `redis-server` on PATH (or set `REDIS_SERVER` to the executable path). The suite starts two backend processes and a private loopback Redis server with persistence disabled. It overrides `REDIS_URL` for the test and only stops its own broker. It checks Redis forwarding separately from database catch-up, compares client deliveries to persisted rows and exercises blocked replay, duplicate publication, concurrent writes, backpressure and broker restart. Run `npm run test:realtime` with an empty `REDIS_URL` to check the single-instance path.

## Installation and offline scorecards

The Next.js manifest starts the standalone app at `/`. Serve the frontend at the origin root over HTTPS or localhost. The app offers an install button when the browser sends `beforeinstallprompt`. Browsers with their own install menu can use the manifest directly. Installation and offline access do not require login or notification permission.

The service worker precaches only the offline page, app icons and manifest. Bump the shell version in `frontend/public/sw.js` when those assets change. Activation removes obsolete Krikbuzz shell caches and preserves other caches. Dashboard, live list, leaderboard and match page navigations try the network first. Network failure opens the standalone saved-scorecard view. The worker does not cache API responses, POST requests, authenticated requests or rendered application pages.

Successful public match listings and contiguous delivery events update up to 32 recent scorecards in browser local storage under `krikbuzz:scorecards:v1`. Each entry contains the match ID and title, cycle, delivery sequence, over limit, team names, innings totals and local save time. A lower sequence cannot replace a newer stored score. No login data, commentary, predictions, subscriptions or chat are saved here. These public scores remain on the device across sign-out. Clearing site data removes them.

Offline views show the saved time and a stale-score warning. A match without a saved score shows an empty state. When connectivity returns, the fallback reopens the requested page, the dashboard refreshes and a disconnected match resumes from its existing cursor. Browser storage restrictions or eviction can limit offline availability.

Run `npm test` from `frontend` to build and test the production app. The offline suite checks Chrome installability in a temporary regular profile, cache cleanup, saved public fields, offline navigation and refresh after reconnect.

## Wicket push notifications

Apply migration `20261227000003_wicket_alerts`. From `backend`, generate one persistent key pair with `npx web-push generate-vapid-keys`. Configure `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and a contact such as `VAPID_SUBJECT=mailto:admin@example.org` in the backend environment on every instance. Keep the private key out of frontend settings and version control. Leave all three empty to disable push. Serve the frontend over HTTPS or localhost. The root service worker at `/sw.js` handles both wicket notifications and offline navigation.

Signed-in fans opt in for a specific match on a specific browser. Alerts continue across match cycles and sign-out until disabled. A device belongs to one account. Disabling the final match removes the stored endpoint and asks the browser to unsubscribe. Endpoint and encryption data are private. Only approved browser push hosts are accepted.

Every second, a separate worker looks for committed wickets newer than the subscription cursor within the last two minutes. A conditional cursor advance claims each delivery once across replicas. A crash or failed send after the claim can lose that alert. Ambiguous failures are not retried. HTTP 404 and 410 from the push service remove the device and its watches. The service worker groups notifications by match and sequence and opens the corresponding local match page.

Run `npm run test:push` in `backend` with an isolated, migrated `TEST_DATABASE_URL`. The suite generates ephemeral VAPID keys, constructs encrypted requests and simulates provider responses. The frontend Playwright suite tests permission handling and dispatches synthetic events in the registered service worker. Verify live push separately with a real subscription and deployed keys.

## Innings summaries

Apply the `20261227000002_innings_summary` migration before deploying the backend. Each newly completed innings creates one summary row in the final delivery transaction. The innings ID is its primary key. Earlier completed innings are not backfilled.

A background worker claims a due row with a 30-second lease and attempt counter. It checks delivery order and totals against the completed innings, then computes the highest individual score, largest partnership including extras and leading bowling performance. Run-outs do not count as bowler wickets. The worker asks Gemini for a structured choice of verified sentences and validates each sentence locally. Missing or inconsistent source data marks the recap unavailable.

Failed model calls retry after five and ten seconds. After three failures, or immediately without `GEMINI_API_KEY`, the worker stores labelled scorecard highlights. The lease allows recovery after a crash. A provider request may repeat after lease expiry, but a stale worker cannot overwrite the new attempt. The match page refreshes pending results independently of the ball stream.

## Chat and AI flows

Configure `GEMINI_API_KEY` only on the backend. Set `GEMINI_MODEL` to override the default `gemini-3.1-flash-lite`. Restart after changing configuration. The REST client limits concurrency to eight calls and times out requests after eight seconds.

Chat requests a structured verdict from Gemini and validates it before storing or broadcasting any message. It retries a transient HTTP 500, 502, 503 or 504 once within the original deadline. A Gemini 429 pauses requests to the affected model in that server process for the retry interval (default 60 seconds). Chat remains blocked without approval and reports when to retry. Stored commentary jobs remain queued. Set `GEMINI_MODERATION_MODEL` to select a separate available chat model when the default model is overloaded. Filter backend logs for `Chat moderation failed` to distinguish quota, model access, timeout and invalid responses without logging credentials or message bodies.

Every new delivery creates a commentary job in its transaction. Each process caches up to 128 validated lines by match and exact delivery outcome to reduce quota usage. The worker prioritizes up to two pending deliveries from the last 30 seconds per poll. Every ten seconds it also takes the oldest remaining due job so retries continue during live play. Each claim has a 30-second lease. A failed request retries after five seconds with exponential backoff capped at one hour. Without credentials jobs stay pending and the worker remains paused. Deliveries from before job creation was introduced have no automatic backfill.

Signed-in fans can select **Speak question** in Ask AI to start a single English recognition session (`en-IN`). The browser controls microphone permission and may process audio through its own service. Krikbuzz does not record or upload microphone audio. Only a final transcript of 1–500 characters replaces the draft. The fan can edit it before explicitly submitting through the existing authenticated question endpoint. Denial, recognition failure and cancellation preserve the typed draft.

**Read answer aloud** uses browser speech synthesis on the displayed server answer. Live commentary yields during dictation and playback, then resumes with the next delivery. Leaving the panel or hiding the page stops voice activity. Typed questions and text answers work independently of browser speech support.

Ask the Match parses supported English questions locally. PostgreSQL supplies facts from a repeatable-read transaction. Gemini selects among verified sentences and the server returns the first sentence if the service is unavailable or the choice is invalid. The backend does not forward raw questions to Gemini. Moderation sends message text to Gemini and requires explicit approval before storage.


```mermaid
flowchart TD
  C[Chat request] --> L[Authenticate, validate and rate limit]
  L --> M[Gemini moderation]
  M -->|Abusive| X[HTTP 422]
  M -->|Unavailable| U[HTTP 503]
  M -->|Accepted| P[Persist message]
  P --> W[Broadcast to match]
  Q[Authenticated question] --> I[Identify supported statistic and player]
  I --> D[Read verified facts at one sequence]
  D -->|Missing or ambiguous| N[Answer unavailable]
  D -->|Available| G[Gemini selects phrasing and fact references]
  G --> V[Validate references and render verified answer]
```

- Trim surrounding whitespace and reject empty or non-string messages. Allow up to 500 Unicode code points after trimming. Reject longer messages without truncation.
- The in-memory limiter shares each user’s allowance across matches. On each attempt it removes users whose last accepted attempt was at least ten seconds ago. At 50,000 active users it rejects new users with 503 until space opens, preserving existing quotas.
- Count chat attempts in a sliding ten-second window per authenticated user before moderation. Allow five, then return 429. A single-process limiter resets on restart. Use shared storage if durable enforcement or multiple replicas are required. Never store or emit unapproved message text.
- Claim commentary jobs with expiring leases, limit concurrent requests, time out failures and reschedule with backoff. Keep failed work recoverable and alert on queue age. One line per delivery uses only that delivery. At a two-second cadence budget for 43,200 lines per day plus chat and questions. Verify Gemini capacity before deployment.
- Support allowlisted queries for top scorers, individual totals, wickets and run rate. Treat questions as untrusted input. Never execute generated SQL. Restrict output to approved templates and verified fact references, including player identity, innings and units. Reject unsupported claims and use a deterministic verified sentence if generation fails. Explicitly report unavailable facts.

## Verification plan

| Scope | Acceptance evidence to collect |
| --- | --- |
| Domain | Seeded delivery sequences including mixed extras, opening illegal balls, wickets, strike changes, chase and innings rollover. Rebuild scores from history. |
| HTTP and persistence | Supertest checks required shapes, role denial, invalid inputs, duplicate requests, rollback and restart recovery against a test PostgreSQL database. |
| Realtime | Inject writes during replay and handoff, lose notifications and reconnect repeatedly. Compare each applied sequence list to database history. |
| Production load | Connect 50 clients on the deployed link. Measure commit-to-receipt with synchronized clocks and record maximum latency per ball across clients. Require every live receipt within one second and every demo gap at most three seconds. |
| Predictions | Race submissions against first attempts, check all nine bucket combinations and retry settlement without double awards. |
| AI and chat | Simulate quota errors, timeouts, abusive input, sixth attempt, missing statistics and invented facts. Check persistence and broadcast behavior. |
| UI | Test mobile widths, keyboard and screen-reader navigation, slow network, empty history, reconnect and error recovery. |

### Running AI and chat integration tests

From `backend`, set `TEST_DATABASE_URL` to a migrated PostgreSQL test database and run `npm run test:ai`. The suite uses local HTTP and WebSocket listeners, temporary match fixtures and a fake Gemini key. It intercepts outbound Gemini calls to simulate approvals, provider failures, invalid output and delayed responses. It does not verify live model quality or credentials.

### Running the combined bonus feature test

Run `npm run test:bonus` from `backend` after installing dependencies in both applications. Set `TEST_DATABASE_URL` to an isolated, migrated PostgreSQL test database with no existing alert subscriptions. Use Redis 7 on PATH or set `REDIS_SERVER` to its binary. Install Playwright Chromium or set `PLAYWRIGHT_CHANNEL=chrome` for local Chrome. Test servers use temporary loopback ports. The test builds Next.js using the local API origin, so run it separately from the frontend build and rebuild for the deployment origin before releasing.

One process writes a scripted over through the real engine. Another serves HTTP and WebSocket traffic to Chrome. The test checks that a wicket on the closing ball reaches the page via Redis, settles a fan's prediction, produces one three-part recap and sends one encrypted push request to a simulated provider. It feeds the payload to the registered service worker, verifies the spoken answer against the score, removes the subscription and reloads offline. A delivery during the outage must appear after reconnect. A fresh login and typed question verify that the new innings is active.

The scenario substitutes browser speech and permission APIs, push transport and Gemini responses. It invokes the production worker functions directly for deterministic scheduling. Run `npm run test:cluster`, `npm run test:push`, `npm run test:ai` and the frontend `npm test` suite for outage recovery, invalid subscriptions, provider failures, installability, unsupported devices and permission denial.

## Open decisions

- Confirm format and cycle policy. Proposed T20 cycles retain the demo sequence and chat, reset cycle standings and void incomplete overs.
- Confirm unspecified evaluator fields, public read access, over numbering, admin simulation semantics and optional cycle identifiers in the [API specification](API.md). Without a cycle identifier a stale prediction can match the same innings and over in a later cycle.
- Verify always-on hosting, connection budgets, Gemini quota, history growth and live latency. Do not truncate required replay history. Confirm admin provisioning through a secure seed.
- Redis Pub/Sub is optional at runtime. When `REDIS_URL` is configured, set only `krikbuzz:v1:match:<matchId>` subscriptions for matches with active viewers and publish committed ball, chat and commentary events to the corresponding channel.
- PostgreSQL is always the source of truth. Redis is not a durable queue: every Redis-enabled instance reconciles active match sequences against PostgreSQL every two seconds, and clients replay missed rows over the existing WebSocket sequence mechanism. Redis outages must not prevent local broadcasts or database-backed replay.
- Run exactly one demo simulator with `SIMULATOR_ENABLED=true`; set it to `false` on every replica. All replicas share PostgreSQL and the same `REDIS_URL`.
- The chat rate limiter is currently process-local. Until distributed rate limiting is implemented, constrain chat traffic to one backend instance or accept that replicas can independently grant the per-user quota. Redis should not be used as a shared chat write store in the current implementation.
