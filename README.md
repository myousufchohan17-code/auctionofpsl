# PSL Auction Arena

A responsive PSL auction app built with React, Vite, Express, and Socket.IO. New rooms use one continuous 160-player queue.

## Local development

1. Install dependencies with `npm install`.
2. Copy `.env.example` to `.env` if you want rooms to use Neon locally, then set `DATABASE_URL` to a private pooled PostgreSQL connection string. Without it, local development saves rooms to `data/rooms.json`.
3. Start both the API and Vite with `npm run dev`.
4. Open the Vite URL printed in the terminal.

When `DATABASE_URL` is set, the server creates the `auction_rooms` table automatically. Auction actions use a PostgreSQL row lock and transaction, and the room state is broadcast only after the transaction commits. Clients refresh room state so they can recover after reconnecting.

## Production hosting

Deploy the application as a Vercel project. The catch-all Vercel Function serves the Express API and Socket.IO endpoint at `/api/socket.io`; enable Fluid compute for WebSocket connections. Configure `DATABASE_URL` in Vercel Production and Preview environments with a Neon pooled PostgreSQL URL. Keep it server-only; never use a `VITE_` prefix. PostgreSQL is the authoritative room store, and each state-changing room action locks and updates its row in a transaction. Clients also request the latest room state periodically, so they recover updates when sockets connect to different function instances.

Vercel's WebSocket connections stay on one function instance for their lifetime, while later connections can reach another instance. The app's in-memory Socket.IO adapter does not relay between instances; PostgreSQL transactions and client state refreshes provide cross-instance consistency. The database pool is capped at five connections per instance and uses Neon TLS verification. The schema stores the complete room state in one `auction_rooms.room_state` JSONB record, with a composite room key and an update-time index. It is created automatically at startup.

The app does not currently provide account authentication or separate relational user, participant, player, or bid tables; participant profiles are browser-generated identifiers, so treat rooms as invite-code access rather than private account data. `PUBLIC_APP_URL` and `VITE_PUBLIC_APP_URL` are optional; the browser origin is used for invites when unset. `VITE_SOCKET_URL` is only needed if Socket.IO should use a separate origin; otherwise it uses this Vercel site's `/api` route.

### Deployment steps

1. Set `DATABASE_URL` for Production and Preview in Vercel, then deploy the project with the Vercel project name `auctionofpsl12`.
2. Confirm `/api/health` returns JSON with `status: "ok"` and `storage: "postgres"`.
3. Open two browsers, create a room, join it from the second browser, and confirm both receive bid and auction-state updates.

Do not place database credentials in the repository, browser variables, or frontend build output. Rotate any connection password that has been shared in chat before using it in production.

## Auction rooms

Rooms support up to eight participants and use a 10-second bid window. Team selections are shared live. Each invited participant can preview a room, select a team, and request to join; the host approves the request. Completed sales and unsold players remain saved with the room.

## Local squad rankings

Completed auctions are ranked by a deterministic local JavaScript scorer; no AI API, key, network call, or additional dependency is used. The weights are batting 25%, bowling 25%, all-rounders 15%, overseas balance 10%, squad depth 10%, wicketkeeping 5%, and auction value 10%.

The current 160-player roster contains names, roles, nationality, and base-price tiers, but no player statistics or performance ratings. Rankings therefore show low confidence, use role coverage as a limited strength proxy, and use the existing price-tier points only to estimate auction value. Player-level ratings are incorporated if rating fields are supplied later; unsupported opening, finishing, pace, spin, death-over, and powerplay claims are not inferred. Run `npm test` for deterministic ranking and missing-data checks.

## Premium auction features

- **Auction Assistant:** uses the active room's purchased squad, remaining purse, unsold queue, roles, categories, and base prices. It runs in clearly labeled basic recommendation mode; no external AI provider or verified player-performance statistics are configured. Estimated values and roster-fit scores are heuristics, and recommendations never place bids.
- **Virtual Hammer:** shows announcements from server-broadcast bid and sale state. Optional Web Audio tones start only after the user enables sound; the volume control adjusts those effects.
- **Playing XI Builder:** builds from the current participant's purchased team squad. Drafts are validated by the persistent server and stored inside the existing room JSONB state, so no parallel lineup table or destructive schema migration is needed. The server checks unique squad membership, captain/vice-captain separation, and wicketkeeper role; it does not invent extra tournament rules.

For production, deploy the complete project to Vercel. Its API function handles room actions and Socket.IO connections using Neon as the shared state store.
