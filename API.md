# HTTP and WebSocket contracts

[System design](ARCHITECTURE.md) · Part 01 specification

The first table preserves the supplied competition contract. **Proposed** sections fill gaps in the brief for review before implementation. JSON examples use illustrative data.

## Required routes

| Method | Path | Required behavior |
| --- | --- | --- |
| GET | `/api/health` | Exactly `{"status":"ok"}` |
| POST | `/api/auth/signup` | Accept `{"email":"...","password":"...","name":"..."}` and return `{"token":"...","user":{}}` with user details |
| POST | `/api/auth/login` | Accept `{"email":"...","password":"..."}` and return `{"token":"...","user":{}}` with user details |
| GET | `/api/matches` | List matches including the always-live `demo` |
| GET | `/api/matches/:id/balls?since=<seq>` | Return `{"balls":[]}` populated with every delivery strictly after the cursor, ascending |
| WS | `/ws?matchId=<id>&since=<seq>` | Replay missed balls in order, then stream live balls without gaps or duplicates |
| POST | `/api/matches/:id/predictions` | Accept `{"innings":1,"over":15,"bucket":"6-10"}` before the over starts |
| GET | `/api/matches/:id/leaderboard` | Return users ranked by accumulated points |
| POST | `/api/matches/:id/chat` | Authenticate, limit to five messages per ten seconds per user and moderate before saving. Reject abusive messages with 422 |
| POST | `/api/matches/:id/ask` | Accept `{"question":"Who is the top scorer?"}` and return `{"answer":"..."}` grounded in stored facts |
| POST | `/api/matches/:id/simulate` | Admin only |

Use JSON over HTTPS and WebSocket over TLS in production. Protected HTTP requests use `Authorization: Bearer <JWT>`. Admins inherit fan permissions. Required prediction buckets are `0-5`, `6-10` and `11+`.

## Wicket alerts

Both endpoints require a bearer token and return responses with `Cache-Control: no-store`.

- `GET /api/matches/:id/wicket-alerts/key` returns `publicKey`, or null when alerts are disabled.
- `POST /api/matches/:id/wicket-alerts` accepts `action` (`enable`, `status` or `disable`) and the browser's `subscription` JSON containing `endpoint`, `keys.p256dh`, `keys.auth` and optional `expirationTime`. The server takes ownership from the authenticated account. The response includes `enabled`. On removal, `unsubscribe: true` tells the browser this was the last match using its subscription.

The API never returns stored subscription keys or endpoints. Invalid subscriptions return 400, missing credentials 401, unknown matches on POST 404, conflicting device ownership 409 and enabling without VAPID configuration 503. Repeated opt-ins preserve the delivery cursor.

## Innings highlights

Public `GET /api/matches/:id/summaries` returns the two most recent completed innings with summary jobs, newest first across cycles. The response is `{"summaries":[]}` before a job exists. Unknown matches return 404.

Each entry includes `cycle`, `number`, `battingTeamId`, `runs`, `wickets`, `status`, `source` and `highlights`. A `ready` entry has exactly three objects with `category` and `text` in batting, partnership and bowling order. The source is `gemini` for model-selected descriptions or `scorecard` for the deterministic fallback. Pending and unavailable entries have a null source and an empty list. Refresh while any entry is `pending`. An `unavailable` entry indicates incomplete or inconsistent innings data.

## Proposed HTTP details

Public reads include matches, balls, standings, chat history and the read-only socket. Signup and login are public. Predictions, chat submission and questions require a fan or admin. Reject unknown input fields on writes, especially role on signup. Validate identifiers, integer ranges and nonempty strings before invoking services.

