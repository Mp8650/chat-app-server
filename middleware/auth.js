import jwt from 'jsonwebtoken';
import User from '../models/User.js';

export const protectRoute = async (req, res, next) => {
  const token = req.headers.authorization?.replace(/^Bearer /i, '') || req.headers.token;
  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    return res.status(401).json({ success: false, message: 'Please sign in again' });
  }
  const user = await User.findById(decoded.userId).select('-password');
  if (!user || (decoded.sessionVersion || 0) !== (user.sessionVersion || 0)) return res.status(401).json({ success: false, message: 'Please sign in again' });
  req.user = user;
  next();
};
