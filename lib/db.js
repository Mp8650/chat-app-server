import mongoose from 'mongoose';
import Connection from '../models/Connection.js';

export const connectDB = async () => {
  if (!process.env.MONGODB_URI || !process.env.JWT_SECRET) throw new Error('Set MONGODB_URI and JWT_SECRET in .env before starting the server');
  await mongoose.connect(process.env.MONGODB_URI, { dbName: process.env.MONGODB_DB || 'chat-app' });
  await Connection.init();
  console.log('Database connected');
};
