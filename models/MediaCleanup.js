import mongoose from 'mongoose';

const schema = new mongoose.Schema({
  publicId: { type: String, unique: true, required: true },
  attempts: { type: Number, default: 0 },
  nextAttemptAt: { type: Date, default: Date.now, index: true },
}, { timestamps: true });
export default mongoose.model('MediaCleanup', schema);
