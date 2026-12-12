import mongoose from 'mongoose';

const userSchema = new mongoose.Schema({
  email: { type: String, required: true, unique: true },
  fullName: { type: String, required: true },
  password: { type: String, required: true, minlength: 6, select: false },
  profilePic: { type: String, default: '' },
  bio: { type: String, default: '' },
  sessionVersion: { type: Number, default: 0 },
  passwordResetHash: { type: String, select: false },
  passwordResetExpires: { type: Date, select: false },
}, { timestamps: true });
userSchema.set('toJSON', { transform: (_document, result) => {
  delete result.password;
  delete result.passwordResetHash;
  delete result.passwordResetExpires;
  delete result.sessionVersion;
  return result;
} });
export default mongoose.model('User', userSchema);
