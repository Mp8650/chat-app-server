import express from 'express';
import cors from 'cors';
import userRouter from './routes/userRoutes.js';
import messageRouter from './routes/messageRoutes.js';
import connectionRouter from './routes/connectionRoutes.js';
import { uploadDirectory } from './lib/imageStorage.js';

export const allowedOrigins = () => (process.env.CLIENT_ORIGIN || 'http://localhost:5173').split(',').map(value => value.trim());

export function createApp() {
  const app = express();
  app.use(cors({ origin: allowedOrigins() }));
  app.use(express.json({ limit: '14mb' }));
  app.use('/uploads', express.static(uploadDirectory(), { index: false, dotfiles: 'deny', setHeaders: res => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Cache-Control', 'private, no-store');
  } }));
  app.get('/api/status', (_req, res) => res.json({ success: true, message: 'Server is live' }));
  app.use('/api/auth', userRouter);
  app.use('/api/messages', messageRouter);
  app.use('/api/connections', connectionRouter);
  app.use((_req, res) => res.status(404).json({ success: false, message: 'Route not found' }));
  app.use((error, _req, res, _next) => {
    const status = error.status || (error.name === 'ValidationError' || error.name === 'CastError' ? 400 : error.name === 'VersionError' ? 409 : 500);
    if (status === 500) console.error(error.message);
    res.status(status).json({ success: false, message: status === 413 ? 'Choose an image up to 10 MB' : status === 500 ? 'Something went wrong. Please try again.' : error.message });
  });
  return app;
}
