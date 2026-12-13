import mongoose from 'mongoose';

const schema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  participants: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }],
  requestedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  status: { type: String, enum: ['none', 'pending', 'accepted'], default: 'none' },
  revision: { type: Number, default: 0 },
}, { timestamps: true });
schema.index({ participants: 1, status: 1 });
export default mongoose.model('Connection', schema);
