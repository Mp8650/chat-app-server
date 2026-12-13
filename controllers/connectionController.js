import Connection from '../models/Connection.js';
import User from '../models/User.js';
import { conversationKey } from '../models/Conversation.js';
import { connectionSnapshot, publicProfile } from '../lib/connections.js';
import { requireValue, validateId } from '../lib/http.js';
import { emitToUser, publishPresence, revokeChatViews } from '../lib/realtime.js';

async function peerFor(req) {
  const peer = validateId(req.params.peerId).toLowerCase();
  requireValue(peer !== String(req.user._id), 'Choose another person');
  requireValue(await User.exists({ _id: peer }), 'Person not found', 404);
  return peer;
}
function notify(record) {
  for (const id of record.participants) {
    const peerId = String(record.participants.find(peer => String(peer) !== String(id)));
    emitToUser(id, 'connectionChanged', { peerId, connection: connectionSnapshot(record, id) });
  }
}

export const searchPeople = async (req, res) => {
  const query = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
  if (!query) return res.json({ success: true, users: [] });
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const users = await User.find({ _id: { $ne: req.user._id }, fullName: { $regex: escaped, $options: 'i' } }).select(publicProfile).sort({ fullName: 1, _id: 1 }).limit(50).lean();
  const records = await Connection.find({ participants: req.user._id, key: { $in: users.map(user => conversationKey(req.user._id, user._id)) } }).lean();
  const byKey = new Map(records.map(record => [record.key, record]));
  res.json({ success: true, users: users.map(user => ({ ...user, connection: connectionSnapshot(byKey.get(conversationKey(req.user._id, user._id)), req.user._id) })) });
};

export const requestConnection = async (req, res) => {
  const peer = await peerFor(req);
  const key = conversationKey(req.user._id, peer);
  let record;
  try {
    record = await Connection.findOneAndUpdate({ key, status: 'none' }, {
      $set: { status: 'pending', requestedBy: req.user._id },
      $setOnInsert: { participants: [req.user._id, peer] }, $inc: { revision: 1 },
    }, { upsert: true, new: true, runValidators: true });
  } catch (error) {
    if (error.code !== 11000) throw error;
    record = await Connection.findOne({ key });
    const snapshot = connectionSnapshot(record, req.user._id);
    if (snapshot.status === 'outgoing') return res.json({ success: true, peerId: peer, connection: snapshot });
    requireValue(false, snapshot.status === 'incoming' ? 'This person already requested to connect. Accept their request.' : 'You are already connected', 409);
  }
  notify(record);
  res.status(201).json({ success: true, peerId: peer, connection: connectionSnapshot(record, req.user._id) });
};

async function transition(req, res, action) {
  const peer = await peerFor(req);
  const revision = req.body?.revision;
  if (revision !== undefined) requireValue(Number.isInteger(revision) && revision > 0, 'Invalid connection revision');
  const filter = { key: conversationKey(req.user._id, peer), status: action === 'remove' ? 'accepted' : 'pending', ...(revision === undefined ? {} : { revision }) };
  if (action === 'accept') filter.requestedBy = peer;
  const record = await Connection.findOneAndUpdate(filter, { $set: { status: action === 'accept' ? 'accepted' : 'none' }, $inc: { revision: 1 } }, { new: true, runValidators: true });
  requireValue(record, 'This request or connection is no longer available. Refresh and try again.', 409);
  if (action === 'remove') await revokeChatViews(req.user._id, peer);
  notify(record);
  await publishPresence();
  res.json({ success: true, peerId: peer, connection: connectionSnapshot(record, req.user._id) });
}
export const acceptConnection = (req, res) => transition(req, res, 'accept');
export const dismissRequest = (req, res) => transition(req, res, 'dismiss');
export const removeConnection = (req, res) => transition(req, res, 'remove');
