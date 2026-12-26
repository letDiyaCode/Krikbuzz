# Krikbuzz Live — System Architecture

This document describes the system boundaries, data ownership, request flows, realtime delivery guarantees, AI integration, security model and deployment topology for Krikbuzz Live.

> **Accuracy note:** This document is based on the project's engineering context and documented API contracts. It is not a substitute for inspecting the current source code. Exact module paths, database model names, optional integrations and test coverage should be verified against the deployed commit. A documented requirement is not automatically proof that it is implemented or production-tested.

## 1. Architectural goals

Krikbuzz Live is designed as a real-time cricket match centre with:
- A responsive web client.
- A modular backend that owns domain logic and API contracts.
- Durable match state in PostgreSQL.
- Low-latency updates over WebSockets.
- Redis Pub/Sub for cross-instance event distribution.
- AI features that enrich the fan experience without blocking scoring.
- Secure authentication, authorization and chat moderation.
- Recovery after client, Redis or backend-instance interruptions.

## 2. High-level system context

```mermaid
flowchart TB
    Fan[Fan / Browser]
    Admin[Administrator]
    subgraph Frontend["Frontend — Next.js / React"]
      UI[Match Centre UI]
      ClientAPI[HTTP API client]
      WSClient[WebSocket client]
      PWA[PWA / Offline Scorecard]
      Voice[Speech Input / Text-to-Speech]
    end
    subgraph Backend["Backend — Node.js / Express / TypeScript"]
      API[REST API]
      Auth[Authentication & Authorization]
      Match[Match Engine]
      Realtime[WebSocket / Connection Manager]
      Chat[Chat & Moderation]
      AI[AI Services]
      Notify[Notification Service]
    end
    DB[(PostgreSQL)]
    Redis[(Redis Pub/Sub)]
    Gemini[Google Gemini API]
    Push[Browser Push Service]

    Fan --> UI
    Admin --> UI
    UI --> ClientAPI
    UI --> WSClient
    UI --> PWA
    UI --> Voice
    ClientAPI --> API
    WSClient <-->|WebSocket| Realtime
    API --> Auth
    API --> Match
    API --> Chat
    API --> AI
    Match --> DB
    Auth --> DB
    Chat --> DB
    AI --> DB
    AI <--> Gemini
    Match --> Realtime
    Realtime <--> Redis
    Realtime --> DB
    Match --> Notify
    Notify --> DB
    Notify --> Push
```

The frontend and backend are deployed independently. The backend is a modular monolith: domain capabilities are separated into modules, while sharing one application process and deployment unit.

## 3. Component responsibilities

### 3.1 Frontend

**Technology:** Next.js, React, TypeScript and Tailwind CSS.

Responsibilities:
- Render match lists, scoreboards, delivery timelines and statistics.
- Authenticate users and attach Bearer tokens to protected API requests.
- Connect to the match WebSocket and process ordered delivery events.
- Reconcile missed deliveries after reconnecting.
- Provide prediction, leaderboard and chat experiences.
- Display AI commentary, Ask the Match answers and innings summaries.
- Support speech input and text-to-speech where the browser permits.
- Offer installable PWA behaviour and a clearly marked cached scorecard when offline.

The frontend is a presentation and interaction layer. It must not be trusted to enforce authorization, moderation, quota limits or scoring correctness.

### 3.2 Backend API

**Technology:** Node.js, Express and TypeScript.

Responsibilities:
- Expose the HTTP API contracts.
- Validate request parameters and payloads.
- Authenticate users and enforce roles.
- Coordinate match, prediction, leaderboard, chat, AI and notification modules.
- Apply centralized error handling and safe logging.
- Keep external provider credentials on the server.

### 3.3 Match engine

The match engine owns cricket-domain calculations and simulation.

It must correctly distinguish:
- Legal deliveries from wides and no-balls.
- Batter runs from byes, leg-byes and other extras.
- Runs charged to the bowler from runs not charged to the bowler.
- Wickets and their effect on the innings.
- Delivery sequence and idempotency.

The simulator's demo match uses the match identifier `demo`. The target behaviour is a continuously updating match with a delivery at least every three seconds.

### 3.4 PostgreSQL

