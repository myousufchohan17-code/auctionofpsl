import server from '../server.js';

// Vercel keeps WebSocket connections on this function instance. The shared
// PostgreSQL row is authoritative, and clients poll it to reconcile across
// instances that do not share Socket.IO's in-memory adapter.
export default server;
