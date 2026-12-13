import 'dotenv/config';
import http from 'node:http';
import mongoose from 'mongoose';
import { createApp } from './app.js';
import { connectDB } from './lib/db.js';
import { initializeRealtime } from './lib/realtime.js';
import { startDisappearingWorker } from './lib/disappearing.js';

await connectDB();
const server = http.createServer(createApp());
const realtime = initializeRealtime(server);
const port = process.env.PORT || 5000;
try {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, () => { server.off('error', reject); resolve(); });
  });
  // A duplicate launch must not reconcile or expire chats owned by the running server.
  await startDisappearingWorker();
  console.log(`Chat server listening on port ${port}`);
} catch (error) {
  console.error(error.code === 'EADDRINUSE'
    ? `Port ${port} is already in use. QuickChat may already be running. Stop that instance with Ctrl+C before starting another.`
    : 'QuickChat could not start. Check the database connection and server configuration.');
  await new Promise(resolve => realtime.close(resolve));
  await mongoose.disconnect();
  process.exitCode = 1;
}
