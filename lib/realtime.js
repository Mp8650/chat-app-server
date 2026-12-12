import { Server } from 'socket.io';
import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import mongoose from 'mongoose';
import { openChatView, closeChatView } from './chatViews.js';
import { expireSeenOnLeave } from './disappearing.js';

let io;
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
    io.emit('getOnlineUsers', [...connections.keys()]);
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
      if (peer === userId || !await User.exists({ _id: peer })) return;
      if (socket.data.activePeer !== peer) { await leaveView(); openChatView(userId, peer, socket.id); socket.data.activePeer = peer; }
      if (typeof acknowledge === 'function') acknowledge({ success: true });
    }));
    socket.on('chat:leave', (payload, acknowledge) => queueView(async () => {
      if (payload?.peerId === socket.data.activePeer) await leaveView();
      if (typeof acknowledge === 'function') acknowledge({ success: true });
    }));
    let lastTyping = 0;
    socket.on('typing', payload => {
      if (!payload || !mongoose.isObjectIdOrHexString(payload.receiverId) || typeof payload.isTyping !== 'boolean') return;
      if (payload.isTyping && Date.now() - lastTyping < 800) return;
      lastTyping = Date.now();
      emitToUser(payload.receiverId, 'typing', { senderId: userId, isTyping: payload.isTyping });
    });
    socket.on('disconnect', () => {
      queueView(leaveView);
      sockets.delete(socket.id);
      if (!sockets.size) connections.delete(userId);
      io.emit('getOnlineUsers', [...connections.keys()]);
    });
  });
  return io;
}
