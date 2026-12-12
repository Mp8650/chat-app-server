import mongoose from 'mongoose';

export const connectDB = async () => {
  if (!process.env.MONGODB_URI || !process.env.JWT_SECRET) throw new Error('Set MONGODB_URI and JWT_SECRET in .env before starting the server');
  await mongoose.connect(process.env.MONGODB_URI, { dbName: process.env.MONGODB_DB || 'chat-app' });
  console.log('Database connected');
};
