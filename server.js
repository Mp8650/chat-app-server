import 'dotenv/config';
import http from 'node:http';
import { createApp } from './app.js';
import { connectDB } from './lib/db.js';
import { initializeRealtime } from './lib/realtime.js';
import { startDisappearingWorker } from './lib/disappearing.js';

await connectDB();
const server = http.createServer(createApp());
initializeRealtime(server);
await startDisappearingWorker();
const port = process.env.PORT || 5000;
server.listen(port, () => console.log(`Chat server listening on port ${port}`));