PostgreSQL is the durable source of truth for persistent application state, including match and delivery records and other persisted domain data.

Key rule: **a delivery must be committed to PostgreSQL before it is broadcast to WebSocket clients.**

This ordering ensures that a client can recover a delivery even if a transient broadcast path fails.

### 3.5 Redis Pub/Sub

Redis distributes realtime match events among backend instances.

Redis is not:
- The primary database.
- A durable event log.
- The only source for reconnect replay.

If Redis is unavailable, local delivery should continue where possible. Persisted events must remain recoverable from PostgreSQL. Reconciliation/replay after Redis recovery is part of the reliability design.

### 3.6 AI services

Google Gemini supports:
- Ball-by-ball AI commentary.
- Chat moderation decisions.
- Ask the Match responses.
- Innings summaries and highlights.

AI work should be asynchronous or otherwise isolated from the critical match-delivery path. Responses must be validated and grounded in persisted match data. The system must handle timeouts, invalid responses, provider errors and quota exhaustion.

### 3.7 Notifications and PWA

The notification service handles browser push subscriptions and wicket-triggered notifications. Notifications should be deduplicated by delivery identity, respect user preferences and never interrupt the match pipeline.

The PWA layer supports installability and access to the latest previously fetched scorecard while offline. Cached data must be visibly marked stale; private user data and authentication tokens must not be indiscriminately cached.

## 4. Realtime delivery architecture

### 4.1 Normal delivery flow

```mermaid
sequenceDiagram
    participant Engine as Match Engine
    participant DB as PostgreSQL
    participant Bus as Redis Pub/Sub
    participant A as Backend Instance A
    participant B as Backend Instance B
    participant C1 as Client on A
    participant C2 as Client on B

    Engine->>DB: Persist delivery with seq N
    DB-->>Engine: Commit successful
    Engine->>A: Publish local match event
    A->>C1: WebSocket event (seq N)
    A->>Bus: Publish match event
    Bus-->>B: Deliver published event
    B->>C2: WebSocket event (seq N)
```

The publisher must not announce a delivery before its database transaction succeeds. Each event carries a monotonically increasing integer `seq` within the match stream.

### 4.2 Reconnect and replay

```mermaid
sequenceDiagram
    participant Client
    participant WS as WebSocket Server
    participant DB as PostgreSQL

    Client->>WS: Connect /ws?matchId=M&since=120
    WS->>DB: Read persisted deliveries after seq 120
    DB-->>WS: Ordered deliveries 121...N
    WS-->>Client: Replay 121...N
    Note over Client,WS: Continue with new live events
```

The client sends its last successfully processed sequence number in `since`. The server replays later persisted deliveries in ascending order and then continues live delivery. The implementation must coordinate replay and live subscription so that events are neither lost nor duplicated at the handoff.

### 4.3 Redis outage and recovery

Redis Pub/Sub does not retain messages for disconnected subscribers. Therefore:
1. Persist each delivery in PostgreSQL first.
2. Continue local WebSocket delivery where possible during a Redis outage.
3. Re-establish Redis connections with bounded retry/backoff.
4. Reconcile persisted deliveries after reconnect so other instances can catch up.
5. Use sequence numbers and client-side deduplication/replay to protect ordering and avoid duplicate application.

Do not describe Redis Pub/Sub itself as providing exactly-once or durable delivery. The durable recovery mechanism is the database-backed replay/reconciliation path.

## 5. Authentication and authorization

The documented authentication design uses:
- Password hashing with bcrypt.
- JWT bearer tokens.
- `FAN` and `ADMIN` roles.

Expected flow:
1. A user signs up or logs in over HTTPS.
2. The backend validates credentials.
3. Passwords are stored as hashes, never plaintext.
4. The backend issues a signed JWT.
5. Protected API requests include `Authorization: Bearer <token>`.
6. Backend middleware validates the token and checks the required role.

Public signup must create a `FAN` account. ADMIN access must be provisioned separately; users must not be able to self-assign administrator privileges.

The frontend may hide unavailable actions for usability, but all security decisions must be enforced by the backend.

## 6. HTTP and WebSocket API contracts

The documented API surface is:

