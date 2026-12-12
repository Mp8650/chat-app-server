import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtemp, readdir, unlink, rmdir, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import mongoose from 'mongoose';
import bcrypt from 'bcrypt';
import { io as connectSocket } from 'socket.io-client';
import { createApp } from '../app.js';
import { initializeRealtime } from '../lib/realtime.js';
import { generateToken } from '../lib/utils.js';
import User from '../models/User.js';
import Message from '../models/message.js';
import cloudinary from '../lib/cloudinary.js';
import { resetEmail } from '../lib/resetEmail.js';
import { forgotPasswordLimit, resetPasswordLimit } from '../middleware/passwordResetLimit.js';
import Conversation from '../models/Conversation.js';
import MediaCleanup from '../models/MediaCleanup.js';
import { purgeExpiredMessages, expireOrphanedSeen, processMediaCleanup } from '../lib/disappearing.js';
import { imageStorage } from '../lib/imageStorage.js';

process.env.JWT_SECRET = 'integration-only-secret-for-isolated-test-process';
process.env.IMAGE_STORAGE = 'cloudinary';
const databaseName = `quickchat_test_${randomUUID().replaceAll('-', '')}`;
let server, realtime, url, alice, bob, carol, aliceToken, bobToken, carolToken, imageDirectory;
const sockets = [];
const request = async (method, path, token, body) => {
  const response = await fetch(url + path, { method, headers: { ...(token ? { token } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: response.status, ...(await response.json()) };
};
const socketEvent = (socket, event) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => { socket.off(event, handler); reject(new Error(`Timed out waiting for ${event}`)); }, 4000);
  const handler = value => { clearTimeout(timer); resolve(value); };
  socket.once(event, handler);
});
const openSocket = async token => {
  const socket = connectSocket(url, { auth: { token }, autoConnect: false, reconnection: false, transports: ['websocket'], forceNew: true });
  sockets.push(socket);
  const connected = socketEvent(socket, 'connect');
  socket.connect();
  await connected;
  return socket;
};
const send = async (token = aliceToken, peer = bob._id, text = 'Hello Bob') => {
  const response = await request('POST', `/api/messages/send/${peer}`, token, { text });
  assert.equal(response.status, 201);
  return response.newMessage;
};

