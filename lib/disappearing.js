import Message from '../models/message.js';
import MediaCleanup from '../models/MediaCleanup.js';
import { imageStorage } from './imageStorage.js';
import { emitToParticipants } from './realtime.js';
import { isViewingChat } from './chatViews.js';

export const liveMessages = (now = new Date()) => ({ $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] });
export const replyPopulation = () => ({ path: 'replyTo', select: 'senderId text image isUnsent disappearMode seenAt expiresAt updatedAt', match: liveMessages() });

export async function markMessagesSeen(readerId, peerId, ids) {
  if (!ids.length) return [];
  const now = new Date();
  const filter = { _id: { $in: ids }, receiverId: readerId, senderId: peerId, ...liveMessages() };
  const changed = await Message.updateMany({ ...filter, seen: false }, [{ $set: {
    seen: true, seenAt: now, updatedAt: now,
    expiresAt: { $switch: { branches: [
      { case: { $eq: ['$disappearMode', '24h'] }, then: new Date(now.getTime() + 86400000) },
      { case: { $eq: ['$disappearMode', '7d'] }, then: new Date(now.getTime() + 7 * 86400000) },
    ], default: { $ifNull: ['$expiresAt', null] } } },
  } }]);
  const records = await Message.find(filter).select('_id seenAt expiresAt').lean();
  const messages = records.map(record => ({ _id: String(record._id), seenAt: record.seenAt, expiresAt: record.expiresAt }));
  if (changed.modifiedCount) {
    emitToParticipants({ senderId: peerId, receiverId: readerId }, 'messagesSeen', {
      readerId: String(readerId), peerId: String(peerId), messageIds: messages.map(message => message._id), messages,
    });
  }
  return messages;
}

export async function purgeExpiredMessages(now = new Date()) {
  const expired = await Message.find({ expiresAt: { $lte: now } }).limit(500).select('_id senderId receiverId +imagePublicId').lean();
  if (!expired.length) return [];
  const media = expired.filter(message => message.imagePublicId);
  if (media.length) await MediaCleanup.bulkWrite(media.map(message => ({ updateOne: {
    filter: { publicId: message.imagePublicId }, update: { $setOnInsert: { publicId: message.imagePublicId, nextAttemptAt: now } }, upsert: true,
  } })), { ordered: false });
  const ids = expired.map(message => message._id);
  await Message.updateMany({ replyTo: { $in: ids } }, { $set: { replyTo: null }, $inc: { __v: 1 } });
  await Message.deleteMany({ _id: { $in: ids }, expiresAt: { $lte: now } });
  const groups = new Map();
  for (const message of expired) {
    const key = [String(message.senderId), String(message.receiverId)].sort().join(':');
    const group = groups.get(key) || { senderId: String(message.senderId), receiverId: String(message.receiverId), messageIds: [] };
    group.messageIds.push(String(message._id)); groups.set(key, group);
  }
  for (const group of groups.values()) emitToParticipants(group, 'messagesExpired', group);
  return ids.map(String);
}

export async function expireSeenOnLeave(readerId, peerId) {
  if (isViewingChat(readerId, peerId)) return;
  await Message.updateMany({ receiverId: readerId, senderId: peerId, disappearMode: 'after_seen', seen: true, expiresAt: null }, { $set: { expiresAt: new Date() } });
  await purgeExpiredMessages();
}

export async function expireOrphanedSeen({ startup = false } = {}) {
  const pairs = await Message.aggregate([
    { $match: { disappearMode: 'after_seen', seen: true, expiresAt: null, ...(startup ? {} : { seenAt: { $lt: new Date(Date.now() - 5000) } }) } },
    { $group: { _id: { reader: '$receiverId', peer: '$senderId' } } },
  ]);
  for (const { _id: { reader, peer } } of pairs) if (!isViewingChat(reader, peer)) await expireSeenOnLeave(reader, peer);
}

export async function processMediaCleanup() {
  const jobs = await MediaCleanup.find({ nextAttemptAt: { $lte: new Date() } }).limit(10);
  for (const job of jobs) {
    try {
      const result = await imageStorage.destroy(job.publicId);
      if (!['ok', 'not found'].includes(result.result)) throw new Error('Media removal failed');
      await MediaCleanup.deleteOne({ _id: job._id });
    } catch {
      await MediaCleanup.updateOne({ _id: job._id }, { $inc: { attempts: 1 }, $set: { nextAttemptAt: new Date(Date.now() + 5 * 60000) } });
    }
  }
}

export async function startDisappearingWorker() {
  await expireOrphanedSeen({ startup: true });
  await purgeExpiredMessages();
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try { await expireOrphanedSeen(); await purgeExpiredMessages(); await processMediaCleanup(); }
    catch (error) { console.error('Disappearing message cleanup:', error.message); }
    finally { running = false; }
  }, 2000);
  timer.unref();
  return () => clearInterval(timer);
}
