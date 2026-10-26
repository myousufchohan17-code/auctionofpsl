import 'dotenv/config';
import express from 'express';
import http from 'http';
import os from 'os';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import pg from 'pg';

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  path: '/api/socket.io',
  addTrailingSlash: false,
  cors: {
    origin: '*',
    methods: ['GET', 'POST'],
  },
});

const PORT = Number(process.env.PORT || 3001);
if (process.env.VERCEL && !process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL must be configured for the Vercel deployment.');
}
const ROOM_LOOKUP = new Map();
const DATA_DIRECTORY = path.join(path.dirname(fileURLToPath(import.meta.url)), 'data');
const ROOM_STATE_FILE = path.join(DATA_DIRECTORY, 'rooms.json');
const { Pool } = pg;
const databasePool = process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL, max: 5, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 10_000 })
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
  basePrice: Number(player.basePrice) || 5,
}));

try {
  const savedRooms = JSON.parse(fs.readFileSync(ROOM_STATE_FILE, 'utf8'));
  let upgradedLegacyRooms = false;
  for (const room of savedRooms) {
    room.auctionQueue = room.auctionQueue || [];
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
const createCode = () => Math.random().toString(36).slice(2, 8).toUpperCase();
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

const withRoomTransaction = async (key, action) => {
  await ensureDatabase();
  const [serverName, roomCode] = splitRoomKey(key);
  const client = await databasePool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      'SELECT room_state FROM auction_rooms WHERE server_id = $1 AND room_code = $2 FOR UPDATE',
      [serverName, roomCode],
    );
    if (rows[0]) ROOM_LOOKUP.set(key, rows[0].room_state);
    else ROOM_LOOKUP.delete(key);
    await action();
    const room = ROOM_LOOKUP.get(key);
    if (room) await persistRoomWithClient(client, room);
    await client.query('COMMIT');
    return room || null;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
};

const roomListsFromDatabase = async () => {
  await ensureDatabase();
  const { rows } = await databasePool.query('SELECT room_state FROM auction_rooms ORDER BY updated_at DESC');
  const makeList = (serverName) => rows.map(({ room_state: room }) => room)
    .filter((room) => room.server === serverName)
    .map((room) => ({
      code: room.code,
      name: room.auctionName,
      status: room.status,
      participants: (room.participants || []).filter((participant) => participant.connected).length,
      maxParticipants: room.maxParticipants,
      host: room.hostName,
      inviteLink: roomInviteLink(room),
    }));
  return { server1: makeList('1'), server2: makeList('2') };
};

const runDatabaseSocketEvent = async (socket, event, args, handler) => {
  await ensureDatabase();
  const payload = args[0] || {};
  if (event === 'request-room-list') {
    socket.emit('rooms:list', await roomListsFromDatabase());
    return;
  }

  let key = payload.roomCode
    ? roomKeyFor(payload.server, payload.roomCode)
    : socketRoomKeys.get(socket.id);
  if (event === 'create-room') {
    handler(...args);
    const room = [...ROOM_LOOKUP.values()].find((item) => item.hostId === socket.id);
    if (room) {
      const client = await databasePool.connect();
      try {
        await client.query('BEGIN');
        await persistRoomWithClient(client, room);
        await client.query('COMMIT');
        key = roomKeyFor(room.server, room.code);
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    }
  } else if (key) {
    await withRoomTransaction(key, () => handler(...args));
  } else {
    handler(...args);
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
};

const broadcastRoom = (room) => {
  persistRooms();
  io.to(roomChannel(room)).emit('room:state', canonicalizeRoom(room));
  const hostSocket = io.sockets.sockets.get(room.hostId);
  if (hostSocket) hostSocket.emit('room:join-requests', { roomCode: room.code, requests: room.joinRequests || [] });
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
    room.status = 'completed';
    room.lastResult = null;
    room.resultCountdown = 0;
    room.resultDeadlineAt = null;
    room.deadlineAt = null;
    addActivity(room, { type: 'completed', message: 'The auction queue is complete.' });
    broadcastRoom(room);
    emitRoomList();
    return;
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

const emitRoomList = () => {
  const payload = {
    server1: [...ROOM_LOOKUP.values()].filter((room) => room.server === '1').map((room) => ({
      code: room.code,
      name: room.auctionName,
      status: room.status,
      participants: room.participants.filter((participant) => participant.connected).length,
      maxParticipants: room.maxParticipants,
      host: room.hostName,
      inviteLink: roomInviteLink(room),
    })),
    server2: [...ROOM_LOOKUP.values()].filter((room) => room.server === '2').map((room) => ({
      code: room.code,
      name: room.auctionName,
      status: room.status,
      participants: room.participants.filter((participant) => participant.connected).length,
      maxParticipants: room.maxParticipants,
      host: room.hostName,
      inviteLink: roomInviteLink(room),
    })),
  };

  io.emit('rooms:list', payload);
  return payload;
};

const ensureParticipant = (room, socket, userName, profileId) => {
  const existing = room.participants.find((participant) => participant.profileId === profileId);
  if (existing) {
    existing.socketId = socket.id;
    existing.connected = true;
    existing.name = userName || existing.name;
    if (existing.isHost) room.hostId = socket.id;
    return existing;
  }

  const participant = {
    socketId: socket.id,
    connected: true,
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
      const { rows } = await databasePool.query('SELECT COUNT(*)::int AS count FROM auction_rooms');
      return res.json({ status: 'ok', rooms: rows[0].count, storage: 'postgres' });
    } catch {
      return res.status(503).json({ status: 'error', message: 'Room storage is unavailable.' });
    }
  }
  return res.json({ status: 'ok', rooms: ROOM_LOOKUP.size, storage: 'local' });
});
app.get('/api/rooms', async (_req, res) => {
  if (!databasePool) return res.json(emitRoomList());
  try {
    return res.json(await roomListsFromDatabase());
  } catch {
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
  } catch {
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

io.on('connection', (socket) => {
  if (databasePool) {
    const on = socket.on.bind(socket);
    socket.on = (event, handler) => {
      on(event, (...args) => {
        runDatabaseSocketEvent(socket, event, args, handler).catch((error) => {
          console.error(`Database room event failed (${event}).`, error.message);
          socket.emit('room:error', { message: 'The room service is temporarily unavailable. Please try again.' });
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

    const requests = room.joinRequests || (room.joinRequests = []);
    const pending = requests.find((request) => request.profileId === participantId);
    if (pending) {
      pending.socketId = socket.id;
      pending.team = team;
      socket.emit('room:join-request:sent', { roomCode: room.code, requestId: pending.id, team });
    } else {
      const request = {
        id: createCode(),
        socketId: socket.id,
        profileId: participantId,
        name: String(userName || socket.data.name || 'Guest').trim(),
        team,
        createdAt: new Date().toISOString(),
      };
      requests.push(request);
      socket.emit('room:join-request:sent', { roomCode: room.code, requestId: request.id, team });
      addActivity(room, { type: 'join-request', message: `${request.name} requested ${team}.` });
    }
    broadcastRoom(room);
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
    const format = AUCTION_FORMATS.full;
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
    advancePlayer(room);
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

  socket.on('end-auction', ({ roomCode, server }) => {
    const room = ROOM_LOOKUP.get(`${server}:${roomCode}`);
    if (!room || room.hostId !== socket.id) return;
    room.status = 'completed';
    room.lastResult = null;
    room.resultCountdown = 0;
    room.deadlineAt = null;
    broadcastRoom(room);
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
  if (room.lastResult) {
    if (!room.resultDeadlineAt) room.resultDeadlineAt = Date.now() + Math.max(0, room.resultCountdown || 0) * 1000;
    room.resultCountdown = Math.max(0, Math.ceil((room.resultDeadlineAt - Date.now()) / 1000));
    if (room.resultCountdown === 0) advancePlayer(room);
    else broadcastRoom(room);
    return;
  }
  if (room.timerExpired) return;
  room.timer = room.deadlineAt ? Math.max(0, Math.ceil((room.deadlineAt - Date.now()) / 1000)) : 0;
  if (room.timer === 0) {
    room.timerExpired = true;
    const finalized = finalizePlayer(room, room.highestBidder ? 'sold' : 'unsold');
    if (!finalized) console.error(`Unable to automatically finalize player in room ${room.code}.`);
  }
  broadcastRoom(room);
};

setInterval(() => {
  for (const key of ROOM_LOOKUP.keys()) {
    const cachedRoom = ROOM_LOOKUP.get(key);
    if (cachedRoom?.status !== 'auction in progress') continue;
    if (databasePool && (!cachedRoom.hostId || !io.sockets.sockets.has(cachedRoom.hostId))) continue;
    if (databasePool) {
      withRoomTransaction(key, () => tickAuctionRoom(ROOM_LOOKUP.get(key)))
        .catch((error) => console.error('Could not advance auction timer:', error.message));
    } else {
      tickAuctionRoom(ROOM_LOOKUP.get(key));
    }
  }
}, 1000);

export default server;