before(async () => {
  imageDirectory = await mkdtemp(path.join(tmpdir(), 'quickchat-images-'));
  process.env.LOCAL_UPLOAD_DIR = imageDirectory;
  await mongoose.connect(process.env.TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017', { dbName: databaseName, serverSelectionTimeoutMS: 5000 });
  const password = await bcrypt.hash('password123', 4);
  [alice, bob, carol] = await User.create(['Alice', 'Bob', 'Carol'].map(name => ({ fullName: name, email: `${name.toLowerCase()}@example.test`, password, bio: 'Hello there' })));
  [aliceToken, bobToken, carolToken] = [alice, bob, carol].map(user => generateToken(user._id));
  server = http.createServer(createApp());
  realtime = initializeRealtime(server);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  sockets.forEach(socket => socket.disconnect());
  if (realtime) await new Promise(resolve => realtime.close(resolve));
  if (server?.listening) await new Promise(resolve => server.close(resolve));
  if (mongoose.connection.name === databaseName && databaseName.startsWith('quickchat_test_')) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  if (imageDirectory) {
    for (const filename of await readdir(imageDirectory)) await unlink(path.join(imageDirectory, filename));
    await rmdir(imageDirectory);
  }
});

describe('Local image uploads', () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7V8AAAAASUVORK5CYII=', 'base64');
  const dataUrl = bytes => 'data:image/png;base64,' + bytes.toString('base64');
  beforeEach(() => { process.env.IMAGE_STORAGE = 'local'; });
  afterEach(() => { process.env.IMAGE_STORAGE = 'cloudinary'; });

  it('stores a photo over 2 MB on disk and returns it through the image URL', async () => {
    const bytes = Buffer.concat([png, Buffer.alloc(3 * 1024 * 1024)]);
    const result = await request('POST', `/api/messages/send/${bob._id}`, aliceToken, { image: dataUrl(bytes) });
    assert.equal(result.status, 201);
    assert.match(result.newMessage.image, /^\/uploads\/[a-f0-9]{32}\.png$/);
    assert.equal(result.newMessage.imagePublicId, undefined);
    const image = await fetch(url + result.newMessage.image);
    assert.equal(image.status, 200);
    assert.match(image.headers.get('content-type'), /image\/png/);
    assert.equal(image.headers.get('x-content-type-options'), 'nosniff');
    assert.match(image.headers.get('cache-control'), /no-store/);
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), bytes);
    const history = await request('GET', `/api/messages/${alice._id}`, bobToken);
    assert.ok(history.messages.some(message => message.image === result.newMessage.image));
  });
  it('accepts exactly 10 MB and rejects larger files without creating a message', async () => {
    const bytes = Buffer.concat([png, Buffer.alloc(10 * 1024 * 1024 - png.length)]);
    const accepted = await request('POST', `/api/messages/send/${bob._id}`, aliceToken, { image: dataUrl(bytes) });
    assert.equal(accepted.status, 201);
    const count = await Message.countDocuments();
    const rejected = await request('POST', `/api/messages/send/${bob._id}`, aliceToken, { image: dataUrl(Buffer.concat([bytes, Buffer.from([0])])) });
    assert.equal(rejected.status, 413); assert.match(rejected.message, /10 MB/);
    assert.equal(await Message.countDocuments(), count);
  });
  it('rejects malformed base64 and files disguised as images', async () => {
    for (const image of ['data:image/png;base64,aGVs=bG8=', dataUrl(Buffer.from('<html>not a photo</html>'))]) {
      assert.equal((await request('POST', `/api/messages/send/${bob._id}`, aliceToken, { image })).status, 400);
    }
  });
  it('uses local storage for profile photos too', async () => {
    const result = await request('PUT', '/api/auth/update-profile', aliceToken, { fullName: 'Alice', bio: 'Hello', profilePic: dataUrl(png) });
    assert.equal(result.status, 200);
    assert.equal((await fetch(url + result.user.profilePic)).status, 200);
  });
  it('deletes expired photos from local storage and makes their URLs unavailable', async () => {
    const result = await request('POST', `/api/messages/send/${bob._id}`, aliceToken, { image: dataUrl(png) });
    assert.equal(result.status, 201);
    const record = await Message.findById(result.newMessage._id).select('+imagePublicId');
    const filename = record.imagePublicId.slice(6);
    await access(path.join(imageDirectory, filename));
    await Message.updateOne({ _id: record._id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    await purgeExpiredMessages(); await processMediaCleanup();
    await assert.rejects(access(path.join(imageDirectory, filename)), { code: 'ENOENT' });
    assert.equal((await fetch(url + result.newMessage.image)).status, 404);
    assert.deepEqual(await imageStorage.destroy(record.imagePublicId), { result: 'not found' });
  });
  it('refuses traversal paths when deleting local media', async () => {
    await assert.rejects(imageStorage.destroy('local:../package.json'), /Invalid stored image ID/);
  });
});