| Operation | Success and additional details |
| --- | --- |
| Health | 200 liveness, independent of Gemini availability |
| Signup / login | 201 / 200. User contains id, name, email and role (fan or admin). Never serialize credentials or password hashes. |
| Matches | 200 `{"matches":[]}` with newest matches first. Each entry includes id, title, homeTeamId, awayTeamId, status, oversLimit, currentCycle, currentInnings, lastSeq and an innings array. |
| Balls | 200. Each item uses the ball event shape below. An omitted cursor defaults to zero. An empty range returns an empty array. No implicit result cap. |
| Predictions | 201 `{"prediction":{"id":"p1","innings":1,"over":15,"bucket":"6-10","status":"pending"}}`. One-based innings and over. Accept optional cycleId and reject stale values. When absent, resolve the current cycle under lock. |
| Leaderboard | 200 `{"leaderboard":[{"rank":1,"userId":"u1","name":"Asha","points":13}]}`. Current cycle, descending points then ascending user ID for stable ordinal ranks. |
| Chat | Accept `{"message":"Great shot!"}`. Return 201 with the saved chat event below. |
| Ask | 200, including `{"answer":"That information is unavailable for this match."}` when facts are missing. Default to the active cycle and current innings unless specified. |
| Simulate | Accept an empty body or `{}`. Advance one generated delivery under the same lock as the scheduler. Return 200 with the committed ball event. |

### Match dashboard

GET `/api/matches` is public and uncached. Status is `SCHEDULED`, `LIVE`, `COMPLETED` or `ABANDONED`. The response includes only the current cycle’s innings, ordered by number. Each innings contains matchId, number, battingTeamId, runs, wickets and legalBalls. All scores and lastSeq come from the same database snapshot.

The frontend reads `NEXT_PUBLIC_API_ORIGIN` at build time and defaults to `http://localhost:4000`. Set the backend's `FRONTEND_ORIGIN` to the frontend origin. Dashboard summaries refresh every 15 seconds. The browser keeps the JWT in memory for client-side navigation. Reloading the page or signing out clears the session.

### Prediction submission

Send a bearer token for a fan or admin. The server uses the authenticated account. Requests accept only `innings`, `over`, `bucket` and an optional `cycleId` such as `c1`. Both numbers are one-based integers. The first available target is over 1 of the active innings. Once an over starts, only the following over is available, up to the configured limit. An opening wide or no-ball immediately closes the current over.

Once the final over of the chase starts, or as soon as the chase ends early, you can predict the next cycle’s opening over. For example, during cycle `c1`, send `{"cycleId":"c2","innings":1,"over":1,"bucket":"0-5"}`. Omitting `cycleId` targets the current cycle only. The first delivery attempt in the new cycle closes this window, including a wide or no-ball.

Successful submissions return 201 with the pending prediction shown above. Invalid inputs return 400, missing or invalid credentials return 401, and unknown matches return 404. A 409 response distinguishes `OVER_LOCKED`, `TARGET_UNAVAILABLE`, `STALE_CYCLE` and `DUPLICATE_PREDICTION`. Include the cycle ID to prevent delayed requests from landing in a new contest.

### Leaderboard and prediction settlement

GET `/api/matches/:id/leaderboard` is public. It returns `{"leaderboard":[]}` before the first settlement and 404 for an unknown match. Each ranked entry contains only rank, userId, name and points. Both innings count toward the current cycle. Ties receive distinct ranks in ascending user ID order. A new cycle starts with empty standings.

The sixth legal delivery settles the over in the same transaction as the ball. Team totals include all extras. Exact predictions earn 10 points, adjacent buckets earn 3, and other misses earn 0. Zero-point participants appear in the rankings. Pending predictions and predictions voided because an innings ended early are excluded.

### Fan chat

POST `/api/matches/:id/chat` accepts only `{"message":"Great shot!"}` from an authenticated fan or admin. The server trims the message and accepts 1–500 Unicode code points. Invalid input returns 400. A successful write returns 201 with the saved chat event, including the authenticated sender’s ID and display name.

