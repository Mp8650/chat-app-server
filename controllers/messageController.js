import Message from '../models/message.js';
import User from '../models/User.js';
import { imageStorage } from '../lib/imageStorage.js';
import { emitToParticipants } from '../lib/realtime.js';
import { requireValue, validateId, validateImage } from '../lib/http.js';
import { liveMessages, replyPopulation, markMessagesSeen } from '../lib/disappearing.js';
import { getConversationSettings } from './conversationController.js';
import Connection from '../models/Connection.js';
import { connectionSnapshot, publicProfile, requireConnected } from '../lib/connections.js';
import MediaCleanup from '../models/MediaCleanup.js';

const conversation = (me, peer) => ({ $or: [{ senderId: me, receiverId: peer }, { senderId: peer, receiverId: me }] });

export const getUserForSidebar = async (req, res) => {
  const me = req.user._id;
  const relationships = await Connection.find({ participants: me }).populate('participants', publicProfile).lean();
  const peers = relationships.filter(record => record.status === 'accepted').flatMap(record => record.participants.filter(user => String(user._id) !== String(me)).map(user => user._id));
  const snapshots = new Map(relationships.map(record => [String(record.participants.find(user => String(user._id) !== String(me))?._id), connectionSnapshot(record, me)]));
  const requests = relationships.filter(record => record.status === 'pending').map(record => {
    const user = record.participants.find(user => String(user._id) !== String(me));
    return user ? { ...user, connection: connectionSnapshot(record, me) } : null;
  }).filter(Boolean);
  const [users, counts, latest] = await Promise.all([
    User.find({ _id: { $in: peers } }).select(publicProfile).lean(),
    Message.aggregate([{ $match: { receiverId: me, senderId: { $in: peers }, seen: false, ...liveMessages() } }, { $group: { _id: '$senderId', count: { $sum: 1 } } }]),
    Message.aggregate([
      { $match: { $and: [{ $or: [{ senderId: me, receiverId: { $in: peers } }, { receiverId: me, senderId: { $in: peers } }] }, liveMessages()] } },
      { $sort: { _id: -1 } },
      { $group: { _id: { $cond: [{ $eq: ['$senderId', me] }, '$receiverId', '$senderId'] }, message: { $first: '$$ROOT' } } },
      { $project: { 'message.imagePublicId': 0 } },
    ]),
  ]);
  const previews = Object.fromEntries(latest.map(item => [String(item._id), item.message]));
  res.json({ success: true, users: users.map(user => ({ ...user, connection: snapshots.get(String(user._id)), lastMessage: previews[String(user._id)] || null })), connectionStates: Object.fromEntries(snapshots), incomingRequests: requests.filter(user => user.connection.status === 'incoming'), outgoingRequests: requests.filter(user => user.connection.status === 'outgoing'), unseenMessages: Object.fromEntries(counts.map(item => [String(item._id), item.count])) });
};

export const getMessages = async (req, res) => {
  const peer = validateId(req.params.id);
  requireValue(await User.exists({ _id: peer }), 'User not found', 404);
  await requireConnected(req.user._id, peer);
  const query = { $and: [conversation(req.user._id, peer), liveMessages()] };
  if (req.query.before) query._id = { $lt: validateId(req.query.before) };
  const results = await Message.find(query).sort({ _id: -1 }).limit(51).populate(replyPopulation());
  const hasMore = results.length > 50;
  const messages = results.slice(0, 50).reverse();
  const unread = req.query.read === 'true' ? messages.filter(message => String(message.receiverId) === String(req.user._id) && !message.seen) : [];
  if (unread.length) {
    const records = await markMessagesSeen(req.user._id, peer, unread.map(message => message._id));
    const byId = new Map(records.map(record => [record._id, record]));
    unread.forEach(message => {
      const record = byId.get(String(message._id));
      if (record) { message.seen = true; message.seenAt = record.seenAt; message.expiresAt = record.expiresAt; }
    });
  }
  res.json({ success: true, messages, hasMore, settings: await getConversationSettings(req.user._id, peer) });
};

export const markMessageAsSeen = async (req, res) => {
  const message = await Message.findOne({ _id: validateId(req.params.id), receiverId: req.user._id, ...liveMessages() }).select('_id senderId');
  requireValue(message, 'Message not found', 404);
  await requireConnected(req.user._id, message.senderId);
  await markMessagesSeen(req.user._id, message.senderId, [message._id]);
  res.json({ success: true });
};

