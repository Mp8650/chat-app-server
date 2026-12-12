import mongoose from 'mongoose';

const messageSchema = new mongoose.Schema({
  senderId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  receiverId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  text: { type: String, maxlength: 4000, default: '' },
  image: { type: String, default: '' },
  seen: { type: Boolean, default: false },
  replyTo: { type: mongoose.Schema.Types.ObjectId, ref: 'Message', default: null },
  editedAt: { type: Date, default: null },
  isUnsent: { type: Boolean, default: false },
  kind: { type: String, enum: ['user', 'system'], default: 'user' },
  systemMode: { type: String },
  disappearMode: { type: String, enum: ['off', 'after_seen', '24h', '7d'], default: 'off' },
  seenAt: { type: Date, default: null },
  expiresAt: { type: Date, default: null },
  imagePublicId: { type: String, select: false },
  reactions: [{ _id: false, userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, emoji: String }],
}, { timestamps: true, optimisticConcurrency: true });

messageSchema.index({ senderId: 1, receiverId: 1, _id: -1 });
messageSchema.index({ receiverId: 1, seen: 1 });
messageSchema.index({ expiresAt: 1 });
messageSchema.index({ disappearMode: 1, seen: 1, expiresAt: 1 });
messageSchema.set('toJSON', { transform: (_document, result) => { delete result.imagePublicId; return result; } });
export default mongoose.model('Message', messageSchema);
