import 'dotenv/config';
import express from 'express';
import http from 'http';
import os from 'os';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomInt } from 'node:crypto';
import { Server } from 'socket.io';
import pg from 'pg';
import { analyzeSquadStandings } from './src/squadAnalysis.js';
import { validatePlayingXI } from './src/playingXI.js';

const app = express();
const server = http.createServer(app);
const isProduction = process.env.NODE_ENV === 'production';
const vercelOrigins = [process.env.VERCEL_PROJECT_PRODUCTION_URL, process.env.VERCEL_URL]
  .filter(Boolean)
  .map((domain) => `https://${domain}`);
const allowedOrigins = new Set(
  [process.env.CLIENT_URL, ...vercelOrigins, ...(process.env.CORS_ORIGINS || '').split(',')]
    .filter(Boolean)
    .map((origin) => origin.trim().replace(/\/$/, ''))
    .filter(Boolean),
);
if (isProduction && allowedOrigins.size === 0) {
  throw new Error('CLIENT_URL or CORS_ORIGINS must be configured for production Socket.IO access.');
}
const isAllowedOrigin = (origin, callback) => {
  // Non-browser clients and health checks do not send an Origin header.
  if (!origin) return callback(null, true);
  const normalizedOrigin = origin.replace(/\/$/, '');
  if (allowedOrigins.has(normalizedOrigin)) return callback(null, true);
  if (!isProduction && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(normalizedOrigin)) {
    return callback(null, true);
  }
  return callback(new Error('Origin is not allowed by the auction server.'));
};
const io = new Server(server, {
  path: '/api/socket.io',
  addTrailingSlash: false,
  cors: {
    origin: isAllowedOrigin,
    methods: ['GET', 'POST'],
  },
  pingInterval: 25_000,
  pingTimeout: 20_000,
});

const PORT = Number(process.env.PORT || 3001);
if (isProduction && !process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL must be configured for production; local room storage is development-only.');
}
const ROOM_LOOKUP = new Map();
const roomTransactionContext = new AsyncLocalStorage();
const TICKING_ROOMS = new Set();
const PRESENCE_TTL_MS = 45_000;
const DATA_DIRECTORY = path.join(path.dirname(fileURLToPath(import.meta.url)), 'data');
const ROOM_STATE_FILE = process.env.ROOM_STATE_FILE || path.join(DATA_DIRECTORY, 'rooms.json');
const { Pool } = pg;
const databaseConnectionString = process.env.DATABASE_URL?.replace(/([?&])sslmode=require(?=&|$)/i, '$1sslmode=verify-full');
const databasePool = databaseConnectionString
  ? new Pool({ connectionString: databaseConnectionString, ssl: { rejectUnauthorized: true }, max: 5, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 10_000, statement_timeout: 15_000, query_timeout: 20_000, keepAlive: true, keepAliveInitialDelayMillis: 10_000 })
  : null;
let databaseReady;
const socketRoomKeys = new Map();
const roomKeyFor = (serverName, roomCode) => `${String(serverName || '1')}:${String(roomCode || '').trim().toUpperCase()}`;
const splitRoomKey = (key) => {
  const separator = key.indexOf(':');
  return [key.slice(0, separator), key.slice(separator + 1)];
};
const ensureDatabase = () => {
  if (!databasePool) return Promise.resolve();
  if (!databaseReady) {
    databaseReady = (async () => {
      await databasePool.query(`CREATE TABLE IF NOT EXISTS auction_rooms (
        server_id text NOT NULL,
        room_code text NOT NULL,
        room_state jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (server_id, room_code)
      )`);
      await databasePool.query('CREATE INDEX IF NOT EXISTS auction_rooms_updated_at_idx ON auction_rooms (updated_at DESC)');

      // Import the old local file only when the online database is empty.
      const { rows } = await databasePool.query('SELECT COUNT(*)::int AS count FROM auction_rooms');
      if (Number(rows[0]?.count) === 0 && ROOM_LOOKUP.size > 0) {
        for (const room of ROOM_LOOKUP.values()) {
          await databasePool.query(
            'INSERT INTO auction_rooms (server_id, room_code, room_state) VALUES ($1, $2, $3::jsonb) ON CONFLICT DO NOTHING',
            [room.server, room.code, JSON.stringify(room)],
          );
        }
      }
    })().catch((error) => {
      databaseReady = null;
      throw error;
    });
  }
  return databaseReady;
};
let persistTimer = null;
let persistChain = Promise.resolve();
const AUCTION_FORMATS = {
  full: { name: 'PSL Auction Players', playerCount: null, squadLimit: 20, startingPurse: 90 },
};
const TEAM_SLOTS = [
  'Karachi Kings',
  'Lahore Qalandars',
  'Islamabad United',
  'Peshawar Zalmi',
  'Quetta Gladiators',
  'Multan Sultans',
  'Hyderabad Kingsmen',
  'Rawalpindi Pindiz',
];
const OVERSEAS_LIMITS = { 5: 2, 11: 4 };
const capBasePrice = (value) => {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? Math.min(numeric, 2) : 2;
};
const capRoomBasePrices = (room) => {
  (room.auctionQueue || []).forEach((player) => { player.basePrice = capBasePrice(player.basePrice); });
  Object.values(room.teamData || {}).forEach((team) => {
    (team.players || []).forEach((player) => { player.basePrice = capBasePrice(player.basePrice); });
  });
  return room;
};
const playerPoints = (player) => ({ 2: 50, 1: 40, 0.5: 30, 0.2: 20 })[Number(player.basePrice)] ?? null;
const isOverseas = (player) => (player.country || player.nationality) !== 'Pakistan';
const validateAndBuildResults = (room) => {
  const participants = room.participants.filter((participant) => participant.team);
  const teams = participants.map((participant) => room.teamData[participant.team]).filter(Boolean);
  const limit = room.overseasLimit || OVERSEAS_LIMITS[room.squadLimit] || 4;
  const squadLimit = Number(room.squadLimit) || 11;
  const incompleteTeam = participants.find((participant) => (room.teamData[participant.team]?.players.length || 0) !== squadLimit);
  if (incompleteTeam) return { error: `${incompleteTeam.team} must complete its ${squadLimit}-player squad before the auction can finish.` };
  for (const team of teams) {
    if (team.players.length !== squadLimit) return { error: `${team.name} has ${team.players.length}/${squadLimit} players. Complete every participating squad before ending the auction.` };
    if (team.players.filter(isOverseas).length > limit) return { error: `${team.name} exceeds the maximum of ${limit} overseas players.` };
    if (team.players.some((player) => playerPoints(player) === null)) return { error: `${team.name} has a player with an unrecognized base price. Results cannot be finalized.` };
  }
  if (!teams.length) return { error: 'Select teams and complete their squads before ending the auction.' };
  const standings = teams.map((team) => {
    const participant = room.participants.find((item) => item.team === team.name);
    const localCount = team.players.filter((player) => !isOverseas(player)).length;
    const overseasCount = team.players.length - localCount;
    return { team: team.name, owner: participant?.name || 'Owner', players: team.players, localCount, overseasCount, overseasLimit: limit, squadLimit, points: team.players.reduce((total, player) => total + playerPoints(player), 0) };
  }).sort((a, b) => b.points - a.points);
  const top = standings[0].points;
  return { result: { completedAt: new Date().toISOString(), standings, winners: standings.filter((team) => team.points === top).map((team) => team.team), tied: standings.filter((team) => team.points === top).length > 1 } };
};

