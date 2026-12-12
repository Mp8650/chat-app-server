import { randomBytes, createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import bcrypt from 'bcrypt';
import User from '../models/User.js';
import { requireValue } from '../lib/http.js';
import { hasResetEmail, canPreviewReset, resetEmail } from '../lib/resetEmail.js';
import { disconnectUser } from '../lib/realtime.js';

const tokenHash = token => createHash('sha256').update(token).digest('hex');
const notice = 'If an account exists for that email, a password reset link has been sent. It expires in 15 minutes.';

export const forgotPassword = async (req, res) => {
  const started = Date.now();
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  requireValue(email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 'Enter a valid email');
  const developmentPreview = canPreviewReset(req);
  requireValue(developmentPreview || hasResetEmail(), 'Password reset email is not configured. Please contact the app administrator.', 503);
  const clientUrl = new URL(process.env.CLIENT_URL || 'http://localhost:5173');
  requireValue(['http:', 'https:'].includes(clientUrl.protocol) && (process.env.NODE_ENV !== 'production' || clientUrl.protocol === 'https:'), 'Password reset URL is not configured correctly', 503);
  const rawToken = randomBytes(32).toString('hex');
  const hash = tokenHash(rawToken);
  const user = await User.findOneAndUpdate({ email }, { $set: { passwordResetHash: hash, passwordResetExpires: new Date(Date.now() + 15 * 60 * 1000) } }, { new: true });
  const resetUrl = new URL('/reset-password', clientUrl);
  resetUrl.hash = rawToken;
  if (user && !developmentPreview) {
    try { await resetEmail.send(email, resetUrl.toString()); }
    catch {
      await User.updateOne({ _id: user._id, passwordResetHash: hash }, { $unset: { passwordResetHash: '', passwordResetExpires: '' } });
      throw Object.assign(new Error('Could not send the reset email. Please try again later.'), { status: 503 });
    }
  }
  await delay(Math.max(0, 500 - (Date.now() - started)));
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, message: notice, ...(developmentPreview ? { developmentResetUrl: resetUrl.toString() } : {}) });
};

export const resetPassword = async (req, res) => {
  const { token, password } = req.body || {};
  requireValue(typeof token === 'string' && /^[a-f0-9]{64}$/.test(token), 'This reset link is invalid or has expired. Request a new link.');
  requireValue(typeof password === 'string' && password.length >= 6 && Buffer.byteLength(password) <= 72, 'Password must contain at least 6 characters and fit within 72 bytes');
  const hash = tokenHash(token);
  const filter = { passwordResetHash: hash, passwordResetExpires: { $gt: new Date() } };
  requireValue(await User.exists(filter), 'This reset link is invalid or has expired. Request a new link.');
  const passwordHash = await bcrypt.hash(password, 10);
  const user = await User.findOneAndUpdate({ ...filter, passwordResetExpires: { $gt: new Date() } }, {
    $set: { password: passwordHash }, $unset: { passwordResetHash: '', passwordResetExpires: '' }, $inc: { sessionVersion: 1 },
  }, { new: true, runValidators: true });
  requireValue(user, 'This reset link is invalid or has expired. Request a new link.');
  disconnectUser(user._id);
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, message: 'Password updated. Please log in with your new password.' });
};
