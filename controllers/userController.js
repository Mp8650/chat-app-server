import { generateToken } from '../lib/utils.js';
import User from '../models/User.js';
import bcrypt from 'bcrypt';
import { imageStorage } from '../lib/imageStorage.js';
import { requireValue, validateImage } from '../lib/http.js';

export const signup = async (req, res) => {
  const { fullName, password, bio = '' } = req.body;
  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  requireValue(typeof fullName === 'string' && fullName.trim().length > 0 && fullName.length <= 80, 'Enter your name (up to 80 characters)');
  requireValue(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 'Enter a valid email');
  requireValue(typeof password === 'string' && password.length >= 6 && Buffer.byteLength(password) <= 72, 'Password must contain at least 6 characters and fit within 72 bytes');
  requireValue(typeof bio === 'string' && bio.length <= 300, 'Bio must be up to 300 characters');
  requireValue(!await User.exists({ email }), 'An account with this email already exists', 409);
  try {
    const user = await User.create({ fullName: fullName.trim(), email, password: await bcrypt.hash(password, 10), bio });
    res.status(201).json({ success: true, userData: user, token: generateToken(user._id, user.sessionVersion), message: 'Account created' });
  } catch (error) {
    if (error.code === 11000) { error.status = 409; error.message = 'An account with this email already exists'; }
    throw error;
  }
};

export const login = async (req, res) => {
  const { password } = req.body;
  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  requireValue(email && typeof password === 'string', 'Enter your email and password');
  const user = await User.findOne({ email }).select('+password');
  requireValue(user && await bcrypt.compare(password, user.password), 'Invalid email or password', 401);
  res.json({ success: true, userData: user, token: generateToken(user._id, user.sessionVersion), message: 'Welcome back' });
};

export const checkAuth = (req, res) => res.json({ success: true, user: req.user });

export const updateProfile = async (req, res) => {
  const { profilePic, bio, fullName } = req.body;
  requireValue(typeof fullName === 'string' && fullName.trim().length > 0 && fullName.length <= 80, 'Enter your name (up to 80 characters)');
  requireValue(typeof bio === 'string' && bio.length <= 300, 'Bio must be up to 300 characters');
  const updates = { fullName: fullName.trim(), bio };
  if (profilePic) {
    validateImage(profilePic);
    updates.profilePic = (await imageStorage.upload(profilePic)).secure_url;
  }
  const user = await User.findByIdAndUpdate(req.user._id, updates, { new: true, runValidators: true });
  res.json({ success: true, user });
};
