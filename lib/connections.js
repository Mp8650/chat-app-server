import Connection from '../models/Connection.js';
import { conversationKey } from '../models/Conversation.js';
import { requireValue } from './http.js';

export const publicProfile = 'fullName profilePic bio';
export const connectionSnapshot = (record, userId) => ({
  status: !record || record.status === 'none' ? 'none' : record.status === 'accepted' ? 'accepted'
    : String(record.requestedBy) === String(userId) ? 'outgoing' : 'incoming',
  revision: record?.revision || 0,
});
export const areConnected = async (first, second) => Boolean(await Connection.exists({ key: conversationKey(first, second), status: 'accepted' }));
export async function requireConnected(first, second, revision) {
  const record = await Connection.findOne({ key: conversationKey(first, second), status: 'accepted', ...(revision === undefined ? {} : { revision }) }).lean();
  requireValue(record, 'Connect with this person before chatting', 403);
  return record;
}
