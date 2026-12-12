import jwt from 'jsonwebtoken';
export const generateToken = (userId, sessionVersion = 0) => jwt.sign({ userId, sessionVersion }, process.env.JWT_SECRET, { expiresIn: '7d' });