describe('Account and message permissions', () => {
  it('requires authentication', async () => {
    const result = await request('GET', '/api/messages/users');
    assert.equal(result.status, 401); assert.equal(result.success, false);
  });
  it('never serializes password hashes in signup, login, check or profile responses', async () => {
    const signup = await request('POST', '/api/auth/signup', null, { fullName: 'New Person', email: 'new@example.test', password: 'password123' });
    assert.equal(signup.status, 201); assert.equal(signup.userData.password, undefined);
    const login = await request('POST', '/api/auth/login', null, { email: 'ALICE@example.test', password: 'password123' });
    assert.equal(login.status, 200); assert.equal(login.userData.password, undefined);
    const check = await request('GET', '/api/auth/check', aliceToken);
    assert.equal(check.user.password, undefined);
    const profile = await request('PUT', '/api/auth/update-profile', aliceToken, { fullName: 'Alice', bio: 'Updated bio' });
    assert.equal(profile.status, 200); assert.equal(profile.user.password, undefined);
  });
  it('returns a failure for invalid credentials and short signup passwords', async () => {
    assert.equal((await request('POST', '/api/auth/login', null, { email: 'alice@example.test', password: 'wrong' })).status, 401);
    assert.equal((await request('POST', '/api/auth/signup', null, { fullName: 'Name', email: 'short@example.test', password: '123' })).status, 400);
  });
  it('rejects malformed IDs, empty and oversized messages, and missing recipients', async () => {
    assert.equal((await request('POST', '/api/messages/send/not-an-id', aliceToken, { text: 'Hello' })).status, 400);
    assert.equal((await request('POST', `/api/messages/send/${bob._id}`, aliceToken, { text: '  ' })).status, 400);
    assert.equal((await request('POST', `/api/messages/send/${bob._id}`, aliceToken, { text: 'a'.repeat(4001) })).status, 400);
    assert.equal((await request('POST', `/api/messages/send/${new mongoose.Types.ObjectId()}`, aliceToken, { text: 'Hello' })).status, 404);
  });
  it('rejects remote URLs as image uploads', async () => {
    const response = await request('POST', `/api/messages/send/${bob._id}`, aliceToken, { image: 'https://example.com/private-resource' });
    assert.equal(response.status, 400);
  });
  it('reports upload failures as failures and does not create a message', async () => {
    const upload = cloudinary.uploader.upload;
    const count = await Message.countDocuments();
    cloudinary.uploader.upload = async () => { throw new Error('Simulated upload failure'); };
    try {
      const response = await request('POST', `/api/messages/send/${bob._id}`, aliceToken, { image: 'data:image/png;base64,aGVsbG8=' });
      assert.equal(response.status, 500); assert.equal(response.success, false);
      assert.equal(await Message.countDocuments(), count);
    } finally { cloudinary.uploader.upload = upload; }
  });
  it('prevents another user from marking, editing, unsending or reacting to a private message', async () => {
    const message = await send();
    for (const [method, suffix, body] of [['PUT', `mark/${message._id}`, {}], ['PATCH', message._id, { text: 'Changed' }], ['DELETE', message._id, undefined], ['PUT', `${message._id}/reaction`, { emoji: '❤️' }]]) {
      assert.equal((await request(method, `/api/messages/${suffix}`, carolToken, body)).status, 404);
    }
    assert.equal((await request('PUT', `/api/messages/mark/${message._id}`, aliceToken, {})).status, 404);
    const stored = await Message.findById(message._id);
    assert.equal(stored.text, 'Hello Bob'); assert.equal(stored.seen, false);
  });
  it('allows replies only to messages in the same conversation', async () => {
    const source = await send();
    const reply = await request('POST', `/api/messages/send/${alice._id}`, bobToken, { text: 'Hello Alice', replyTo: source._id });
    assert.equal(reply.status, 201); assert.equal(reply.newMessage.replyTo.text, source.text);
    const other = await request('POST', `/api/messages/send/${carol._id}`, aliceToken, { text: 'Leaked reply', replyTo: source._id });
    assert.equal(other.status, 404);
  });
  it('supports edit and reaction toggles, enforces the edit window, and scrubs unsent content from replies', async () => {
    const message = await send();
    const edited = await request('PATCH', `/api/messages/${message._id}`, aliceToken, { text: 'Edited hello' });
    assert.equal(edited.message.text, 'Edited hello'); assert.ok(edited.message.editedAt);
    const react = await request('PUT', `/api/messages/${message._id}/reaction`, bobToken, { emoji: '❤️' });
    assert.equal(react.message.reactions.length, 1);
    const toggled = await request('PUT', `/api/messages/${message._id}/reaction`, bobToken, { emoji: '❤️' });
    assert.equal(toggled.message.reactions.length, 0);
    await request('POST', `/api/messages/send/${alice._id}`, bobToken, { text: 'Reply', replyTo: message._id });
    const unsent = await request('DELETE', `/api/messages/${message._id}`, aliceToken);
    assert.equal(unsent.message.isUnsent, true); assert.equal(unsent.message.text, '');
    const history = await request('GET', `/api/messages/${alice._id}`, bobToken);
    const quote = history.messages.find(item => item.replyTo?._id === message._id).replyTo;
    assert.equal(quote.isUnsent, true); assert.equal(quote.text, '');
    const old = await Message.create({ senderId: alice._id, receiverId: bob._id, text: 'Old', createdAt: new Date(Date.now() - 16 * 60000) });
    assert.equal((await request('PATCH', `/api/messages/${old._id}`, aliceToken, { text: 'Late edit' })).status, 400);
  });
  it('paginates chronologically without marking an unfocused conversation as seen', async () => {
    await Message.insertMany(Array.from({ length: 55 }, (_, index) => ({ senderId: carol._id, receiverId: bob._id, text: `Page ${index}` })));
    const first = await request('GET', `/api/messages/${carol._id}?read=false`, bobToken);
    assert.equal(first.messages.length, 50); assert.equal(first.hasMore, true);
    assert.ok(first.messages[0]._id < first.messages.at(-1)._id);
    assert.equal(await Message.countDocuments({ senderId: carol._id, receiverId: bob._id, seen: false }), 55);
    const second = await request('GET', `/api/messages/${carol._id}?before=${first.messages[0]._id}&read=true`, bobToken);
    assert.equal(second.messages.length, 5); assert.equal(second.hasMore, false);
    assert.ok(second.messages.every(item => item.seen));
    assert.ok(second.messages.at(-1)._id < first.messages[0]._id);
    const inbox = await request('GET', '/api/messages/users', bobToken);
    assert.equal(inbox.unseenMessages[String(carol._id)], 50);
    assert.equal(inbox.users.find(item => item._id === String(carol._id)).lastMessage.text, 'Page 54');
    assert.ok(inbox.users.every(user => !user.password && !user.email));
  });
});