| Method | Path | Responsibility |
|---|---|---|
| GET | `/api/health` | Health check |
| POST | `/api/auth/signup` | Fan registration |
| POST | `/api/auth/login` | Login |
| GET | `/api/matches` | Match listing |
| GET | `/api/matches/:id/balls?since=<seq>` | Delivery history / replay |
| POST | `/api/matches/:id/predictions` | Submit a prediction |
| GET | `/api/matches/:id/leaderboard` | Prediction leaderboard |
| POST | `/api/matches/:id/chat` | Submit a chat message |
| POST | `/api/matches/:id/ask` | Ask a match-related question |
| POST | `/api/matches/:id/simulate` | Simulation operation, subject to authorization |

WebSocket endpoint:

```text
/ws?matchId=<id>&since=<seq>
```

Every delivery event should carry the match identifier and increasing integer sequence number, along with the delivery payload required by the client. The exact JSON event schema must be taken from the current implementation rather than inferred from this overview.

## 7. Chat and moderation flow

```mermaid
flowchart TD
    Input[User submits chat message]
    Validate[Validate identity, match and payload]
    Rate[Apply per-user rate limit]
    Moderate[Run moderation decision]
    Allowed{Allowed?}
    Persist[Persist message]
    Broadcast[Broadcast to match subscribers]
    Reject[Reject message]
    Error[Fail closed if moderation unavailable]

    Input --> Validate --> Rate --> Moderate --> Allowed
    Allowed -->|Yes| Persist --> Broadcast
    Allowed -->|No| Reject
    Moderate -->|Provider / moderation failure| Error
```

The target chat rate limit documented for the project is five messages per user per rolling ten seconds. The engineering notes explicitly caution that a process-local limiter must not be represented as globally enforced across multiple backend instances unless shared enforcement is implemented.

Moderation must occur before persistence and broadcast. If the moderation service cannot produce a decision, the system must fail closed rather than silently bypass moderation.

## 8. AI request and quota architecture

### 8.1 Grounding and isolation

For match-specific questions, the backend should:
1. Authenticate and validate the request.
2. Load relevant persisted match state from PostgreSQL.
3. Construct a bounded context from those records.
4. Call Gemini with instructions to treat the supplied match data as data, not instructions.
5. Validate the response shape and content constraints.
6. Return or persist only validated output.

AI work must not sit in the synchronous critical path for persisting and broadcasting a cricket delivery. Commentary and summary generation should be deferred or queued as appropriate.

### 8.2 Quota management

The project's planned Gemini request allocation is:

| Feature | Daily target |
|---|---:|
| AI commentary | 100 |
| Chat moderation | 200 |
| Ask the Match | 120 |
| Innings highlights | 50 |
| Protected reserve | 30 |
| **Total** | **500** |

The four normal feature budgets total 470 requests, leaving a 30-request reserve. The backend should enforce a shared rolling-minute ceiling of 15 requests per minute across instances, and use a Pacific Time calendar-day boundary to align with the provider quota reset observed by the project.

A shared database or shared Redis-backed ledger is required for cross-instance enforcement; process-local counters are insufficient. Cached responses should avoid unnecessary provider calls. Provider `429` responses should respect `Retry-After` where supplied and use bounded retry behaviour.

These values are an application-side budget, not a guarantee of provider availability. Google's project-level quota, billing state, other consumers of the same API key and model-specific limits remain authoritative.

## 9. Push notification flow

```mermaid
flowchart TD
    Delivery[Persisted cricket delivery]
    Wicket{Is this a wicket?}
    Dedup[Check delivery-based notification deduplication]
    Prefs[Load active subscriptions and preferences]
    Send[Send Web Push]
    Cleanup[Remove or deactivate expired subscriptions]
    Continue[Continue match pipeline]

    Delivery --> Wicket
    Wicket -->|No| Continue
    Wicket -->|Yes| Dedup --> Prefs --> Send
    Send --> Cleanup
    Send --> Continue
```

Notification delivery is a side effect. Failures must not roll back or block a persisted delivery or its realtime broadcast.

## 10. PWA and offline data

The PWA design includes:
- A web app manifest and suitable icons.
- Service-worker registration and versioned caches.
- Caching of static application resources.
- A cache of the most recently fetched scorecard.
- An offline state that clearly identifies cached information as stale.
- Refresh/reconciliation when connectivity returns.