const getLanAddress = () => {
  const interfaces = Object.values(os.networkInterfaces()).flat();
  return interfaces.find((network) => network?.family === 'IPv4'
    && !network.internal
    && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(network.address))?.address;
};

const resolveClientBaseUrl = (requestedUrl) => {
  const configuredUrl = process.env.PUBLIC_APP_URL || requestedUrl || 'http://localhost:5173';
  try {
    const parsedUrl = new URL(configuredUrl);
    if ((parsedUrl.hostname === 'localhost' || parsedUrl.hostname === '127.0.0.1') && !process.env.PUBLIC_APP_URL) {
      const lanAddress = getLanAddress();
      if (lanAddress) parsedUrl.hostname = lanAddress;
    }
    return parsedUrl.origin;
  } catch {
    throw new Error('PUBLIC_APP_URL or clientBaseUrl must be a valid absolute URL.');
  }
};

const PLAYER_SET_DATA = JSON.parse(fs.readFileSync(path.join(DATA_DIRECTORY, 'psl-auction-players.json'), 'utf8'));
const PLAYER_POOL = PLAYER_SET_DATA.players.map((player, index) => ({
  ...player,
  id: player.id || index + 1,
  nationality: player.country || 'Pakistan',
  role: player.role || 'Batter',
  category: player.category || PLAYER_SET_DATA.setName,
  basePrice: capBasePrice(player.basePrice),
}));

try {
  const savedRooms = JSON.parse(fs.readFileSync(ROOM_STATE_FILE, 'utf8'));
  let upgradedLegacyRooms = false;
  for (const room of savedRooms) {
    room.auctionQueue = room.auctionQueue || [];
    capRoomBasePrices(room);
    const knownPlayers = new Set(room.auctionQueue.map((player) => player.name.trim().toLowerCase()));

    // Extend old sprint rooms in-place so invitations keep their finalized results,
    // while the remaining players continue from the canonical single roster.
    if (room.auctionQueue.length < PLAYER_POOL.length) {
      for (const player of PLAYER_POOL) {
        if (knownPlayers.has(player.name.trim().toLowerCase())) continue;
        room.auctionQueue.push({
          ...player,
          sold: false,
          status: 'available',
          soldTo: null,
          order: room.auctionQueue.length + 1,
        });
        knownPlayers.add(player.name.trim().toLowerCase());
      }
      room.auctionFormat = AUCTION_FORMATS.full.name;
      if (room.status === 'completed' && room.auctionQueue.some((player) => !player.sold)) {
        room.status = 'waiting';
        room.currentIndex = room.auctionQueue.findIndex((player) => !player.sold);
        room.currentPlayer = room.auctionQueue[room.currentIndex] || null;
        room.lastResult = null;
        room.resultCountdown = 0;
      }
      upgradedLegacyRooms = true;
    }

    room.hostId = null;
    room.participants = (room.participants || []).map((participant) => ({ ...participant, socketId: null, connected: false }));
    room.joinRequests = (room.joinRequests || []).map((request) => ({ ...request, socketId: null }));
    ROOM_LOOKUP.set(`${room.server}:${room.code}`, room);
  }
  if (upgradedLegacyRooms) {
    const contents = JSON.stringify([...ROOM_LOOKUP.values()]);
    fs.writeFileSync(ROOM_STATE_FILE, contents);
  }
} catch (error) {
  if (error.code !== 'ENOENT') console.error('Could not restore saved auction rooms:', error);
}
const createCode = () => Array.from({ length: 6 }, () => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[randomInt(36)]).join('');
const roomChannel = (room) => `${room.server}:${room.code}`;
const persistRooms = () => {
  if (databasePool) return;
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    const contents = JSON.stringify([...ROOM_LOOKUP.values()]);
    persistChain = persistChain.then(async () => {
      await fs.promises.mkdir(DATA_DIRECTORY, { recursive: true });
      const temporaryFile = `${ROOM_STATE_FILE}.tmp`;
      await fs.promises.writeFile(temporaryFile, contents);
      await fs.promises.rename(temporaryFile, ROOM_STATE_FILE);
    }).catch((error) => console.error('Could not persist auction rooms:', error));
  }, 40);
};
const setDeadline = (room, durationMs = room.auctionTimer * 1000) => {
  room.deadlineAt = Date.now() + durationMs;
  room.timer = Math.max(0, Math.ceil(durationMs / 1000));
};

const getPublicAppUrl = () => {
  const configured = process.env.PUBLIC_APP_URL;
  if (configured) return configured.replace(/\/$/, '');
  const vercelDomain = process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL;
  return vercelDomain ? `https://${vercelDomain}` : null;
};
const roomInviteLink = (room) => `${getPublicAppUrl() || room.clientBaseUrl}/?server=${room.server}&room=${room.code}`;

const canonicalizeRoom = (room) => {
  const publicRoom = { ...room };
  delete publicRoom.joinRequests;
  return {
    ...publicRoom,
    // Keep host-only controls tied to the socket that currently owns the
    // room. Persisted isHost flags can be stale after a disconnect or restore.
    participants: room.participants.map((participant) => ({
      ...participant,
      isHost: Boolean(room.hostId && participant.socketId === room.hostId),
    })),
    inviteLink: roomInviteLink(room),
    teamSlots: room.teamSlots,
    teamStats: room.teamSlots.map((name) => room.teamData[name]),
    upNext: room.auctionQueue.filter((player) => !player.sold && player.order > (room.currentPlayer?.order || 0)).slice(0, 5),
    participantCount: room.participants.filter((participant) => participant.connected).length,
    serverTime: Date.now(),
    timer: room.deadlineAt ? Math.max(0, Math.ceil((room.deadlineAt - Date.now()) / 1000)) : room.timer,
    currentPlayer: room.currentPlayer ?? room.auctionQueue[room.currentIndex] ?? null,
  };
};

const persistRoomWithClient = async (client, room) => {
  await client.query(
    `INSERT INTO auction_rooms (server_id, room_code, room_state, updated_at)
     VALUES ($1, $2, $3::jsonb, now())
     ON CONFLICT (server_id, room_code) DO UPDATE
     SET room_state = EXCLUDED.room_state, updated_at = now()`,
    [room.server, room.code, JSON.stringify(room)],
  );
};
const insertNewRoomWithClient = async (client, room) => {
  await client.query(
    `INSERT INTO auction_rooms (server_id, room_code, room_state, updated_at)
     VALUES ($1, $2, $3::jsonb, now())`,
    [room.server, room.code, JSON.stringify(room)],
  );
};

