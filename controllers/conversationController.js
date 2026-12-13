import Conversation, { conversationKey } from '../models/Conversation.js';
import User from '../models/User.js';
import Message from '../models/message.js';
import { requireValue, validateId } from '../lib/http.js';
import { emitToUser, emitToParticipants } from '../lib/realtime.js';
import { expireSeenOnLeave } from '../lib/disappearing.js';
import { requireConnected } from '../lib/connections.js';

export const getConversationSettings = async (me, peer) => {
  const settings = await Conversation.findOne({ key: conversationKey(me, peer) }).lean();
  return settings ? { mode: settings.mode, revision: settings.revision, updatedAt: settings.updatedAt, updatedBy: String(settings.updatedBy) } : { mode: 'off', revision: 0 };
};

export const updateDisappearingMode = async (req, res) => {
  const peer = validateId(req.params.peerId).toLowerCase();
  requireValue(peer !== String(req.user._id), 'Choose another person');
  const { mode } = req.body || {};
  requireValue(['off', 'after_seen', '24h', '7d'].includes(mode), 'Choose Off, Once seen, 24 hours or 7 days');
  requireValue(await User.exists({ _id: peer }), 'User not found', 404);
  await requireConnected(req.user._id, peer);
  const previous = await getConversationSettings(req.user._id, peer);
  if (previous.mode === mode) return res.json({ success: true, settings: previous });
  const key = conversationKey(req.user._id, peer);
  const update = { $set: { mode, updatedBy: req.user._id }, $setOnInsert: { participants: [req.user._id, peer] }, $inc: { revision: 1 } };
  let settings;
  try { settings = await Conversation.findOneAndUpdate({ key }, update, { upsert: true, new: true, runValidators: true }); }
  catch (error) {
    if (error.code !== 11000) throw error;
    settings = await Conversation.findOneAndUpdate({ key }, update, { new: true, runValidators: true });
  }
  const snapshot = { mode: settings.mode, revision: settings.revision, updatedAt: settings.updatedAt, updatedBy: String(settings.updatedBy) };
  emitToUser(req.user._id, 'conversationSettings', { peerId: peer, ...snapshot });
  emitToUser(peer, 'conversationSettings', { peerId: String(req.user._id), ...snapshot });
  const label = { off: 'Off', after_seen: 'Once seen', '24h': '24 hours', '7d': '7 days' }[mode];
  const notice = await Message.create({ senderId: req.user._id, receiverId: peer, kind: 'system', systemMode: mode, text: `Disappearing messages set to ${label}.`, seen: true });
  emitToParticipants(notice, 'newMessage');
  res.json({ success: true, settings: snapshot });
};

export const leaveConversation = async (req, res) => {
  await expireSeenOnLeave(req.user._id, validateId(req.params.peerId));
  res.json({ success: true });
};