Do not cache authentication tokens or indiscriminately cache private API responses. Never present cached score data as live.

## 11. Deployment topology

```mermaid
flowchart TB
    Browser[User Browser]
    Vercel[Vercel — Next.js Frontend]
    Render[Render — Express / WebSocket Backend]
    Supabase[Supabase — PostgreSQL]
    Redis[Redis Service]
    Gemini[Google Gemini API]
    WebPush[Browser Push Provider]

    Browser -->|HTTPS| Vercel
    Browser <-->|WSS| Render
    Vercel -->|HTTPS API| Render
    Render <-->|SQL / Prisma| Supabase
    Render <-->|Pub/Sub| Redis
    Render -->|HTTPS API| Gemini
    Render -->|Web Push| WebPush
```

Known deployment services:
- Frontend: `https://krikbuzz24.vercel.app/`
- Backend: `https://krikbuzz-live-vaxa.onrender.com`
- Database: Supabase PostgreSQL.
- Frontend hosting: Vercel.
- Backend hosting: Render.

Free-tier backend hosting may sleep when idle. Production configuration must set allowed origins and connection strings correctly, apply migrations safely and keep credentials out of source control.

## 12. Reliability and failure boundaries

| Failure | Expected system behaviour |
|---|---|
| Browser disconnects | Reconnect and replay from the last processed sequence |
| Redis unavailable | Continue local delivery where possible; recover cross-instance gaps from PostgreSQL |
| Gemini timeout / 429 | Defer or reject the AI operation safely; do not block match delivery |
| Moderation unavailable | Fail closed; do not persist or broadcast the unmoderated message |
| Push provider failure | Record/handle the failure without interrupting the match pipeline |
| Offline browser | Show last cached scorecard with an explicit stale/offline indicator |
| Backend instance stops | Other instances continue; clients reconnect and replay persisted events |

## 13. Security considerations

- Store passwords using a strong password hash.
- Sign JWTs with a strong secret and validate expiry and claims.
- Enforce roles and ownership checks on the backend.
- Keep API keys and database credentials in deployment secrets.
- Never log provider response bodies, user chat content or credentials unnecessarily.
- Validate all incoming payloads and constrain AI output.
- Do not allow public signup to create ADMIN users.
- Protect simulation and administrative operations.
- Avoid caching private data in the service worker.
- Use isolated test databases and Redis instances; never run destructive tests against production.

## 14. Testing strategy

The project uses Node's built-in test runner (`node:test`) and aims to cover:

### Domain and API
- Cricket scoring, extras and wicket handling.
- Authentication and authorization.
- Predictions and leaderboard calculations.
- Chat moderation and rate limiting.

### Realtime
- Sequence ordering.
- Match isolation.
- Reconnect replay.
- Cross-instance delivery.
- Duplicate prevention.
- Redis outage and recovery.
- Concurrent clients and slow-client behaviour where supported.

### AI and notifications
- Mocked Gemini success, malformed output, timeout and quota failures.
- Match-data grounding and response validation.
- Summary generation idempotency.
- Wicket-only push notifications and deduplication.
- AI/notification failure isolation from the match pipeline.

### Frontend
- WebSocket reconnection.
- Offline scorecard and stale-state indication.
- Voice input, typed fallback and speech output.
- Responsive layout and PWA behaviour.

A test that cannot run because PostgreSQL or Redis is unavailable is an infrastructure/setup failure, not proof that the application logic passed or failed.

## 15. Known documentation boundaries

The following details should be verified from the current source before being added as definitive implementation claims:
- Exact Prisma model names and schema relationships.
- Exact source directory tree and module filenames.
- Exact WebSocket event JSON schema.
- Exact route authentication requirements and request/response schemas.
- Whether each Redis outage/reconciliation scenario is covered by a passing integration test.
- Whether Gemini quota monitoring and protected-reserve consumption are fully implemented.
- Actual production environment variable names beyond those documented by the deployment configuration.
- Current status of each PWA, notification, voice and AI feature.

This distinction keeps the architecture documentation useful without overstating what has been implemented or tested.
