import mongoose from 'mongoose';

const schema = new mongoose.Schema({
  key: { type: String, unique: true, required: true },
  participants: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  mode: { type: String, enum: ['off', 'after_seen', '24h', '7d'], default: 'off' },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  revision: { type: Number, default: 0 },
}, { timestamps: true });
export const conversationKey = (first, second) => [String(first).toLowerCase(), String(second).toLowerCase()].sort().join(':');
export default mongoose.model('Conversation', schema);