Each user has five attempts per rolling ten seconds across all matches. Moderation rejections count toward the limit. A 429 response includes `Retry-After` in seconds. Rejected messages return 422 and are never stored. Exact quick replies (Hello, Hi, Great shot!, Well bowled!, What a catch!, 👏) are pre-approved case-insensitively. Gemini moderates other configured development and production submissions. Set CHAT_MODERATION=local in development to use the limited English filter even with a Gemini key. Production ignores this setting. Tests and unconfigured development use a limited English word filter. Missing production credentials, provider failures and invalid moderation responses return 503 without saving the message. Storage failures also return 503.

The current limiter is stored in each backend process, not in PostgreSQL or Redis. This remains an effective limit on a single instance, but replicas do not share quota state. A multi-instance deployment must pin chat writes to one instance or implement distributed rate limiting separately.

GET `/api/matches/:id/chat` is public and returns `{"messages":[]}` with up to 50 recent approved chat events, oldest first. Both routes return 404 for an unknown match.

### Ask the Match

POST `/api/matches/:id/ask` accepts a fan or admin bearer token and only `{"question":"Who is the top scorer?"}`. Questions must contain 1–500 characters after trimming. The answer uses the current cycle and defaults to the current innings. Append “in the first innings” or “in the second innings” to select one.

Supported questions include “What is the score?”, “How many wickets have fallen?”, “What is the current run rate?” and “How many runs has a:1 scored?”. Use the exact striker ID from the delivery. All tied leaders are included. Unknown players, unavailable statistics and unsupported questions return 200 with `{"answer":"That information is unavailable for this match."}`. Missing matches return 404.

### Proposed supporting reads

- GET `/api/matches/:id` returns a consistent snapshot containing match, recent balls, current players, teams, next prediction target and last committed seq. Query the snapshot in one consistent read, then subscribe from that seq. Use null for a closed prediction target.

### Proposed errors

Use a stable envelope such as `{"error":{"code":"OVER_LOCKED","message":"This over has started."}}`. Keep secrets, provider responses and stack traces out of errors.

| HTTP | Cases |
| --- | --- |
| 400 | Invalid JSON, cursor, bucket, target format or empty input |
| 401 | Missing, invalid or expired credentials |
| 403 | Authenticated fan attempting simulation |
| 404 | Unknown match or delivery |
| 409 | Duplicate email or prediction, stale cycle, unavailable target or locked over |
| 422 | Abusive chat message |
| 429 | Chat window exceeded. Include Retry-After in seconds. |
| 503 | Moderation unavailable or required storage unavailable |

## WebSocket events

The competition requires JSON ball messages with `type: "ball"`, increasing integer seq and delivery data. The remaining fields and event types below are proposed. Each connection belongs to a single match. No client writes are needed on the socket.

### Ball

```json
{
  "type": "ball",
  "matchId": "demo",
  "cycleId": "c1",
  "seq": 88,
  "innings": 1,
  "over": 14,
  "delivery": {
    "strikerId": "a1",
    "nonStrikerId": "a2",
    "bowlerId": "b1",
    "batRuns": 4,
    "wides": 0,
    "noBalls": 0,
    "byes": 0,
    "legByes": 0,
    "legal": true,
    "dismissal": null,
    "dismissedPlayerId": null
  },
  "scoreAfter": {"runs": 121, "wickets": 3, "legalBalls": 82, "runRate": 8.85},
  "commentary": null,
  "createdAt": "2026-12-27T10:00:00Z"
}
```

The sequence starts at one and increases by one per committed delivery, including wides and no-balls. A null commentary indicates pending work. History may contain a completed line. Overs are derived from legalBalls. On innings or cycle change, refresh the current snapshot and ignore an older snapshot if the client has already advanced.

### Delivery history and live match centre

GET `/api/matches/:id/balls?since=<seq>` is public. It returns `{"balls":[...]}` in ascending sequence order through the last committed sequence at the start of the read. The cursor is exclusive and defaults to zero. Cursors at or above the latest sequence return an empty array. Invalid or repeated cursors return 400 and unknown matches return 404.