describe('Live messaging', () => {
  it('rejects sockets that only supply a forged userId', async () => {
    const forged = connectSocket(url, { query: { userId: bob._id }, autoConnect: false, reconnection: false });
    sockets.push(forged);
    const failure = socketEvent(forged, 'connect_error');
    forged.connect();
    assert.equal((await failure).message, 'Authentication required');
  });
  it('delivers to multiple tabs and emits read receipts, edits and typing with the authenticated sender', async () => {
    const sender = await openSocket(aliceToken);
    const receiver = await openSocket(bobToken);
    const secondTab = await openSocket(bobToken);
    const incoming = socketEvent(receiver, 'newMessage');
    const incomingSecond = socketEvent(secondTab, 'newMessage');
    const outgoing = socketEvent(sender, 'newMessage');
    const message = await send();
    assert.equal((await incoming)._id, message._id);
    assert.equal((await incomingSecond)._id, message._id);
    assert.equal((await outgoing)._id, message._id);
    const seen = socketEvent(sender, 'messagesSeen');
    assert.equal((await request('PUT', `/api/messages/mark/${message._id}`, bobToken, {})).status, 200);
    const receipt = await seen;
    assert.equal(receipt.readerId, String(bob._id)); assert.deepEqual(receipt.messageIds, [message._id]);
    const updated = socketEvent(receiver, 'messageUpdated');
    await request('PATCH', `/api/messages/${message._id}`, aliceToken, { text: 'Live edit' });
    assert.equal((await updated).text, 'Live edit');
    const typing = socketEvent(receiver, 'typing');
    sender.emit('typing', { receiverId: String(bob._id), senderId: String(carol._id), isTyping: true });
    assert.equal((await typing).senderId, String(alice._id));
    const stillOnline = socketEvent(sender, 'getOnlineUsers');
    secondTab.disconnect();
    assert.ok((await stillOnline).includes(String(bob._id)));
  });
});