const withRoomTransaction = async (key, action, { skipLocked = false } = {}) => {
  await ensureDatabase();
  const [serverName, roomCode] = splitRoomKey(key);
  const client = await databasePool.connect();
  let originalRoomState = null;
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT room_state FROM auction_rooms WHERE server_id = $1 AND room_code = $2 FOR UPDATE${skipLocked ? ' SKIP LOCKED' : ''}`,
      [serverName, roomCode],
    );
    // Timer workers are opportunistic. If a bid or other room action owns the
    // row, let it finish instead of queuing another timer transaction behind it.
    if (skipLocked && rows.length === 0) {
      await client.query('COMMIT');
      return null;
    }
    if (rows[0]) {
      const loadedRoom = capRoomBasePrices(rows[0].room_state);
      originalRoomState = JSON.stringify(loadedRoom);
      ROOM_LOOKUP.set(key, loadedRoom);
      expireStaleParticipants(ROOM_LOOKUP.get(key));
    }
    else ROOM_LOOKUP.delete(key);
    const pendingBroadcasts = new Set();
    let room;
    await roomTransactionContext.run(pendingBroadcasts, async () => {
      await action();
      room = ROOM_LOOKUP.get(key);
      const hasChanges = Boolean(room && JSON.stringify(room) !== originalRoomState);
      if (hasChanges) await persistRoomWithClient(client, room);
      await client.query('COMMIT');
      if (!hasChanges) pendingBroadcasts.clear();
    });
    // Publish state only after PostgreSQL confirms the commit. Clients never
    // see a sale or bid that was rolled back by a failed write.
    for (const changedRoom of pendingBroadcasts) {
      if (changedRoom === ROOM_LIST_BROADCAST) {
        emitRoomListNow();
      } else {
        const committedRoom = ROOM_LOOKUP.get(roomKeyFor(changedRoom.server, changedRoom.code));
        if (committedRoom) broadcastRoomNow(committedRoom);
      }
    }
    return room || null;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    // A failed transaction must not leave uncommitted state in this process.
    try {
      const { rows } = await client.query(
        'SELECT room_state FROM auction_rooms WHERE server_id = $1 AND room_code = $2',
        [serverName, roomCode],
      );
      if (rows[0]) ROOM_LOOKUP.set(key, capRoomBasePrices(rows[0].room_state));
      else ROOM_LOOKUP.delete(key);
    } catch {
      ROOM_LOOKUP.delete(key);
    }
    throw error;
  } finally {
    client.release();
  }
};

const roomListsFromDatabase = async () => {
  await ensureDatabase();
  const { rows } = await databasePool.query('SELECT room_state FROM auction_rooms ORDER BY updated_at DESC');
  const makeList = (serverName) => rows.map(({ room_state: room }) => room)
    .filter((room) => room.server === serverName && room.status !== 'completed')
    .map(summarizeRoom)
    .filter((room) => room.participants > 0);
  return { server1: makeList('1'), server2: makeList('2') };
};

const isParticipantOnline = (participant, now = Date.now()) => participant.connected
  && Number.isFinite(Date.parse(participant.lastSeenAt))
  && now - Date.parse(participant.lastSeenAt) < PRESENCE_TTL_MS;

const summarizeRoom = (room) => ({
  code: room.code,
  name: room.auctionName,
  status: room.status,
  participants: (room.participants || []).filter(isParticipantOnline).length,
  maxParticipants: room.maxParticipants,
  host: room.hostName,
  inviteLink: roomInviteLink(room),
});

const expireStaleParticipants = (room) => {
  const now = Date.now();
  for (const participant of room.participants || []) {
    if (participant.connected && !isParticipantOnline(participant, now)) {
      participant.connected = false;
      participant.socketId = null;
      participant.isHost = false;
    }
  }
  if (!room.participants.some((participant) => participant.isHost && participant.connected)) {
    const nextHost = room.participants.find((participant) => isParticipantOnline(participant, now));
    room.participants.forEach((participant) => { participant.isHost = participant === nextHost; });
    room.hostId = nextHost?.socketId || null;
    if (nextHost) room.hostName = nextHost.name;
  }
};

const runDatabaseSocketEvent = async (socket, event, args, handler) => {
  await ensureDatabase();
  const payload = args[0] || {};
  const postTransactionTasks = [];
  const collectPostTransactionTask = (result) => {
    if (result && typeof result.then === 'function') postTransactionTasks.push(result);
  };
  if (event === 'request-room-list') {
    socket.emit('rooms:list', await roomListsFromDatabase());
    return;
  }

  let key = payload.roomCode
    ? roomKeyFor(payload.server, payload.roomCode)
    : socketRoomKeys.get(socket.id);
  if (event === 'create-room') {
    const pendingBroadcasts = new Set();
    const existingRoomKeys = new Set(ROOM_LOOKUP.keys());
    await roomTransactionContext.run(pendingBroadcasts, async () => {
      collectPostTransactionTask(handler(...args));
      // A host can own multiple rooms. Select the room created by this event,
      // rather than the first room already associated with this socket.
      const room = [...ROOM_LOOKUP.entries()]
        .find(([roomKey, item]) => !existingRoomKeys.has(roomKey) && item.hostId === socket.id)?.[1];
      if (!room) return;
      const client = await databasePool.connect();
      try {
        await client.query('BEGIN');
        await insertNewRoomWithClient(client, room);
        await client.query('COMMIT');
        key = roomKeyFor(room.server, room.code);
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        ROOM_LOOKUP.delete(roomKeyFor(room.server, room.code));
        socket.leave(roomChannel(room));
        throw error;
      } finally {
        client.release();
      }
    });
    for (const room of pendingBroadcasts) {
      if (room === ROOM_LIST_BROADCAST) emitRoomListNow();
      else broadcastRoomNow(room);
    }
  } else if (key) {
    await withRoomTransaction(key, () => {
      // Vercel may freeze this function between requests, so the process timer
      // below cannot be the only thing that advances an auction. Participants
      // poll room state while the auction is open; process expired deadlines
      // under the same row lock before returning that state.
      if (event === 'request-room-state') collectPostTransactionTask(tickAuctionRoom(ROOM_LOOKUP.get(key)));
      collectPostTransactionTask(handler(...args));
    });
  } else {
    collectPostTransactionTask(handler(...args));
  }

  if (key) socketRoomKeys.set(socket.id, key);
  const room = key ? ROOM_LOOKUP.get(key) : [...ROOM_LOOKUP.values()].find((item) => item.hostId === socket.id);
  if (room && !key) {
    const client = await databasePool.connect();
    try {
      await client.query('BEGIN');
      await persistRoomWithClient(client, room);
      await client.query('COMMIT');
      socketRoomKeys.set(socket.id, roomKeyFor(room.server, room.code));
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
  await Promise.all(postTransactionTasks);
};

const broadcastRoomNow = (room) => {
  persistRooms();
  io.to(roomChannel(room)).emit('room:state', canonicalizeRoom(room));
  const hostSocket = io.sockets.sockets.get(room.hostId);
  if (hostSocket) hostSocket.emit('room:join-requests', { roomCode: room.code, requests: room.joinRequests || [] });
};
const broadcastRoom = (room) => {
  const pendingBroadcasts = roomTransactionContext.getStore();
  if (pendingBroadcasts) {
    pendingBroadcasts.add(room);
    return;
  }
  broadcastRoomNow(room);
};

const updateCompletedRoomAiResult = async (key, standings, errorMessage) => {
  const updateRoom = () => {
    const room = ROOM_LOOKUP.get(key);
    if (!room || room.status !== 'completed' || !room.finalResult) return;

    if (errorMessage) {
      room.finalResult.aiStatus = 'error';
      room.finalResult.aiError = errorMessage;
    } else {
      room.finalResult.squadStandings = standings;
      room.finalResult.aiStatus = 'completed';
      room.finalResult.aiError = null;
    }
    broadcastRoom(room);
  };

  if (databasePool) await withRoomTransaction(key, updateRoom);
  else updateRoom();
};

const SQUAD_ANALYSIS_TASKS = new Map();
const startSquadAnalysis = (room) => {
  const key = roomKeyFor(room.server, room.code);
  const existingTask = SQUAD_ANALYSIS_TASKS.get(key);
  if (existingTask) return existingTask;

  const task = (async () => {
    try {
      const standings = analyzeSquadStandings(room.finalResult.standings);
      await updateCompletedRoomAiResult(key, standings, null);
    } catch (error) {
      console.error(`Local squad ranking failed for room ${room.code}:`, error.message);
      await updateCompletedRoomAiResult(key, null, error.message || 'Local squad analysis failed.');
    }
  })();
  SQUAD_ANALYSIS_TASKS.set(key, task);
  task.then(
    () => { if (SQUAD_ANALYSIS_TASKS.get(key) === task) SQUAD_ANALYSIS_TASKS.delete(key); },
    () => { if (SQUAD_ANALYSIS_TASKS.get(key) === task) SQUAD_ANALYSIS_TASKS.delete(key); },
  );
  return task;
};

const addActivity = (room, activity) => {
  room.activity.unshift({ ...activity, at: new Date().toISOString() });
  room.activity = room.activity.slice(0, 30);
};

const advancePlayer = (room) => {
  const nextIndex = room.currentIndex + 1;
  if (nextIndex >= room.auctionQueue.length) {
    room.currentIndex = room.auctionQueue.length;
    room.currentPlayer = null;
    const validation = validateAndBuildResults(room);
    if (validation.result) {
      room.status = 'completed';
      room.finalResult = room.finalResult || validation.result;
      room.finalResult.aiStatus = 'pending';
      room.finalResult.aiError = null;
    } else {
      room.status = 'auction in progress';
      room.completionError = validation.error;
    }
    room.lastResult = null;
    room.resultCountdown = 0;
    room.resultDeadlineAt = null;
    room.deadlineAt = null;
    addActivity(room, { type: 'completed', message: 'The auction queue is complete.' });
    broadcastRoom(room);
    emitRoomList();
    return validation.result ? startSquadAnalysis(room) : undefined;
  }

  room.currentIndex = nextIndex;
  room.currentPlayer = room.auctionQueue[nextIndex] ?? null;
  if (room.currentPlayer) room.currentPlayer.status = 'nominated';
  room.currentBid = room.currentPlayer?.basePrice || 0;
  room.highestBidder = null;
  room.highestBidTeam = null;
  room.bidHistory = [];
  room.lastResult = null;
  room.resultCountdown = 0;
  room.resultDeadlineAt = null;
  setDeadline(room);
  room.timerExpired = false;
  addActivity(room, { type: 'nominated', message: `${room.currentPlayer.name} is up for auction.` });
  broadcastRoom(room);
};

const finalizePlayer = (room, type) => {
  const player = room.currentPlayer;
  if (!player || player.sold || room.lastResult) return false;

  if (type === 'sold') {
    const team = room.teamData[room.highestBidTeam];
    if (!room.highestBidder || !team || team.remaining < room.currentBid) return false;
    if (isOverseas(player) && team.players.filter(isOverseas).length >= (room.overseasLimit || OVERSEAS_LIMITS[room.squadLimit] || 4)) return false;
    player.sold = true;
    player.status = 'sold';
    player.soldTo = team.name;
    player.soldPrice = room.currentBid;
    team.players.push({ ...player, price: room.currentBid });
    team.spent += room.currentBid;
    team.remaining = team.budget - team.spent;
    team.highestPurchase = Math.max(team.highestPurchase, room.currentBid);
    room.lastResult = { type: 'sold', player: player.name, team: team.name, price: room.currentBid };
    addActivity(room, { type: 'sold', message: `${player.name} sold to ${team.name} for ${room.currentBid} Cr.`, team: team.name, amount: room.currentBid });
  } else {
    player.sold = true;
    player.status = 'unsold';
    player.soldTo = null;
    room.lastResult = { type: 'unsold', player: player.name };
    addActivity(room, { type: 'unsold', message: `${player.name} went unsold.` });
  }

  room.resultCountdown = 3;
  room.resultDeadlineAt = Date.now() + 3000;
  room.deadlineAt = null;
  room.timer = 0;
  return true;
};

const ROOM_LIST_BROADCAST = Symbol('room-list-broadcast');
const emitRoomListNow = () => {
  const payload = {
    server1: [...ROOM_LOOKUP.values()]
      .filter((room) => room.server === '1' && room.status !== 'completed')
      .map(summarizeRoom)
      .filter((room) => room.participants > 0),
    server2: [...ROOM_LOOKUP.values()]
      .filter((room) => room.server === '2' && room.status !== 'completed')
      .map(summarizeRoom)
      .filter((room) => room.participants > 0),
  };

  io.emit('rooms:list', payload);
  return payload;
};
const emitRoomList = () => {
  const pendingBroadcasts = roomTransactionContext.getStore();
  if (pendingBroadcasts) {
    pendingBroadcasts.add(ROOM_LIST_BROADCAST);
    return null;
  }
  return emitRoomListNow();
};

const ensureParticipant = (room, socket, userName, profileId) => {
  const existing = room.participants.find((participant) => participant.profileId === profileId);
  if (existing) {
    const now = Date.now();
    const lastSeenAt = Date.parse(existing.lastSeenAt || '');
    existing.socketId = socket.id;
    existing.connected = true;
    if (!Number.isFinite(lastSeenAt) || now - lastSeenAt >= 15_000) {
      existing.lastSeenAt = new Date(now).toISOString();
    }
    existing.name = userName || existing.name;
    if (existing.isHost) room.hostId = socket.id;
    return existing;
  }

  const participant = {
    socketId: socket.id,
    connected: true,
    lastSeenAt: new Date().toISOString(),
    profileId,
    name: userName || `Player ${room.participants.length + 1}`,
    ready: false,
    isHost: room.participants.length === 0,
    purse: room.startingPurse,
    team: null,
  };

  room.participants.push(participant);
  if (room.participants.length === 1) {
    room.hostId = socket.id;
    room.hostName = participant.name;
  }

  return participant;
};

const getRoomBySocket = (socketId) => [...ROOM_LOOKUP.values()].find((room) => room.participants.some((participant) => participant.socketId === socketId));

app.use(express.json());
app.get('/api/health', async (_req, res) => {
  if (databasePool) {
    try {
      await ensureDatabase();
      await databasePool.query('SELECT 1');
      const { rows } = await databasePool.query('SELECT COUNT(*)::int AS count FROM auction_rooms');
      return res.json({ status: 'ok', rooms: rows[0].count, storage: 'postgres' });
    } catch (error) {
      console.error('Health check failed:', { code: error.code || null, name: error.name });
      return res.status(503).json({ status: 'error', message: 'Room storage is unavailable.' });
    }
  }
  return res.json({ status: 'ok', rooms: ROOM_LOOKUP.size, storage: 'local' });
});
app.get('/api/rooms', async (_req, res) => {
  if (!databasePool) return res.json(emitRoomList());
  try {
    return res.json(await roomListsFromDatabase());
  } catch (error) {
    console.error('Room list request failed:', { code: error.code || null, name: error.name });
    return res.status(503).json({ message: 'Room list is temporarily unavailable.' });
  }
});
app.get('/api/room-state', async (req, res) => {
  const key = roomKeyFor(req.query.server, req.query.room);
  try {
    let room = ROOM_LOOKUP.get(key);
    if (databasePool) {
      await ensureDatabase();
      const [serverName, roomCode] = splitRoomKey(key);
      const { rows } = await databasePool.query(
        'SELECT room_state FROM auction_rooms WHERE server_id = $1 AND room_code = $2',
        [serverName, roomCode],
      );
      room = rows[0]?.room_state || null;
    }
    if (!room) return res.status(404).json({ message: 'Room not found.' });
    res.set('Cache-Control', 'no-store');
    const profileId = String(req.query.profileId || '');
    const participant = room.participants?.find((item) => item.profileId === profileId);
    return res.json({
      room: canonicalizeRoom(room),
      joinRequests: participant?.isHost ? (room.joinRequests || []) : [],
    });
  } catch (error) {
    console.error('Room state request failed:', { code: error.code || null, name: error.name });
    return res.status(503).json({ message: 'Room state is temporarily unavailable.' });
  }
});
app.get('/api/players', (_req, res) => res.json({ setName: PLAYER_SET_DATA.setName, total: PLAYER_POOL.length, players: PLAYER_POOL }));
app.get('/api/teams', (_req, res) => res.json({ teams: TEAM_SLOTS.map((team, index) => ({
  id: index + 1,
  name: team,
  captain: 'TBC',
  purse: 120,
  spent: 0,
  remaining: 120,
  players: 0,
  foreignPlayers: 0,
})), server: 'PSL 11' }));
if (process.env.NODE_ENV === 'production' && !process.env.VERCEL) {
  const distDirectory = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dist');
  app.use(express.static(distDirectory, { index: false, maxAge: '1h' }));
  app.get('/{*path}', (_req, res, next) => {
    res.sendFile(path.join(distDirectory, 'index.html'), (error) => {
      if (error) next(error);
    });
  });
}

io.on('connection', (socket) => {
  if (databasePool) {
    const on = socket.on.bind(socket);
    socket.on = (event, handler) => {
      on(event, (...args) => {
        runDatabaseSocketEvent(socket, event, args, handler).catch((error) => {
          console.error(`Database room event failed (${event}, code ${error.code || 'unknown'}):`, error.message);
          const transient = /^(08|53|57|40)/.test(String(error.code || ''))
            || ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE'].includes(error.code)
            || error.name === 'TimeoutError';
          socket.emit('room:error', transient
            ? { code: 'ROOM_STORAGE_UNAVAILABLE', message: 'Room storage is temporarily unavailable. Your last committed auction state is safe. Reconnecting…' }
            : { code: 'ROOM_REQUEST_FAILED', message: 'This room action could not be saved. Refresh the room state and try again.' });
        });
      });
      return socket;
    };
  }

  socket.on('register-profile', ({ name, profileId }) => {
    socket.data.name = String(name || 'Guest').trim();
    socket.data.profileId = String(profileId || socket.id);
  });

  socket.on('request-room-list', () => {
    emitRoomList();
  });

  socket.on('request-room-state', ({ server, roomCode, profileId }) => {
    const room = ROOM_LOOKUP.get(roomKeyFor(server, roomCode));
    if (!room) return;
    const participant = room.participants.find((item) => item.profileId === (profileId || socket.data.profileId));
    if (!participant) return;
    const restored = ensureParticipant(room, socket, socket.data.name || participant.name, participant.profileId);
    if (restored.isHost) room.hostId = socket.id;
    if (!room.hostId) {
      room.participants.forEach((item) => { item.isHost = false; });
      restored.isHost = true;
      room.hostId = socket.id;
      room.hostName = restored.name;
    }
    socket.join(roomChannel(room));
    socket.emit('room:state', canonicalizeRoom(room));
    if (room.hostId === socket.id) socket.emit('room:join-requests', { roomCode: room.code, requests: room.joinRequests || [] });
  });

  socket.on('preview-room', ({ server, roomCode, userName, profileId }) => {
    const key = `${String(server || '1')}:${String(roomCode || '').trim().toUpperCase()}`;
    const room = ROOM_LOOKUP.get(key);
    if (!room) {
      socket.emit('room:error', { message: 'Room not found. Please check the invite link or room code.' });
      return;
    }

    const participantId = String(profileId || socket.data.profileId || socket.id);
    const existing = room.participants.find((participant) => participant.profileId === participantId);
    if (existing) {
      socket.join(roomChannel(room));
      const participant = ensureParticipant(room, socket, userName || socket.data.name || existing.name, participantId);
      if (room.hostId === null && participant.isHost) room.hostId = socket.id;
      broadcastRoom(room);
      emitRoomList();
      return;
    }

    const pendingRequest = (room.joinRequests || []).find((request) => request.profileId === participantId);
    if (pendingRequest) {
      pendingRequest.socketId = socket.id;
      persistRooms();
      socket.emit('room:join-request:sent', { roomCode: room.code, requestId: pendingRequest.id, team: pendingRequest.team });
    }
    socket.emit('room:preview', {
      code: room.code,
      server: room.server,
      auctionName: room.auctionName,
      status: room.status,
      auctionFormat: room.auctionFormat,
      currentPlayer: room.currentPlayer,
      currentIndex: room.currentIndex,
      participantCount: room.participants.filter((participant) => participant.connected).length,
      maxParticipants: room.maxParticipants,
      teamSlots: room.teamSlots,
      teamStats: room.teamSlots.map((name) => room.teamData[name]),
      participants: room.participants.map(({ profileId: id, name, team, isHost, connected }) => ({ profileId: id, name, team, isHost, connected })),
      inviteLink: roomInviteLink(room),
      pendingRequest: pendingRequest ? { id: pendingRequest.id, team: pendingRequest.team } : null,
    });
  });

  socket.on('request-room-join', ({ server, roomCode, team, userName, profileId }) => {
    const key = `${String(server || '1')}:${String(roomCode || '').trim().toUpperCase()}`;
    const room = ROOM_LOOKUP.get(key);
    if (!room) {
      socket.emit('room:error', { message: 'Room not found. Please check the invite link or room code.' });
      return;
    }
    if (room.status === 'completed') {
      socket.emit('room:error', { message: 'This auction is complete. Open it in read-only results mode.' });
      return;
    }
    const participantId = String(profileId || socket.data.profileId || socket.id);
    if (room.participants.some((participant) => participant.profileId === participantId)) {
      socket.emit('room:error', { message: 'You are already a participant in this room. Reopen the invite to restore your session.' });
      return;
    }
    if (room.participants.filter((participant) => participant.connected).length >= room.maxParticipants) {
      socket.emit('room:error', { message: 'This room is full. Ask the host for a place or try another room.' });
      return;
    }
    if (!room.teamSlots.includes(team)) {
      socket.emit('room:error', { message: 'Choose an available team before requesting to join.' });
      return;
    }
    if (room.participants.some((participant) => participant.team === team)) {
      socket.emit('room:error', { message: 'That team was just selected. Refresh the room preview and choose another.' });
      return;
    }

    const participant = ensureParticipant(room, socket, String(userName || socket.data.name || 'Guest').trim(), participantId);
    participant.team = team;
    participant.isHost = false;
    socket.join(roomChannel(room));
    addActivity(room, { type: 'joined', message: `${participant.name} joined as ${team}.`, team });
    broadcastRoom(room);
    emitRoomList();
  });

  socket.on('approve-room-join', ({ server, roomCode, requestId }) => {
    const room = ROOM_LOOKUP.get(`${server}:${roomCode}`);
    if (!room || room.hostId !== socket.id || room.status === 'completed') return;
    const requestIndex = (room.joinRequests || []).findIndex((request) => request.id === requestId);
    if (requestIndex < 0) return;
    const request = room.joinRequests[requestIndex];
    const joiningSocket = io.sockets.sockets.get(request.socketId);
    if (!joiningSocket?.connected && !databasePool) {
      socket.emit('room:error', { message: `${request.name} disconnected. Ask them to reopen the invite and send the request again.` });
      return;
    }
    if (room.participants.filter((participant) => participant.connected).length >= room.maxParticipants) {
      socket.emit('room:error', { message: 'The room is full. Remove a participant before approving this request.' });
      return;
    }
    if (!room.teamSlots.includes(request.team) || room.participants.some((participant) => participant.team === request.team)) {
      socket.emit('room:error', { message: `${request.team} is no longer available. Ask ${request.name} to select another team.` });
      room.joinRequests.splice(requestIndex, 1);
      joiningSocket.emit('room:join-request:declined', { message: `${request.team} is no longer available. Choose another team and request again.` });
      broadcastRoom(room);
      return;
    }

    const participant = joiningSocket
      ? ensureParticipant(room, joiningSocket, request.name, request.profileId)
      : {
        socketId: null,
        connected: false,
        profileId: request.profileId,
        name: request.name,
        ready: false,
        isHost: false,
        purse: room.startingPurse,
        team: request.team,
      };
    participant.team = request.team;
    if (!room.participants.some((item) => item.profileId === request.profileId)) room.participants.push(participant);
    if (joiningSocket) joiningSocket.join(roomChannel(room));
    room.joinRequests.splice(requestIndex, 1);
    addActivity(room, { type: 'participant-joined', message: `${request.name} joined as ${request.team}.` });
    broadcastRoom(room);
    emitRoomList();
  });

  socket.on('decline-room-join', ({ server, roomCode, requestId }) => {
    const room = ROOM_LOOKUP.get(`${server}:${roomCode}`);
    if (!room || room.hostId !== socket.id) return;
    const requestIndex = (room.joinRequests || []).findIndex((request) => request.id === requestId);
    if (requestIndex < 0) return;
    const [request] = room.joinRequests.splice(requestIndex, 1);
    io.sockets.sockets.get(request.socketId)?.emit('room:join-request:declined', { message: 'The host declined your request to join.' });
    broadcastRoom(room);
  });

  socket.on('create-room', (payload) => {
    const server = String(payload?.server || '1');
    const roomName = String(payload?.auctionName || 'PSL Auction').trim() || 'PSL Auction';
    // New rooms always use the complete ordered set sequence, including when an
    // older browser still submits a cached sprint format value.
    const squadLimit = [5, 11].includes(Number(payload?.squadSize)) ? Number(payload.squadSize) : 11;
    const format = { ...AUCTION_FORMATS.full, squadLimit, startingPurse: squadLimit === 5 ? 60 : 90 };
    const maxParticipants = Math.max(2, Math.min(8, Number(payload?.maxParticipants || 8)));
    const auctionTimer = 10;
    const bidIncrement = Number(payload?.bidIncrement || 1);
    const teamCount = Math.max(2, Math.min(8, Number(payload?.teams || 8)));
    const participantLimit = Math.max(2, Math.min(teamCount, maxParticipants));
    const playerPool = format.playerCount ? PLAYER_POOL.slice(0, format.playerCount) : PLAYER_POOL;

    let roomCode = createCode();
    while (ROOM_LOOKUP.has(`${server}:${roomCode}`)) {
      roomCode = createCode();
    }

    const room = {
      code: roomCode,
      server,
      auctionName: roomName,
      status: 'waiting',
      maxParticipants: participantLimit,
      teams: teamCount,
      auctionFormat: format.name,
      squadLimit: format.squadLimit,
      overseasLimit: OVERSEAS_LIMITS[format.squadLimit],
      startingPurse: format.startingPurse,
      bidIncrement,
      auctionTimer,
      privateRoom: Boolean(payload?.privateRoom),
      isAutoPick: Boolean(payload?.isAutoPick),
      clientBaseUrl: resolveClientBaseUrl(payload?.clientBaseUrl),
      teamSlots: TEAM_SLOTS.slice(0, teamCount),
      teamData: Object.fromEntries(TEAM_SLOTS.slice(0, teamCount).map((name) => [name, {
        name,
        captain: 'TBC',
        budget: format.startingPurse,
        spent: 0,
        remaining: format.startingPurse,
        players: [],
        highestPurchase: 0,
      }])),
      hostId: socket.id,
      hostName: socket.data.name || 'Host',
      createdAt: new Date().toISOString(),
      participants: [],
      joinRequests: [],
      readyPlayers: [],
      auctionQueue: playerPool.map((player, index) => ({ ...player, sold: false, status: 'available', soldTo: null, order: index + 1 })),
      currentIndex: 0,
      currentPlayer: null,
      currentBid: 0,
      highestBidder: null,
      bidHistory: [],
      activity: [],
      lastResult: null,
      timer: auctionTimer,
      timerExpired: false,
      resultCountdown: 0,
    };

    socket.join(roomChannel(room));
    ensureParticipant(room, socket, socket.data.name || 'Host', socket.data.profileId || socket.id);
    room.participants[0].isHost = true;
    room.currentPlayer = room.auctionQueue[0] || null;
    ROOM_LOOKUP.set(`${server}:${room.code}`, room);
    emitRoomList();
    broadcastRoom(room);
  });

  socket.on('join-room', ({ server, roomCode, userName, profileId }) => {
    const key = `${String(server || '1')}:${String(roomCode || '').trim().toUpperCase()}`;
    const room = ROOM_LOOKUP.get(key);

    if (!room) {
      socket.emit('room:error', { message: 'Room not found. Please check the server and code.' });
      return;
    }

    const participantId = String(profileId || socket.data.profileId || socket.id);
    const existing = room.participants.find((participant) => participant.profileId === participantId);
    if (!existing && room.status !== 'completed') {
      socket.emit('room:error', { message: 'Preview the room and send a join request. The host must approve it before you enter.' });
      return;
    }
    const connectedCount = room.participants.filter((participant) => participant.connected && participant.profileId !== participantId).length;
    if (room.status !== 'completed' && connectedCount >= room.maxParticipants && !existing) {
      socket.emit('room:error', { message: 'This room is full. Try another room or server.' });
      return;
    }

    socket.join(roomChannel(room));
    const participant = ensureParticipant(room, socket, userName || socket.data.name || 'Guest', participantId);
    if (!participant.isHost && room.participants.length > 0 && room.hostId) {
      participant.isHost = false;
    }

    if (room.hostId === null) {
      const savedHost = room.participants.find((item) => item.isHost);
      if (savedHost?.socketId) {
        room.hostId = savedHost.socketId;
      } else if (!savedHost) {
        room.participants.forEach((item) => { item.isHost = false; });
        participant.isHost = true;
        room.hostId = socket.id;
        room.hostName = participant.name;
      }
    }
    broadcastRoom(room);
    emitRoomList();
  });

  socket.on('select-team', ({ roomCode, server, team }) => {
    const room = ROOM_LOOKUP.get(`${server}:${roomCode}`);
    if (!room) return;
    if (room.status === 'completed') {
      socket.emit('room:error', { message: 'Completed rooms are read-only.' });
      return;
    }

    const participant = room.participants.find((item) => item.socketId === socket.id);
    if (!participant) return;
    if (!room.teamSlots.includes(team)) {
      socket.emit('room:error', { message: 'That team is not available in this room.' });
      return;
    }

    const selectedByAnother = room.participants.some((item) => item.team === team && item.profileId !== participant.profileId);
    if (selectedByAnother) {
      socket.emit('room:error', { message: 'That team has already been selected. Choose another available team.' });
      return;
    }

    participant.team = team;
    broadcastRoom(room);
  });

  socket.on('save-playing-xi', ({ roomCode, server, selection }) => {
    const room = ROOM_LOOKUP.get(roomKeyFor(server, roomCode));
    if (!room) {
      socket.emit('room:error', { message: 'Auction room not found.' });
      return;
    }
    const participant = room.participants.find((item) => item.socketId === socket.id);
    if (!participant?.team || !room.teamData[participant.team]) {
      socket.emit('room:error', { message: 'Join with a franchise team before editing its Playing XI.' });
      return;
    }

    const team = room.teamData[participant.team];
    const validation = validatePlayingXI(selection, team.players);
    if (validation.error) {
      socket.emit('room:error', { message: validation.error });
      return;
    }

    team.playingXI = { ...validation.lineup, updatedAt: new Date().toISOString() };
    broadcastRoom(room);
    socket.emit('playing-xi:saved', { team: team.name, lineup: team.playingXI });
  });

  socket.on('toggle-ready', ({ roomCode, server }) => {
    const room = ROOM_LOOKUP.get(`${server}:${roomCode}`);
    if (!room) return;

    const participant = room.participants.find((item) => item.socketId === socket.id);
    if (!participant) return;

    participant.ready = !participant.ready;
    broadcastRoom(room);
  });

  socket.on('start-auction', ({ roomCode, server }) => {
    const room = ROOM_LOOKUP.get(`${server}:${roomCode}`);
    if (!room) return;
    const host = room.participants.find((item) => item.socketId === socket.id);
    if (!host || room.hostId !== socket.id) {
      socket.emit('room:error', { message: 'Only the host can start the auction.' });
      return;
    }
    if (room.status !== 'waiting') {
      socket.emit('room:error', { message: 'This auction has already started or is completed.' });
      return;
    }
    if (!host.team) {
      socket.emit('room:error', { message: 'Select your own team before starting the auction.' });
      return;
    }
    if (!room.currentPlayer) {
      socket.emit('room:error', { message: 'There are no players remaining in the auction queue.' });
      return;
    }

    room.status = 'auction in progress';
    const firstAvailableIndex = room.auctionQueue.findIndex((player) => !player.sold);
    room.currentIndex = firstAvailableIndex >= 0 ? firstAvailableIndex : room.auctionQueue.length;
    room.currentPlayer = room.auctionQueue[room.currentIndex] ?? null;
    if (room.currentPlayer) room.currentPlayer.status = 'nominated';
    room.currentBid = room.currentPlayer?.basePrice || 0;
    room.highestBidder = null;
    setDeadline(room);
    room.timerExpired = false;
    room.bidHistory = [];
    room.lastResult = null;
    room.resultCountdown = 0;
    addActivity(room, { type: 'nominated', message: `${room.currentPlayer.name} is up for auction.` });
    broadcastRoom(room);
  });

  socket.on('place-bid', ({ roomCode, server, amount }) => {
    const room = ROOM_LOOKUP.get(`${server}:${roomCode}`);
    if (!room || room.status !== 'auction in progress') return;

    const participant = room.participants.find((item) => item.socketId === socket.id);
    if (!participant) return;
    if (!participant.team || !room.teamData[participant.team]) {
      socket.emit('room:error', { message: 'Select a team before placing bids.' });
      return;
    }
    if (room.highestBidTeam === participant.team) {
      socket.emit('room:error', { message: 'Your team placed the latest bid. Wait for another team to bid before bidding again.' });
      return;
    }
    if (!room.currentPlayer || room.currentPlayer.sold || room.lastResult) {
      socket.emit('room:error', { message: 'This player is no longer accepting bids.' });
      return;
    }
    if (room.timerExpired || !room.deadlineAt || Date.now() >= room.deadlineAt) {
      socket.emit('room:error', { message: 'The bidding timer has expired. The player is being finalized automatically.' });
      return;
    }

    const numericAmount = Number(amount);
    const minimumBid = (room.currentBid || room.currentPlayer?.basePrice || 0) + room.bidIncrement;
    if (!Number.isFinite(numericAmount) || numericAmount < minimumBid) {
      socket.emit('room:error', { message: `Bid must be at least ${minimumBid} crore.` });
      return;
    }
    if (numericAmount > room.teamData[participant.team].remaining) {
      socket.emit('room:error', { message: `${participant.team} has only ${room.teamData[participant.team].remaining} crore remaining.` });
      return;
    }
    if (room.teamData[participant.team].players.length >= room.squadLimit) {
      socket.emit('room:error', { message: `${participant.team} has reached its ${room.squadLimit}-player squad limit.` });
      return;
    }
    const overseasLimit = room.overseasLimit || OVERSEAS_LIMITS[room.squadLimit] || 4;
    if (isOverseas(room.currentPlayer) && room.teamData[participant.team].players.filter(isOverseas).length >= overseasLimit) {
      socket.emit('room:error', { message: `Your team has reached its maximum of ${overseasLimit} overseas players.` });
      return;
    }

    room.currentBid = numericAmount;
    room.highestBidder = participant.name;
    room.highestBidTeam = participant.team;
    setDeadline(room);
    room.bidHistory.unshift({ name: participant.name, team: participant.team, amount: numericAmount, at: new Date().toISOString() });
    room.bidHistory = room.bidHistory.slice(0, 30);
    addActivity(room, { type: 'bid', message: `${participant.team} bid ${numericAmount} Cr for ${room.currentPlayer.name}.`, team: participant.team, amount: numericAmount });
    broadcastRoom(room);
  });

  socket.on('mark-sold', ({ roomCode, server }) => {
    const room = ROOM_LOOKUP.get(`${server}:${roomCode}`);
    if (!room || room.hostId !== socket.id || room.status !== 'auction in progress') return;
    if (!room.currentPlayer || !room.highestBidder || !room.teamData[room.highestBidTeam]) {
      socket.emit('room:error', { message: 'A player can only be sold after a valid bid.' });
      return;
    }
    if (!finalizePlayer(room, 'sold')) {
      socket.emit('room:error', { message: 'This player has already been finalized.' });
      return;
    }
    broadcastRoom(room);
  });

  socket.on('mark-unsold', ({ roomCode, server }) => {
    const room = ROOM_LOOKUP.get(`${server}:${roomCode}`);
    if (!room || room.hostId !== socket.id || room.status !== 'auction in progress') return;
    if (!finalizePlayer(room, 'unsold')) {
      socket.emit('room:error', { message: 'This player has already been finalized.' });
      return;
    }
    broadcastRoom(room);
  });

  socket.on('next-player', ({ roomCode, server }) => {
    const room = ROOM_LOOKUP.get(`${server}:${roomCode}`);
    if (!room) return;
    const host = room.participants.find((item) => item.socketId === socket.id);
    if (!host || room.hostId !== socket.id) {
      socket.emit('room:error', { message: 'Only the host can nominate the next player.' });
      return;
    }

    if (room.lastResult) {
      socket.emit('room:error', { message: 'Please wait for the 3-second result announcement before moving on.' });
      return;
    }
    if (room.currentPlayer && !room.lastResult && room.currentBid > (room.currentPlayer.basePrice || 0)) {
      socket.emit('room:error', { message: 'Finalize this player as sold or unsold before moving on.' });
      return;
    }
    if (room.currentPlayer && !room.lastResult) {
      finalizePlayer(room, 'unsold');
      broadcastRoom(room);
      return;
    }
    return advancePlayer(room);
  });

  socket.on('pause-auction', ({ roomCode, server }) => {
    const room = ROOM_LOOKUP.get(`${server}:${roomCode}`);
    if (!room || room.hostId !== socket.id) return;
    room.pausedRemainingMs = room.deadlineAt ? Math.max(0, room.deadlineAt - Date.now()) : room.timer * 1000;
    room.deadlineAt = null;
    room.timer = Math.ceil(room.pausedRemainingMs / 1000);
    room.status = 'paused';
    broadcastRoom(room);
  });

  socket.on('resume-auction', ({ roomCode, server }) => {
    const room = ROOM_LOOKUP.get(`${server}:${roomCode}`);
    if (!room || room.hostId !== socket.id) return;
    room.status = 'auction in progress';
    setDeadline(room, room.pausedRemainingMs ?? room.auctionTimer * 1000);
    room.pausedRemainingMs = null;
    broadcastRoom(room);
  });

  socket.on('end-auction', async ({ roomCode, server }) => {
    const room = ROOM_LOOKUP.get(`${server}:${roomCode}`);
    if (!room || room.hostId !== socket.id) return;
    const canRetryAi = room.status === 'completed'
      && room.finalResult
      && !['pending', 'completed'].includes(room.finalResult.aiStatus);
    if (!['auction in progress', 'paused'].includes(room.status) && !canRetryAi) {
      socket.emit('room:error', { message: 'The host can finish an auction after all teams complete their squads.' });
      return;
    }
    if (canRetryAi) {
      room.finalResult.aiStatus = 'pending';
      room.finalResult.aiError = null;
      broadcastRoom(room);
      await startSquadAnalysis(room);
      return;
    }
    const validation = validateAndBuildResults(room);
    if (validation.error) { socket.emit('room:error', { message: validation.error }); return; }
    room.status = 'completed';
    room.finalResult = { ...validation.result, aiStatus: 'pending', aiError: null };
    room.lastResult = null;
    room.resultCountdown = 0;
    room.deadlineAt = null;
    broadcastRoom(room);
    await startSquadAnalysis(room);
  });

  socket.on('leave-room', ({ roomCode, server }) => {
    const room = ROOM_LOOKUP.get(`${server}:${roomCode}`);
    if (!room) return;

    const participant = room.participants.find((item) => item.socketId === socket.id);
    if (participant) { participant.connected = false; participant.socketId = null; }
    if (room.hostId === socket.id) {
      const newHost = room.participants.find((item) => item.connected);
      room.hostId = newHost?.socketId || null;
      room.participants.forEach((item) => { item.isHost = item === newHost; });
      if (newHost) room.hostName = newHost.name;
    }
    broadcastRoom(room);
    emitRoomList();
    socket.leave(roomChannel(room));
    socket.emit('room:closed');
  });

  socket.on('disconnect', () => {
    const room = getRoomBySocket(socket.id);
    if (!room) return;

    const participant = room.participants.find((item) => item.socketId === socket.id);
    if (participant) { participant.connected = false; participant.socketId = null; }
    if (room.hostId === socket.id) {
      const nextHost = room.participants.find((item) => item.connected);
      room.hostId = nextHost?.socketId || null;
      room.participants.forEach((item) => { item.isHost = item === nextHost; });
      if (nextHost) room.hostName = nextHost.name;
    }
    broadcastRoom(room);
    emitRoomList();
  });
});

if (!process.env.VERCEL) {
  server.listen(PORT, () => {
    console.log(`PSL Auction Arena server running on ${PORT}`);
  });
}

const tickAuctionRoom = (room) => {
  if (!room || room.status !== 'auction in progress') return;
  // Recover rooms whose active player was lost during a restore or interrupted
  // write. Without this, the timer has no player to finalize and the auction
  // remains in progress forever.
  if (!room.currentPlayer) {
    const queuedPlayer = room.auctionQueue[room.currentIndex];
    if (queuedPlayer && !queuedPlayer.sold) {
      room.currentPlayer = queuedPlayer;
      room.currentPlayer.status = 'nominated';
      room.currentBid = queuedPlayer.basePrice || 0;
      room.highestBidder = null;
      room.highestBidTeam = null;
      room.bidHistory = [];
      setDeadline(room);
      room.timerExpired = false;
      addActivity(room, { type: 'nominated', message: `${queuedPlayer.name} is up for auction.` });
      broadcastRoom(room);
    } else {
      return advancePlayer(room);
    }
  }
  if (room.lastResult) {
    if (!room.resultDeadlineAt) room.resultDeadlineAt = Date.now() + Math.max(0, room.resultCountdown || 0) * 1000;
    room.resultCountdown = Math.max(0, Math.ceil((room.resultDeadlineAt - Date.now()) / 1000));
    if (room.resultCountdown === 0) return advancePlayer(room);
    else broadcastRoom(room);
    return;
  }
  if (room.timerExpired) return;
  room.timer = room.deadlineAt ? Math.max(0, Math.ceil((room.deadlineAt - Date.now()) / 1000)) : 0;
  if (room.timer === 0) {
    room.timerExpired = true;
    const finalized = finalizePlayer(room, room.highestBidder ? 'sold' : 'unsold');
    if (!finalized && room.highestBidder) {
      console.error(`Automatic sale validation failed in room ${room.code}; marking ${room.currentPlayer?.name || 'the player'} unsold.`);
      finalizePlayer(room, 'unsold');
    } else if (!finalized) {
      console.error(`Unable to automatically finalize player in room ${room.code}.`);
    }
  }
  broadcastRoom(room);
};

if (!process.env.VERCEL) setInterval(() => {
  for (const key of ROOM_LOOKUP.keys()) {
    const cachedRoom = ROOM_LOOKUP.get(key);
    if (cachedRoom?.status !== 'auction in progress') continue;
    if (databasePool) {
      if (TICKING_ROOMS.has(key)) continue;
      TICKING_ROOMS.add(key);
    let postTransactionTask;
    withRoomTransaction(key, () => {
      postTransactionTask = tickAuctionRoom(ROOM_LOOKUP.get(key));
    }, { skipLocked: true })
      .then(() => postTransactionTask)
      .catch((error) => console.error('Could not advance auction timer:', error.message))
      .finally(() => TICKING_ROOMS.delete(key));
    } else {
    Promise.resolve(tickAuctionRoom(ROOM_LOOKUP.get(key)))
      .catch((error) => console.error('Could not advance auction timer:', error.message));
    }
  }
}, 1000);

export default server;