export const sendMessage = async (req, res) => {
  const receiverId = validateId(req.params.id);
  requireValue(String(req.user._id) !== receiverId, 'Choose another person to message');
  requireValue(await User.exists({ _id: receiverId }), 'User not found', 404);
  const connection = await requireConnected(req.user._id, receiverId);
  const { image, replyTo } = req.body;
  const text = typeof req.body.text === 'string' ? req.body.text.trim() : '';
  requireValue(text.length <= 4000 && (text || image), 'Send text (up to 4000 characters) or an image');
  if (replyTo) {
    validateId(replyTo);
    requireValue(await Message.exists({ _id: replyTo, $and: [conversation(req.user._id, receiverId), liveMessages()], kind: { $ne: 'system' }, isUnsent: { $ne: true } }), 'Reply message is unavailable', 404);
  }
  let imageUrl = '';
  let imagePublicId;
  if (image) {
    validateImage(image);
    const upload = await imageStorage.upload(image);
    imageUrl = upload.secure_url;
    imagePublicId = upload.public_id;
  }
  try { await requireConnected(req.user._id, receiverId, connection.revision); }
  catch (error) {
    if (imagePublicId) await MediaCleanup.updateOne({ publicId: imagePublicId }, { $setOnInsert: { publicId: imagePublicId, nextAttemptAt: new Date() } }, { upsert: true });
    throw error;
  }
  const settings = await getConversationSettings(req.user._id, receiverId);
  const message = await Message.create({ senderId: req.user._id, receiverId, text, image: imageUrl, imagePublicId, replyTo: replyTo || null, disappearMode: settings.mode });
  await message.populate(replyPopulation());
  emitToParticipants(message, 'newMessage');
  res.status(201).json({ success: true, newMessage: message });
};

export const editMessage = async (req, res) => {
  const message = await Message.findOne({ _id: validateId(req.params.id), senderId: req.user._id, kind: { $ne: 'system' }, ...liveMessages() });
  requireValue(message && !message.isUnsent, 'Message not found', 404);
  await requireConnected(req.user._id, message.receiverId);
  requireValue(Date.now() - message.createdAt.getTime() <= 15 * 60 * 1000, 'Messages can be edited for 15 minutes after sending');
  const text = typeof req.body.text === 'string' ? req.body.text.trim() : '';
  requireValue(text && text.length <= 4000, 'Enter text (up to 4000 characters)');
  message.text = text;
  message.editedAt = new Date();
  await message.save();
  await message.populate(replyPopulation());
  emitToParticipants(message, 'messageUpdated');
  res.json({ success: true, message });
};

export const unsendMessage = async (req, res) => {
  const message = await Message.findOne({ _id: validateId(req.params.id), senderId: req.user._id, kind: { $ne: 'system' }, ...liveMessages() });
  requireValue(message, 'Message not found', 404);
  await requireConnected(req.user._id, message.receiverId);
  message.text = '';
  message.image = '';
  message.reactions = [];
  message.isUnsent = true;
  message.editedAt = null;
  await message.save();
  await message.populate(replyPopulation());
  emitToParticipants(message, 'messageUpdated');
  res.json({ success: true, message });
};

export const reactToMessage = async (req, res) => {
  const { emoji } = req.body;
  requireValue(['❤️', '😂', '😮', '😢', '🔥', '👍'].includes(emoji), 'Choose a supported reaction');
  const message = await Message.findOne({ _id: validateId(req.params.id), kind: { $ne: 'system' }, $and: [{ $or: [{ senderId: req.user._id }, { receiverId: req.user._id }] }, liveMessages()] });
  requireValue(message && !message.isUnsent, 'Message not found', 404);
  await requireConnected(req.user._id, String(message.senderId) === String(req.user._id) ? message.receiverId : message.senderId);
  const previous = message.reactions.find(item => String(item.userId) === String(req.user._id));
  message.reactions = message.reactions.filter(item => String(item.userId) !== String(req.user._id));
  if (previous?.emoji !== emoji) message.reactions.push({ userId: req.user._id, emoji });
  await message.save();
  await message.populate(replyPopulation());
  emitToParticipants(message, 'messageUpdated');
  res.json({ success: true, message });
};