The match centre uses the listing snapshot and its lastSeq to load up to 60 recent deliveries in the current cycle. It opens the socket at that cursor, ignores duplicates and reconnects from the last contiguous delivery on gaps. The feed initially shows 12 balls. Pausing freezes the displayed rows while the scoreboard and recent overs keep updating. The HTTP endpoint itself has no result cap.

### Live fan chat

The existing read-only match socket broadcasts the saved POST response to all connected subscribers of that match after approval and persistence. Submit messages through HTTP. Chat events have no delivery sequence and do not change the ball cursor.

```json
{"type":"chat","matchId":"demo","id":"m1","userId":"u1","name":"Asha","message":"Great shot!","createdAt":"2026-12-27T10:00:01Z"}
```

On connection or reconnect, subscribe first and then fetch the latest chat history over HTTP. Merge by message ID to handle overlapping history, live events and POST responses. The socket replays only balls.

### Live commentary

GET `/api/matches/:id/balls/:seq` returns the ball event with the latest saved commentary, or 404 for an unknown delivery. A live ball initially carries null commentary. Merge the asynchronous update by matchId and ballSeq without advancing the cursor. Replay includes saved text. Refresh unresolved deliveries through HTTP after reconnect.

```json
{"type":"commentary","matchId":"demo","ballSeq":88,"text":"Four runs off the bat!"}
```

### Proposed auxiliary events

```json
{"type":"leaderboard.updated","matchId":"demo","cycleId":"c1","innings":1,"over":14}
```

```json
{"type":"match.updated","matchId":"demo","cycleId":"c2","innings":1}
```

Merge commentary by match and ballSeq, buffering an early line until its ball arrives. Deduplicate chat by id. Refresh rankings after settlement and the snapshot on innings or cycle transition. Auxiliary events never advance the delivery cursor and are refreshed through HTTP on reconnect.

### Proposed connection lifecycle

