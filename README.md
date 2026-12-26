# Krikbuzz Live

**An AI-powered, real-time cricket match centre.**

Krikbuzz Live brings live cricket scoring, ball-by-ball updates, match analytics, fan interaction and AI-assisted match insights into one responsive web application. It is being developed for the **India AI Open Competition — Full Stack Developer track**.

> **Project status:** This repository is an actively developed project. The architecture and feature descriptions below document the intended/current system based on the project engineering notes. Verify the live deployment and repository before treating every feature or test as production-ready.

## Contents

- [Product overview](#product-overview)
- [Features](#features)
- [Technology stack](#technology-stack)
- [System architecture](#system-architecture)
- [Repository layout](#repository-layout)
- [Local development](#local-development)
- [Environment configuration](#environment-configuration)
- [API overview](#api-overview)
- [Realtime delivery model](#realtime-delivery-model)
- [AI capabilities](#ai-capabilities)
- [Testing](#testing)
- [Deployment](#deployment)
- [Engineering principles](#engineering-principles)

## Product overview

The goal is to provide a polished cricket experience rather than a generic dashboard. Fans can follow a match, inspect the score and delivery feed, participate in discussions, make predictions, and ask match-specific questions.

The platform also maintains an always-live demonstration match identified by `demo`. The simulator is designed to generate deliveries continuously (target cadence: at least one delivery every three seconds).

## Features

The product feature set includes:

### Match experience
- Live scoreboard and ball-by-ball delivery feed.
- Match statistics and analytics.
- Realtime updates over WebSockets.
- Delivery replay after a client reconnects.
- Demo-match simulation.

### Fan experience
- Account registration and login.
- Fan chat with moderation.
- Match predictions.
- Prediction leaderboard.

### AI-assisted features
- AI-generated ball-by-ball commentary.
- Ask the Match, grounded in persisted match data.
- AI-generated innings summaries and three key highlights.
- Text-to-speech for commentary and spoken answers.
- Voice input for Ask the Match, with typed input as a fallback.

### Advanced capabilities
- Redis Pub/Sub for broadcasting events across backend instances.
- Wicket push notifications.
- Progressive Web App (PWA) support and offline access to the latest available scorecard.

Feature availability can depend on deployment configuration, browser support, external service quotas and the current implementation state.

## Technology stack

| Layer | Technology |
|---|---|
| Frontend | Next.js, React, TypeScript, Tailwind CSS |
| Backend | Node.js, Express, TypeScript |
| API / realtime | HTTP REST APIs, WebSockets using `ws` |
| Persistent database | PostgreSQL |
| ORM | Prisma |
| Hosted database | Supabase PostgreSQL |
| Cross-instance event distribution | Redis Pub/Sub |
| Authentication | JWT, bcrypt, FAN / ADMIN roles |
| Generative AI | Google Gemini API |
| Automated tests | Node.js test runner (`node:test`), unit, integration and WebSocket tests |
| Frontend hosting | Vercel |
| Backend hosting | Render |

## System architecture

The application uses a **modular monolith backend** with a separately deployed frontend. PostgreSQL is the durable source of truth. Redis distributes realtime events between backend instances; it is not a replacement for PostgreSQL.

See [`ARCHITECTURE.md`](./ARCHITECTURE.md) for component diagrams, event flows, API contracts, reliability decisions and deployment topology.

## Repository layout

The project has separate frontend and backend applications:

```text
Krikbuzz/
├── frontend/       # Next.js client application
├── backend/        # Express API, WebSocket server and domain modules
└── README.md
```

The exact internal module and Prisma schema paths should be confirmed from the checked-out branch; this overview intentionally avoids inventing a detailed source tree.

## Local development

### Prerequisites

Install compatible versions of:
- Node.js and npm.
- PostgreSQL (or an isolated development database).
- Redis, if testing cross-instance Pub/Sub locally.
- Git.

You will also need credentials for the external services enabled in your environment, such as Gemini.

### Get the source

```bash
git clone https://github.com/letDiyaCode/Krikbuzz.git
cd Krikbuzz
```

### Install dependencies

```bash
cd backend
npm install
cd ../frontend
npm install
```

### Configure environment variables

Create local environment files using the variable names expected by each application's environment validation/configuration. Do not commit `.env` files.

At minimum, the deployed architecture uses configuration for:
- Backend port and frontend origin.
- PostgreSQL connection.
- JWT signing secret.
- Gemini API key and model.
- Redis connection URL, when Redis is enabled.
- Frontend API origin.

Consult the backend and frontend environment schemas in the checked-out source for exact names and required values. Never copy production secrets into documentation, screenshots, issue trackers or Git.

### Run the applications

Use the scripts defined in each application's `package.json`. Script names may change; inspect them rather than assuming a command.

Typical development workflow:

```bash
# Terminal 1
cd backend
npm run dev

# Terminal 2
cd frontend
npm run dev
```

Apply database migrations using the Prisma workflow configured by the backend project before starting against a fresh database.

## Environment configuration

Configuration is supplied through environment variables. The deployment setup has used the following concepts:

| Variable / setting | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string |
| `GEMINI_API_KEY` | Gemini API authentication |
| `GEMINI_MODEL` | Gemini model identifier |
| `FRONTEND_ORIGIN` | Allowed frontend origin for backend configuration |
| `REDIS_URL` | Redis connection for Pub/Sub, when enabled |
| `NEXT_PUBLIC_API_ORIGIN` | Backend API origin exposed to the frontend |
| JWT secret | Signs and verifies authentication tokens |

The exact variable names for JWT and any optional settings must be checked in the current environment schema. Do not put real values in this file.

## API overview

The backend API contracts include:

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api/health` | Health check |
| `POST` | `/api/auth/signup` | Register a fan account |
| `POST` | `/api/auth/login` | Authenticate and obtain a token |
| `GET` | `/api/matches` | List matches |
| `GET` | `/api/matches/:id/balls?since=<seq>` | Fetch deliveries after a sequence number |
| `POST` | `/api/matches/:id/predictions` | Submit a prediction |
| `GET` | `/api/matches/:id/leaderboard` | Retrieve the prediction leaderboard |
| `POST` | `/api/matches/:id/chat` | Submit a chat message |
| `POST` | `/api/matches/:id/ask` | Ask a match-related question |
| `POST` | `/api/matches/:id/simulate` | Trigger or control match simulation, subject to authorization |

Realtime clients connect through:

```text
/ws?matchId=<id>&since=<seq>
```

Authenticated endpoints use Bearer JWT authentication. Public signup creates `FAN` accounts; `ADMIN` privileges must be provisioned separately. Check route-level authorization in the source before relying on any endpoint's access policy.

## Realtime delivery model

1. The match engine creates a delivery and assigns an increasing sequence number.
2. The delivery is persisted to PostgreSQL.
3. Only after persistence does the backend publish/broadcast the event.
4. The local WebSocket server forwards events to clients subscribed to that match.
5. Redis Pub/Sub distributes events to other backend instances.
6. A reconnecting client supplies its last seen sequence (`since`) and can replay missed deliveries from PostgreSQL.

Redis Pub/Sub is transient. PostgreSQL remains the recovery mechanism when Redis or a client connection is interrupted. See [`ARCHITECTURE.md`](./ARCHITECTURE.md).

## AI capabilities

Gemini is used for match-related generation and language tasks. AI responses should be grounded in actual persisted match data, validated before being returned or stored, and isolated from the critical delivery pipeline.

AI failure, timeout or quota exhaustion must not prevent cricket deliveries from being persisted and broadcast. Chat moderation must happen before a message is persisted or broadcast; moderation must fail closed if the moderation decision cannot be obtained.

The project is adding centralized Gemini request budgeting to control shared free-tier usage. The planned daily allocation is:
- Commentary: 100 requests.
- Chat moderation: 200 requests.
- Ask the Match: 120 requests.
- Innings highlights: 50 requests.
- Protected reserve: 30 requests.

These are quota-management targets, not a guarantee that Google's provider quota will always be available. Provider-side limits, billing configuration and usage by other applications sharing the same key can still cause HTTP 429 responses.

## Testing

The project uses Node's built-in test runner (`node:test`) and includes unit, integration, WebSocket and multi-instance test coverage.

Run the scripts defined in `backend/package.json` and `frontend/package.json`. For multi-instance realtime tests, configure dedicated test-only PostgreSQL and Redis services. Never point destructive or isolated test suites at production databases.

Important scenarios include:
- Cricket scoring and extras.
- Delivery persistence, sequence ordering and replay.
- WebSocket match isolation and reconnects.
- Redis cross-instance delivery, outage and recovery.
- Authentication and role authorization.
- Chat moderation and rate limiting.
- AI validation, timeout and quota handling.
- Summary idempotency.
- Push-notification deduplication.
- PWA offline/stale-data behaviour.
- Voice input and typed fallback.

Only report a test as passing after it has actually completed successfully in the target environment.

## Deployment

The hosted deployment topology is:

| Component | Hosting |
|---|---|
| Frontend | Vercel |
| Backend | Render |
| PostgreSQL | Supabase |
| Redis | External Redis service, when configured |

Deployment configuration must provide the correct frontend/backend origins and production connection strings. Apply database migrations as part of the backend release process. Free-tier backend instances may sleep when idle, so the first request after inactivity may be slower.

## Engineering principles

1. PostgreSQL is the source of truth for persistent application data.
2. Persist a delivery before broadcasting it.
3. Redis distributes events; it is not durable event storage.
4. Preserve increasing delivery sequence numbers and match isolation.
5. Do not block the live match pipeline on AI or notification work.
6. Ground AI match claims in actual match records.
7. Moderate chat before persistence and broadcast.
8. Keep authentication and authorization server-enforced.
9. Never expose secrets in source code, logs or documentation.
10. Prefer targeted changes that preserve existing working modules.
11. Test failure paths, reconnects and multi-instance behaviour—not only the happy path.

## Project links

- Live frontend: https://krikbuzz24.vercel.app/
- Backend service: https://krikbuzz-live-vaxa.onrender.com
- Source repository: https://github.com/letDiyaCode/Krikbuzz

---

Built to make following a cricket match feel live, intelligent and interactive.
