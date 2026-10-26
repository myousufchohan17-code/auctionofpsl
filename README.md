# PSL Auction Arena

A responsive PSL auction app built with React, Vite, Express, and Socket.IO. New rooms use one continuous 160-player queue.

## Local development

1. Install dependencies with `npm install`.
2. Copy `.env.example` to `.env` if you want rooms to use Neon locally, then set `DATABASE_URL` to a private PostgreSQL connection string. Without it, local development saves rooms to `data/rooms.json`.
3. Start both the API and Vite with `npm run dev`.
4. Open the Vite URL printed in the terminal.

When `DATABASE_URL` is set, the server creates the `auction_rooms` table automatically. Room changes are saved in PostgreSQL, and clients refresh room state so invitations work across separate server instances.

## Vercel deployment

The project includes a Vercel API function for Express and Socket.IO and an SPA rewrite so invitation URLs with room codes open the app. The API requires `DATABASE_URL` in the Vercel project's Production and Preview environment variables. The Vercel project is named `pslauction`, which gives the default `pslauction.vercel.app` address when that name is available.

Set `DATABASE_URL` in Vercel without committing it to the repository. `PUBLIC_APP_URL`, `VITE_PUBLIC_APP_URL`, and `VITE_SOCKET_URL` are optional; by default, invite links and Socket.IO use the deployed site's own origin.

## Auction rooms

Rooms support up to eight participants and use a 10-second bid window. Team selections are shared live. Each invited participant can preview a room, select a team, and request to join; the host approves the request. Completed sales and unsold players remain saved with the room.
