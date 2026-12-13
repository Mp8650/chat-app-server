import { Server } from 'socket.io';
import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import mongoose from 'mongoose';
import { openChatView, closeChatView } from './chatViews.js';
import { expireSeenOnLeave } from './disappearing.js';
import Connection from '../models/Connection.js';
import { areConnected } from './connections.js';

let io;
let presenceRevision = 0;
const connections = new Map();
export const emitToUser = (userId, event, payload) => io?.to(`user:${userId}`).emit(event, payload);
export const disconnectUser = userId => {
  emitToUser(userId, 'sessionExpired');
  io?.in(`user:${userId}`).disconnectSockets(true);
};
export const emitToParticipants = (message, event, payload = message) => {
  emitToUser(message.senderId, event, payload);
  if (String(message.senderId) !== String(message.receiverId)) emitToUser(message.receiverId, event, payload);
};

export async function publishPresence() {
  const revision = ++presenceRevision;
  const online = [...connections.keys()];
  const records = await Connection.find({ status: 'accepted', participants: { $in: online } }).select('participants').lean();
  if (revision !== presenceRevision) return;
  for (const userId of online) {
    const peers = records.filter(record => record.participants.some(id => String(id) === userId))
      .flatMap(record => record.participants.map(String)).filter(id => id !== userId && connections.has(id));
    emitToUser(userId, 'getOnlineUsers', [...new Set(peers)]);
  }
}

export async function revokeChatViews(first, second) {
  if (!io) return;
  for (const [reader, peer] of [[String(first), String(second)], [String(second), String(first)]]) {
    const sockets = await io.in(`user:${reader}`).fetchSockets();
    for (const socket of sockets) {
      if (socket.data.activePeer !== peer) continue;
      closeChatView(reader, peer, socket.id);
      socket.data.activePeer = null;
    }
    await expireSeenOnLeave(reader, peer);
  }
}

const refreshPresence = () => publishPresence().catch(error => console.error('Presence update:', error.message));

export function initializeRealtime(server) {
  io = new Server(server, { cors: { origin: (process.env.CLIENT_ORIGIN || 'http://localhost:5173').split(',').map(value => value.trim()) } });
  io.use(async (socket, next) => {
    try {
      const decoded = jwt.verify(socket.handshake.auth?.token, process.env.JWT_SECRET);
      const user = await User.findById(decoded.userId).select('_id sessionVersion');
      if (!user || (decoded.sessionVersion || 0) !== (user.sessionVersion || 0)) throw new Error('Invalid session');
      socket.data.userId = String(user._id);
      next();
    } catch {
      next(new Error('Authentication required'));
    }
  });
  io.on('connection', socket => {
    const userId = socket.data.userId;
    socket.join(`user:${userId}`);
    const sockets = connections.get(userId) || new Set();
    sockets.add(socket.id);
    connections.set(userId, sockets);
    refreshPresence();
    let viewQueue = Promise.resolve();
    const queueView = task => { viewQueue = viewQueue.then(task).catch(error => console.error('Chat view update:', error.message)); };
    const leaveView = async () => {
      const peer = socket.data.activePeer;
      if (!peer) return;
      closeChatView(userId, peer, socket.id);
      socket.data.activePeer = null;
      await expireSeenOnLeave(userId, peer);
    };
    socket.on('chat:open', (payload, acknowledge) => queueView(async () => {
      if (!socket.connected || !payload || !mongoose.isObjectIdOrHexString(payload.peerId)) return;
      const peer = String(payload.peerId).toLowerCase();
      if (socket.data.activePeer !== peer) await leaveView();
      if (peer === userId || !await areConnected(userId, peer)) {
        if (typeof acknowledge === 'function') acknowledge({ success: false, message: 'Connect with this person before chatting' });
        return;
      }
      if (socket.data.activePeer !== peer) { openChatView(userId, peer, socket.id); socket.data.activePeer = peer; }
      if (typeof acknowledge === 'function') acknowledge({ success: true });
    }));
    socket.on('chat:leave', (payload, acknowledge) => queueView(async () => {
      if (payload?.peerId === socket.data.activePeer) await leaveView();
      if (typeof acknowledge === 'function') acknowledge({ success: true });
    }));
    let lastTyping = 0;
    socket.on('typing', async payload => {
      if (!payload || !mongoose.isObjectIdOrHexString(payload.receiverId) || typeof payload.isTyping !== 'boolean') return;
      if (payload.isTyping && Date.now() - lastTyping < 800) return;
      lastTyping = Date.now();
      try {
        if (await areConnected(userId, payload.receiverId)) emitToUser(payload.receiverId, 'typing', { senderId: userId, isTyping: payload.isTyping });
      } catch (error) { console.error('Typing update:', error.message); }
    });
    socket.on('disconnect', () => {
      queueView(leaveView);
      sockets.delete(socket.id);
      if (!sockets.size) connections.delete(userId);
      refreshPresence();
    });
  });
  return io;
}
