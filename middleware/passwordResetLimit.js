import { rateLimit } from 'express-rate-limit';

const options = {
  windowMs: 15 * 60 * 1000,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { success: false, message: 'Too many password reset attempts. Please try again in 15 minutes.' },
};
export const forgotPasswordLimit = rateLimit({ ...options, limit: 5 });
export const resetPasswordLimit = rateLimit({ ...options, limit: 10 });
