import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import { io } from 'socket.io-client';

const projectDirectory = process.cwd();
const roomStateFile = path.join(os.tmpdir(), `pslauction-test-${randomUUID()}.json`);
let serverProcess;
let serverPort;
let hostSocket;
let guestSocket;
let serverOutput = '';

const getFreePort = async () => {
  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  return port;
};

const waitForEvent = (socket, event, predicate = () => true, timeout = 5000) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => {
    socket.off(event, onEvent);
    reject(new Error(`Timed out waiting for ${event}. Server output: ${serverOutput}`));
  }, timeout);
  const onEvent = (value) => {
    if (!predicate(value)) return;
    clearTimeout(timer);
    socket.off(event, onEvent);
    resolve(value);
  };
  socket.on(event, onEvent);
});

const connectParticipant = async (name, profileId, port = serverPort) => {
  const socket = io(`http://127.0.0.1:${port}`, {
    path: '/api/socket.io',
    transports: ['websocket'],
    reconnection: false,
    timeout: 5000,
    autoConnect: false,
  });
  const connected = waitForEvent(socket, 'connect');
  socket.connect();
  await connected;
  socket.emit('register-profile', { name, profileId });
  return socket;
};

before(async () => {
  serverPort = await getFreePort();
  serverProcess = spawn(process.execPath, ['server.js'], {
    cwd: projectDirectory,
    env: {
      ...process.env,
      DATABASE_URL: '',
      NODE_ENV: 'test',
      PORT: String(serverPort),
      ROOM_STATE_FILE: roomStateFile,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  serverProcess.stdout.on('data', (chunk) => { serverOutput += chunk.toString(); });
  serverProcess.stderr.on('data', (chunk) => { serverOutput += chunk.toString(); });

  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (serverProcess.exitCode !== null) throw new Error(`Auction server exited with code ${serverProcess.exitCode}`);
    try {
      hostSocket = await connectParticipant('Auction Host', 'test-host');
      return;
    } catch {
      await delay(100);
    }
  }
  throw new Error(`Auction server did not accept a Socket.IO connection. Server output: ${serverOutput}`);
});

after(async () => {
  hostSocket?.disconnect();
  guestSocket?.disconnect();
  serverProcess?.kill();
  await delay(100);
  await Promise.all([
    import('node:fs/promises').then(({ unlink }) => unlink(roomStateFile).catch(() => {})),
    import('node:fs/promises').then(({ unlink }) => unlink(`${roomStateFile}.tmp`).catch(() => {})),
  ]);
});

test('two participants create, join, bid, receive updates, and restore room state', async () => {
  const healthResponse = await fetch(`http://127.0.0.1:${serverPort}/api/health`);
  assert.equal(healthResponse.status, 200);
  assert.equal((await healthResponse.json()).status, 'ok');

  const roomCreated = waitForEvent(hostSocket, 'room:state', (room) => room.status === 'waiting');
  hostSocket.emit('create-room', {
    server: '1',
    auctionName: 'Realtime integration check',
    teams: 2,
    maxParticipants: 2,
    squadSize: 5,
    clientBaseUrl: 'http://localhost',
  });
  const initialRoom = await roomCreated;
  const roomCode = initialRoom.code;
  assert.match(roomCode, /^[A-Z0-9]{6}$/);
  assert.equal(initialRoom.participants.find((participant) => participant.profileId === 'test-host')?.isHost, true);

  hostSocket.emit('select-team', { roomCode, server: '1', team: initialRoom.teamSlots[0] });
  guestSocket = await connectParticipant('Auction Guest', 'test-guest');
  const roomJoined = waitForEvent(hostSocket, 'room:state', (room) => room.participants.length === 2);
  guestSocket.emit('request-room-join', {
    server: '1', roomCode, team: initialRoom.teamSlots[1], userName: 'Auction Guest', profileId: 'test-guest',
  });
  const joinedRoom = await roomJoined;
  assert.equal(joinedRoom.participants.find((participant) => participant.profileId === 'test-guest')?.connected, true);

  const hostTeam = initialRoom.teamSlots[0];
  const savedLineup = waitForEvent(hostSocket, 'playing-xi:saved', (payload) => payload.team === hostTeam);
  const roomWithSavedLineup = waitForEvent(hostSocket, 'room:state', (room) => room.teamStats.find((team) => team.name === hostTeam)?.playingXI);
  hostSocket.emit('save-playing-xi', {
    server: '1', roomCode, selection: { playerIds: [], complete: false },
  });
  const [savedAck, savedRoom] = await Promise.all([savedLineup, roomWithSavedLineup]);
  assert.equal(savedAck.lineup.playerIds.length, 0);
  assert.equal(savedRoom.teamStats.find((team) => team.name === hostTeam).playingXI.complete, false);
  const guestTeam = initialRoom.teamSlots[1];
  const guestSaved = waitForEvent(guestSocket, 'playing-xi:saved', (payload) => payload.team === guestTeam);
  const guestRoomState = waitForEvent(guestSocket, 'room:state', (room) => room.teamStats.find((team) => team.name === guestTeam)?.playingXI);
  guestSocket.emit('save-playing-xi', {
    server: '1', roomCode, team: hostTeam, selection: { playerIds: [], complete: false },
  });
  const [guestAck, guestRoom] = await Promise.all([guestSaved, guestRoomState]);
  assert.equal(guestAck.team, guestTeam);
  assert.equal(guestRoom.teamStats.find((team) => team.name === guestTeam).playingXI.playerIds.length, 0);
  assert.equal(guestRoom.teamStats.find((team) => team.name === hostTeam).playingXI.playerIds.length, 0);

  const auctionStarted = waitForEvent(hostSocket, 'room:state', (room) => room.status === 'auction in progress');
  const guestSawStart = waitForEvent(guestSocket, 'room:state', (room) => room.status === 'auction in progress');
  hostSocket.emit('start-auction', { roomCode, server: '1' });
  const activeRoom = await auctionStarted;
  await guestSawStart;

  const bidAmount = Number(activeRoom.currentPlayer.basePrice) + 1;
  const hostSawBid = waitForEvent(hostSocket, 'room:state', (room) => room.currentBid === bidAmount && room.highestBidTeam === initialRoom.teamSlots[1]);
  const guestSawBid = waitForEvent(guestSocket, 'room:state', (room) => room.currentBid === bidAmount && room.highestBidTeam === initialRoom.teamSlots[1]);
  guestSocket.emit('place-bid', { roomCode, server: '1', amount: bidAmount });
  await Promise.all([hostSawBid, guestSawBid]);

  const disconnected = once(guestSocket, 'disconnect');
  guestSocket.disconnect();
  await disconnected;
  const restoredSocket = await connectParticipant('Auction Guest', 'test-guest');
  guestSocket = restoredSocket;
  const restoredState = waitForEvent(guestSocket, 'room:state', (room) => room.currentBid === bidAmount);
  guestSocket.emit('request-room-state', { server: '1', roomCode, profileId: 'test-guest' });
  const recoveredRoom = await restoredState;
  assert.equal(recoveredRoom.highestBidTeam, initialRoom.teamSlots[1]);
  assert.equal(recoveredRoom.participants.find((participant) => participant.profileId === 'test-guest')?.isHost, false);
  assert.equal(recoveredRoom.teamStats.find((team) => team.name === hostTeam).playingXI.playerIds.length, 0);

  const nextPlayerState = waitForEvent(hostSocket, 'room:state', (room) => room.currentPlayer?.order === 2);
  hostSocket.emit('mark-unsold', { roomCode, server: '1' });
  const nextPlayerRoom = await nextPlayerState;
  assert.equal(nextPlayerRoom.lastResult, null);
  assert.equal(nextPlayerRoom.status, 'auction in progress');
});

test('database outages return a safe health error and a retryable room error', async () => {
  const port = await getFreePort();
  const outageRoomFile = path.join(os.tmpdir(), `pslauction-outage-${randomUUID()}.json`);
  const outageServer = spawn(process.execPath, ['server.js'], {
    cwd: projectDirectory,
    env: {
      ...process.env,
      DATABASE_URL: 'postgresql://127.0.0.1:1/auction?sslmode=disable',
      NODE_ENV: 'test',
      PORT: String(port),
      ROOM_STATE_FILE: outageRoomFile,
    },
    stdio: 'ignore',
    windowsHide: true,
  });

  let outageSocket;
  try {
    let healthResponse;
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      if (outageServer.exitCode !== null) throw new Error(`Outage-test server exited with code ${outageServer.exitCode}`);
      try {
        healthResponse = await fetch(`http://127.0.0.1:${port}/api/health`);
        break;
      } catch {
        await delay(100);
      }
    }
    assert.equal(healthResponse?.status, 503);
    assert.equal((await healthResponse.json()).status, 'error');

    outageSocket = await connectParticipant('Offline DB User', 'offline-db-user', port);
    const storageError = waitForEvent(outageSocket, 'room:error');
    outageSocket.emit('request-room-list');
    const error = await storageError;
    assert.equal(error.code, 'ROOM_STORAGE_UNAVAILABLE');
    assert.match(error.message, /temporarily unavailable/i);
    assert.doesNotMatch(error.message, /postgresql|127\.0\.0\.1|password/i);
  } finally {
    outageSocket?.disconnect();
    outageServer.kill();
    await delay(100);
    await Promise.all([
      import('node:fs/promises').then(({ unlink }) => unlink(outageRoomFile).catch(() => {})),
      import('node:fs/promises').then(({ unlink }) => unlink(`${outageRoomFile}.tmp`).catch(() => {})),
    ]);
  }
});
