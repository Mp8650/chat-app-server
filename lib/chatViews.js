const views = new Map();
const key = (userId, peerId) => `${String(userId).toLowerCase()}:${String(peerId).toLowerCase()}`;
export function openChatView(userId, peerId, socketId) {
  const id = key(userId, peerId);
  const sockets = views.get(id) || new Set();
  sockets.add(socketId);
  views.set(id, sockets);
}
export function closeChatView(userId, peerId, socketId) {
  const id = key(userId, peerId);
  const sockets = views.get(id);
  sockets?.delete(socketId);
  if (!sockets?.size) views.delete(id);
}
export const isViewingChat = (userId, peerId) => Boolean(views.get(key(userId, peerId))?.size);