1. Connect to `/ws?matchId=demo&since=0` for all history or use the last applied nonnegative integer sequence. Reject invalid parameters with HTTP 400 and unknown matches with 404 before upgrade. For a cursor ahead of the stream reject with 409. After repeated failed upgrades refresh the HTTP snapshot since browsers may hide handshake status.
2. Buffer live arrivals during ordered replay as described in the [handoff design](ARCHITECTURE.md#replay-and-live-handoff). Use WebSocket ping/pong to detect dead peers.
3. Apply only the next contiguous sequence. Ignore already applied events. After a gap or repeated connection failures, automatic retries and “Retry now” both resume from the last contiguous cursor. Keep the cursor and score together. Load a fresh snapshot only when that state is unavailable, such as after a page reload.
4. Close overloaded connections with 1013 and service restarts with 1012. Retry using bounded exponential backoff with jitter. Reconcile auxiliary state after connecting.

## SportScore cricket

The dashboard and live page use [SportScore](https://sportscore.com/developers/cricket-api/) exclusively for real matches. The existing `/api/matches` routes, delivery sequence numbers, sockets and prediction engine remain separate. SportScore IDs cannot be used to submit simulator predictions.

| Method | Path | Response |
| --- | --- | --- |
| GET | `/api/sportscore` | `{ partial, matches }` with all live matches and yesterday, today and tomorrow's UTC starts. The live list takes precedence over duplicate fixtures. |
| GET | `/api/sportscore/:id` | `{ game, updated, venue, city, innings, commentary }` for a discovered fixture. Use the opaque ID returned by discovery. Venue and update fields may be absent. |

Only matches in the current SportScore live feed with a started fixture, an active play label and no result qualify as `live`. The dashboard retains other provider-live fixtures as `inactive`, including overnight breaks. Both Live views exclude simulator games and inactive fixtures.

Each game includes team names, available score text and innings, start time, competition, status and any reported result. Player innings and ball data are independent. An empty array indicates unavailable coverage. The commentary list contains innings, overs, delivery runs and provider extra codes. No wicket, narrative or voice data is inferred. A pairing link can return a different encounter, so the backend checks its start time and returns 404 on a mismatch. A partial listing indicates failed feeds or skipped malformed entries. A 503 indicates discovery or detail data is unavailable, including local throttling.

KrikbuzzLive/1.0 uses the SportScore v1 cricket live list, dated fixtures and match-by-slug endpoints. Live list and today's fixtures refresh on demand every 60 seconds, live details every 30 seconds and other data every five minutes. Identical requests share a promise. A per-process bucket allows twelve initial calls and refills one every ten seconds, reserving four credits for discovery. HTTP 429 pauses new requests for at least one minute and respects longer Retry-After delays. Use one provider process per egress IP or coordinate limits across replicas before scaling. Every surface displaying results must retain the visible [Powered by SportScore](https://sportscore.com/) credit.

### Real match centre

The UI exposes `/matches/sportscore/:id` during active play only. The inline details view remains available for fixtures and results. Real games use SportScore score snapshots and delivery totals. Individual player names per delivery, wickets per delivery and prediction standings are omitted when unverified.

- `GET /api/sportscore/:id/chat` returns the last 50 approved messages for that live fixture. The browser polls every five seconds. Rooms are temporary, bounded to 128 per process and cleared on restart. Separate server instances do not share this history.
- `POST /api/sportscore/:id/chat` accepts an authenticated fan's message using the existing moderation and rate limits.
- `POST /api/sportscore/:id/ask` accepts an authenticated fan's question. Answers are selected from scorecard facts with deterministic fallbacks for supported questions.

Fan routes return HTTP 409 outside active play. The simulator's persisted chat, predictions and WebSocket routes remain independent.

### Score updates without delivery coverage

When SportScore identifies the batting side and supplies innings totals without current deliveries, the Match centre compares successive score snapshots. The first observation is a baseline. Changes are grouped by observation, using six legal balls per over. A change with no additional legal balls stays a score update. A lower total or ball count is shown as a revision. The feed does not infer shot type, extras or the order of scoring events. Supplied ball data takes priority.

Recording uses the existing detail poll while the page is open. The browser stores up to 200 public observations per fixture for eight fixtures under `krikbuzz:sportscore:snapshots:v1`. History is local to that browser, with in-memory operation when storage is disabled. Refreshing can restore observations, but missed deliveries cannot be backfilled from totals. Opt-in speech reads the latest change using browser speech synthesis.

### SportScore prediction standings

- `GET /api/sportscore/:id` includes a nullable `prediction` containing the innings, upcoming over and batting team. No window opens for a score-only feed, a stale snapshot, a break or a finished fixture.
- `POST /api/sportscore/:id/predictions` accepts authenticated fans' `innings`, `over` and `bucket`. The server checks the latest cached SportScore target and enforces one pick per fan, fixture, innings and over. The lock follows the provider feed, which can lag the field. Closed windows and duplicate picks return 409.
- `GET /api/sportscore/:id/leaderboard` returns `leaderboard` and `waiting`. Reads settle outstanding picks when SportScore supplies six legal deliveries in sequence and the runs including extras reconcile with the over total. Incomplete or unavailable overs stay unscored. The leaderboard and Ranks panel poll every 15 seconds. Results are stored in PostgreSQL separately from the simulator and use the same 10/3/0 scoring.
- The match response also includes a nullable `inningsTarget` with the batting team, its innings number and current runs (baseline). This requires a live score updated within 90 seconds and works without delivery coverage.
- `POST /api/sportscore/:id/innings-picks` accepts the target plus a zero-based choice of 0–9, 10–29 or 30+ additional runs. Each fan gets one pick per team innings. The server rejects changed targets and duplicates.
- `GET /api/sportscore/:id/my-picks` requires authentication and returns only the caller's innings and over picks. This route and leaderboard reads settle innings from SportScore totals after an innings break, ten wickets, a change of side or innings, or match completion. Exact picks earn 10, adjacent picks 3 and other picks 0. Unverified totals remain pending.