describe('Password recovery', () => {
  let resetUser, delivered, failEmail;
  const originalSend = resetEmail.send;
  const envKeys = ['SMTP_HOST', 'SMTP_FROM', 'PASSWORD_RESET_DEV_MODE', 'NODE_ENV', 'CLIENT_URL'];
  const originalEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
  const oldPassword = 'original-password-123';
  const newPassword = 'updated-password-456';
  const askForReset = () => request('POST', '/api/auth/forgot-password', null, { email: 'reset@example.test' });
  const sentToken = () => new URL(delivered.at(-1).url).hash.slice(1);

  before(async () => {
    resetUser = await User.create({ fullName: 'Reset Test', email: 'reset@example.test', password: await bcrypt.hash(oldPassword, 4) });
    resetEmail.send = async (to, resetUrl) => {
      if (failEmail) throw new Error('Simulated SMTP failure');
      delivered.push({ to, url: resetUrl });
    };
  });
  beforeEach(async () => {
    process.env.SMTP_HOST = 'smtp.example.test';
    process.env.SMTP_FROM = 'QuickChat <no-reply@example.test>';
    process.env.CLIENT_URL = 'http://127.0.0.1:5173';
    process.env.NODE_ENV = 'test';
    process.env.PASSWORD_RESET_DEV_MODE = 'false';
    delivered = []; failEmail = false;
    await forgotPasswordLimit.resetKey('127.0.0.1');
    await resetPasswordLimit.resetKey('127.0.0.1');
    await User.updateOne({ _id: resetUser._id }, { $set: { password: await bcrypt.hash(oldPassword, 4), sessionVersion: 0 }, $unset: { passwordResetHash: '', passwordResetExpires: '' } });
  });
  after(() => {
    resetEmail.send = originalSend;
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });

  it('uses the same public response for known and unknown emails, stores only a hash, and hides reset fields', async () => {
    const known = await askForReset();
    const unknown = await request('POST', '/api/auth/forgot-password', null, { email: 'unknown@example.test' });
    assert.equal(known.status, 200); assert.deepEqual(known, unknown);
    assert.equal(delivered.length, 1);
    assert.equal(known.developmentResetUrl, undefined);
    const token = sentToken();
    assert.equal(token.length, 64);
    const stored = await User.findById(resetUser._id).select('+passwordResetHash +passwordResetExpires');
    assert.equal(stored.passwordResetHash, createHash('sha256').update(token).digest('hex'));
    assert.notEqual(stored.passwordResetHash, token);
    assert.ok(stored.passwordResetExpires > new Date());
    assert.ok(stored.passwordResetExpires <= new Date(Date.now() + 15 * 60000));
    const account = await request('GET', '/api/auth/check', generateToken(resetUser._id));
    assert.equal(account.user.passwordResetHash, undefined); assert.equal(account.user.passwordResetExpires, undefined);
    assert.equal(stored.toJSON().passwordResetHash, undefined);
  });
  it('updates the password, rejects the old password, and makes the link single use', async () => {
    await askForReset();
    const token = sentToken();
    const changed = await request('POST', '/api/auth/reset-password', null, { token, password: newPassword });
    assert.equal(changed.status, 200);
    assert.equal((await request('POST', '/api/auth/login', null, { email: resetUser.email, password: oldPassword })).status, 401);
    assert.equal((await request('POST', '/api/auth/login', null, { email: resetUser.email, password: newPassword })).status, 200);
    assert.equal((await request('POST', '/api/auth/reset-password', null, { token, password: 'another-password' })).status, 400);
    const stored = await User.findById(resetUser._id).select('+passwordResetHash +passwordResetExpires');
    assert.equal(stored.passwordResetHash, undefined); assert.equal(stored.passwordResetExpires, undefined);
  });
  it('rejects invalid and expired links and validates the password before consuming a valid token', async () => {
    assert.equal((await request('POST', '/api/auth/reset-password', null, { token: 'bad-token', password: newPassword })).status, 400);
    await askForReset();
    const token = sentToken();
    assert.equal((await request('POST', '/api/auth/reset-password', null, { token, password: '123' })).status, 400);
    assert.equal((await request('POST', '/api/auth/reset-password', null, { token, password: newPassword })).status, 200);
    await askForReset();
    await User.updateOne({ _id: resetUser._id }, { $set: { passwordResetExpires: new Date(Date.now() - 1000) } });
    assert.equal((await request('POST', '/api/auth/reset-password', null, { token: sentToken(), password: newPassword })).status, 400);
  });
  it('invalidates an older reset link when another is requested', async () => {
    await askForReset(); const first = sentToken();
    await askForReset(); const second = sentToken();
    assert.notEqual(first, second);
    assert.equal((await request('POST', '/api/auth/reset-password', null, { token: first, password: newPassword })).status, 400);
    assert.equal((await request('POST', '/api/auth/reset-password', null, { token: second, password: newPassword })).status, 200);
  });
  it('consumes a token atomically when two reset requests race', async () => {
    await askForReset();
    const body = { token: sentToken(), password: newPassword };
    const results = await Promise.all([request('POST', '/api/auth/reset-password', null, body), request('POST', '/api/auth/reset-password', null, body)]);
    assert.deepEqual(results.map(result => result.status).sort(), [200, 400]);
  });
  it('revokes old HTTP tokens and socket connections, and accepts a new login session', async () => {
    const oldToken = generateToken(resetUser._id);
    const connection = await openSocket(oldToken);
    const expired = socketEvent(connection, 'sessionExpired');
    const disconnected = socketEvent(connection, 'disconnect');
    await askForReset();
    assert.equal((await request('POST', '/api/auth/reset-password', null, { token: sentToken(), password: newPassword })).status, 200);
    await expired; await disconnected;
    assert.equal((await request('GET', '/api/auth/check', oldToken)).status, 401);
    const stale = connectSocket(url, { auth: { token: oldToken }, autoConnect: false, reconnection: false });
    sockets.push(stale);
    const rejected = socketEvent(stale, 'connect_error'); stale.connect();
    assert.equal((await rejected).message, 'Authentication required');
    const login = await request('POST', '/api/auth/login', null, { email: resetUser.email, password: newPassword });
    assert.equal((await request('GET', '/api/auth/check', login.token)).status, 200);
    const fresh = await openSocket(login.token);
    assert.equal(fresh.connected, true); fresh.disconnect();
  });
  it('cleans up an undelivered reset token if SMTP fails', async () => {
    failEmail = true;
    assert.equal((await askForReset()).status, 503);
    const stored = await User.findById(resetUser._id).select('+passwordResetHash');
    assert.equal(stored.passwordResetHash, undefined);
  });
  it('shows a preview link only with explicit local development mode, never in production or forwarded requests', async () => {
    delete process.env.SMTP_HOST; delete process.env.SMTP_FROM;
    assert.equal((await askForReset()).status, 503);
    process.env.PASSWORD_RESET_DEV_MODE = 'true';
    const local = await askForReset();
    assert.equal(local.status, 200); assert.ok(local.developmentResetUrl);
    const body = { token: new URL(local.developmentResetUrl).hash.slice(1), password: newPassword };
    assert.equal((await request('POST', '/api/auth/reset-password', null, body)).status, 200);
    const forwarded = await fetch(url + '/api/auth/forgot-password', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.8' }, body: JSON.stringify({ email: resetUser.email }) });
    assert.equal(forwarded.status, 503);
    process.env.NODE_ENV = 'production';
    const production = await askForReset();
    assert.equal(production.status, 503); assert.equal(production.developmentResetUrl, undefined);
  });
  it('limits reset-link requests and password reset attempts', async () => {
    for (let index = 0; index < 5; index++) {
      assert.equal((await request('POST', '/api/auth/forgot-password', null, { email: 'nobody@example.test' })).status, 200);
    }
    assert.equal((await request('POST', '/api/auth/forgot-password', null, { email: 'nobody@example.test' })).status, 429);
    for (let index = 0; index < 10; index++) {
      assert.equal((await request('POST', '/api/auth/reset-password', null, { token: '0'.repeat(64), password: newPassword })).status, 400);
    }
    assert.equal((await request('POST', '/api/auth/reset-password', null, { token: '0'.repeat(64), password: newPassword })).status, 429);
  });
});

describe('Disappearing messages', () => {
  let first, second, third, firstToken, secondToken, thirdToken;
  let connections = [];
  const setMode = (mode, token = firstToken, peer = second._id) => request('PUT', `/api/messages/conversations/${peer}/disappearing`, token, { mode });
  const view = async (socket, event, peer) => new Promise((resolve, reject) => socket.timeout(4000).emit(event, { peerId: String(peer) }, (error, value) => error ? reject(error) : resolve(value)));
  const openView = async (token, peer) => {
    const socket = await openSocket(token);
    connections.push({ socket, peer });
    await view(socket, 'chat:open', peer);
    return socket;
  };
  const sendTemporary = () => send(firstToken, second._id, 'A disappearing hello');
  const read = message => request('PUT', `/api/messages/mark/${message._id}`, secondToken, {});
  before(async () => {
    const password = await bcrypt.hash('vanish-tests-password', 4);
    [first, second, third] = await User.create(['Vanish A', 'Vanish B', 'Vanish C'].map((fullName, index) => ({ fullName, email: `vanish-${index}@example.test`, password })));
    [firstToken, secondToken, thirdToken] = [first, second, third].map(user => generateToken(user._id));
  });
  beforeEach(async () => {
    await Message.deleteMany({ $or: [{ senderId: { $in: [first._id, second._id, third._id] } }, { receiverId: { $in: [first._id, second._id, third._id] } }] });
    await Conversation.deleteMany({ participants: { $in: [first._id, second._id, third._id] } });
    connections = [];
  });
  afterEach(async () => {
    for (const { socket, peer } of connections) {
      if (socket.connected) { await view(socket, 'chat:leave', peer); socket.disconnect(); }
    }
  });
  it('defaults to permanent messages and ignores sender-supplied expiry fields', async () => {
    const result = await request('POST', `/api/messages/send/${second._id}`, firstToken, { text: 'Permanent', disappearMode: '7d', expiresAt: new Date() });
    assert.equal(result.status, 201); assert.equal(result.newMessage.disappearMode, 'off'); assert.equal(result.newMessage.expiresAt, null);
    assert.equal((await request('GET', `/api/messages/${first._id}`, secondToken)).settings.mode, 'off');
  });
  it('persists a shared setting, emits it to both users, and scopes changes to the authenticated pair', async () => {
    const a = await openSocket(firstToken); const b = await openSocket(secondToken);
    const aEvent = socketEvent(a, 'conversationSettings'); const bEvent = socketEvent(b, 'conversationSettings');
    const changed = await setMode('24h');
    assert.equal(changed.status, 200); assert.equal(changed.settings.revision, 1);
    assert.equal((await aEvent).peerId, String(second._id)); assert.equal((await bEvent).peerId, String(first._id));
    assert.equal((await request('GET', `/api/messages/${first._id}`, secondToken)).settings.mode, '24h');
    assert.equal((await setMode('7d', secondToken, first._id)).settings.mode, '7d');
    await setMode('after_seen', thirdToken, first._id);
    assert.equal((await request('GET', `/api/messages/${second._id}`, firstToken)).settings.mode, '7d');
    assert.equal((await setMode('bad-mode')).status, 400);
    assert.equal((await setMode('24h', firstToken, first._id)).status, 400);
    a.disconnect(); b.disconnect();
  });
  it('keeps system notices permanent and prevents editing, reacting to or quoting them', async () => {
    await setMode('after_seen');
    const history = await request('GET', `/api/messages/${second._id}`, firstToken);
    const notice = history.messages.find(message => message.kind === 'system');
    assert.ok(notice); assert.equal(notice.disappearMode, 'off'); assert.equal(notice.seen, true);
    assert.equal((await request('PATCH', `/api/messages/${notice._id}`, firstToken, { text: 'Change notice' })).status, 404);
    assert.equal((await request('PUT', `/api/messages/${notice._id}/reaction`, firstToken, { emoji: '❤️' })).status, 404);
    assert.equal((await request('POST', `/api/messages/send/${second._id}`, firstToken, { text: 'Reply', replyTo: notice._id })).status, 404);
    assert.equal((await request('GET', '/api/messages/users', secondToken)).unseenMessages[String(first._id)], undefined);
  });
  it('removes seen messages from both clients and MongoDB only after the recipient leaves their last viewing tab', async () => {
    const permanent = await sendTemporary();
    await setMode('after_seen');
    const sender = await openSocket(firstToken);
    const tabOne = await openView(secondToken, first._id);
    const tabTwo = await openView(secondToken, first._id);
    const message = await sendTemporary();
    await read(message);
    await view(tabOne, 'chat:leave', first._id);
    assert.ok(await Message.exists({ _id: message._id }));
    await setMode('off');
    const disappeared = socketEvent(sender, 'messagesExpired');
    await view(tabTwo, 'chat:leave', first._id);
    assert.ok((await disappeared).messageIds.includes(message._id));
    assert.equal(await Message.exists({ _id: message._id }), null);
    assert.ok(await Message.exists({ _id: permanent._id }));
    const history = await request('GET', `/api/messages/${first._id}`, secondToken);
    assert.ok(!history.messages.some(item => item._id === message._id));
    sender.disconnect();
  });
  it('keeps unread messages and does not expire a received message when only its sender leaves', async () => {
    await setMode('after_seen');
    const sender = await openView(firstToken, second._id);
    const recipient = await openView(secondToken, first._id);
    const message = await sendTemporary();
    const unread = await sendTemporary();
    await read(message);
    await view(sender, 'chat:leave', second._id);
    assert.ok(await Message.exists({ _id: message._id }));
    await view(recipient, 'chat:leave', first._id);
    assert.equal(await Message.exists({ _id: message._id }), null);
    assert.ok(await Message.exists({ _id: unread._id, seen: false }));
  });
  it('expires seen messages on disconnect', async () => {
    await setMode('after_seen');
    const sender = await openSocket(firstToken);
    const recipient = await openView(secondToken, first._id);
    const message = await sendTemporary();
    await read(message);
    const expired = socketEvent(sender, 'messagesExpired');
    recipient.disconnect();
    assert.ok((await expired).messageIds.includes(message._id));
    assert.equal(await Message.exists({ _id: message._id }), null);
    sender.disconnect();
  });
  it('starts timed expiry on first read, never extends it on repeated reads, and keeps it after mode changes', async () => {
    await setMode('24h');
    const message = await sendTemporary();
    assert.equal(message.expiresAt, null);
    await read(message);
    const seen = await Message.findById(message._id);
    assert.equal(seen.expiresAt - seen.seenAt, 86400000);
    await read(message);
    const repeated = await Message.findById(message._id);
    assert.equal(+repeated.expiresAt, +seen.expiresAt);
    await setMode('off');
    assert.equal((await Message.findById(message._id)).disappearMode, '24h');
    await purgeExpiredMessages(new Date(+seen.expiresAt + 1));
    assert.equal(await Message.exists({ _id: message._id }), null);
    await setMode('7d');
    const week = await sendTemporary();
    await request('GET', `/api/messages/${first._id}?read=true`, secondToken);
    const weekly = await Message.findById(week._id);
    assert.equal(weekly.expiresAt - weekly.seenAt, 7 * 86400000);
  });
  it('hides expired text, quotes and previews before cleanup and prevents further mutations or replies', async () => {
    await setMode('24h');
    const source = await sendTemporary();
    await read(source);
    await setMode('off');
    const reply = await request('POST', `/api/messages/send/${first._id}`, secondToken, { text: 'Permanent reply', replyTo: source._id });
    assert.equal(reply.status, 201);
    await Message.updateOne({ _id: source._id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const history = await request('GET', `/api/messages/${first._id}`, secondToken);
    assert.ok(!history.messages.some(message => message._id === source._id));
    assert.equal(history.messages.find(message => message._id === reply.newMessage._id).replyTo, null);
    for (const [method, path, body] of [
      ['PATCH', `/api/messages/${source._id}`, { text: 'Revive' }],
      ['PUT', `/api/messages/${source._id}/reaction`, { emoji: '❤️' }],
      ['POST', `/api/messages/send/${second._id}`, { text: 'Quote expired', replyTo: source._id }],
    ]) assert.equal((await request(method, path, firstToken, body)).status, 404);
    const inbox = await request('GET', '/api/messages/users', firstToken);
    assert.notEqual(inbox.users.find(user => user._id === String(second._id)).lastMessage?._id, source._id);
    await purgeExpiredMessages();
    assert.equal(await Message.exists({ _id: source._id }), null);
    assert.equal((await Message.findById(reply.newMessage._id)).replyTo, null);
  });
  it('reconciles seen messages after a restart but keeps unread messages', async () => {
    await setMode('after_seen');
    const seen = await sendTemporary();
    const unread = await sendTemporary();
    await read(seen);
    await expireOrphanedSeen({ startup: true });
    assert.equal(await Message.exists({ _id: seen._id }), null);
    assert.ok(await Message.exists({ _id: unread._id }));
  });
  it('queues expired photos for Cloudinary deletion and retries failed cleanup without retaining chat content', async () => {
    const upload = cloudinary.uploader.upload;
    const destroy = cloudinary.uploader.destroy;
    cloudinary.uploader.upload = async () => ({ secure_url: 'https://example.test/photo.png', public_id: 'test-disappearing-photo' });
    try {
      await setMode('24h');
      const response = await request('POST', `/api/messages/send/${second._id}`, firstToken, { image: 'data:image/png;base64,aGVsbG8=' });
      assert.equal(response.status, 201); assert.equal(response.newMessage.imagePublicId, undefined);
      await Message.updateOne({ _id: response.newMessage._id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
      await purgeExpiredMessages();
      assert.equal(await Message.exists({ _id: response.newMessage._id }), null);
      assert.ok(await MediaCleanup.exists({ publicId: 'test-disappearing-photo' }));
      cloudinary.uploader.destroy = async () => { throw new Error('Simulated Cloudinary outage'); };
      await processMediaCleanup();
      const retry = await MediaCleanup.findOne({ publicId: 'test-disappearing-photo' });
      assert.equal(retry.attempts, 1); assert.ok(retry.nextAttemptAt > new Date());
      await MediaCleanup.updateOne({ _id: retry._id }, { $set: { nextAttemptAt: new Date(Date.now() - 1000) } });
      cloudinary.uploader.destroy = async publicId => { assert.equal(publicId, 'test-disappearing-photo'); return { result: 'ok' }; };
      await processMediaCleanup();
      assert.equal(await MediaCleanup.exists({ _id: retry._id }), null);
    } finally { cloudinary.uploader.upload = upload; cloudinary.uploader.destroy = destroy; }
  });
});
