# QuickChat server

Express 5, MongoDB/Mongoose, Socket.IO, JWT authentication, and local or Cloudinary image storage.

## Setup

For Atlas credentials, run `npm.cmd run db:configure` from this folder after creating a Password/SCRAM database user in Atlas. The command uses the cluster address already in `.env`, prompts for the database username and original unencoded password (hidden), verifies a read-only connection, and saves the correctly encoded URI only after authentication succeeds. Failed logins and cancelled setup leave `.env` unchanged. It also refuses to overwrite editor changes made while setup is running.

Requires Node.js 22.12 or newer and a running MongoDB instance.

```powershell
Copy-Item .env.example .env
npm.cmd ci
npm.cmd start
```

Fill in `.env`:

- `MONGODB_URI`: MongoDB connection string; database name is selected separately.
- `MONGODB_DB`: defaults to `chat-app`, preserving the original app's database name.
- `JWT_SECRET`: a long random secret; newly issued tokens expire after seven days.
- `CLIENT_ORIGIN`: comma-separated frontend origins; defaults to `http://localhost:5173`. Include `http://127.0.0.1:5173` if using that address.
- `PORT`: defaults to 5000.
- `IMAGE_STORAGE`: `local` (default) saves photos in this server's `uploads` folder. `LOCAL_UPLOAD_DIR` optionally selects another absolute directory. This directory must survive server restarts and deployments; back it up with the database. Use a persistent volume when running in a container.
- `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`: required only when `IMAGE_STORAGE=cloudinary`.

The server fails at startup if the database connection or required authentication configuration is unavailable. Existing users and messages remain compatible; new message fields have defaults. Mongoose creates the new message indexes automatically under its default settings.

## Connections and chat access

Accounts must connect before chatting, including accounts with earlier message history. The inbox lists accepted connections only. Find people searches profile names (literal, case-insensitive, up to 50 results) and returns only public name, avatar, bio, and connection state. Requests appear under Received or Sent; the recipient can accept or decline, and the sender can cancel. Crossed requests do not automatically connect people.

MongoDB's `connections` collection stores one canonical participant pair with `pending`, `accepted`, or `none` status, the requester, timestamps, and a monotonic revision. Atomic transitions and a unique pair index prevent duplicate/crossed requests from bypassing acceptance. Supply the displayed `revision` when accepting, dismissing, or removing to reject stale actions.

Either participant can remove a connection. Both clients close that chat and photo viewer, clear cached history, and refresh requests and online status. History remains in MongoDB and becomes available only after another request is accepted. Disappearing messages keep their original expiry behavior, including seen messages expiring when removal closes their last chat view.

The server checks accepted connections for history, sending (including a second check after image upload), read receipts, edits, unsends, reactions, timer changes, typing, and opening a chat view. These restrictions apply even to direct API/socket calls. Online status is sent only to accepted connections. Local/Cloudinary image URLs retain the existing link-based delivery described below.

## Password recovery

The login and signup forms have a show/hide password button. **Forgot password?** opens an email form, followed by a page to choose and confirm a new password.

For email delivery, configure `CLIENT_URL` (the frontend URL), `SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM`, and, if your provider requires authentication, `SMTP_USER` and `SMTP_PASS` in `.env`. Port 465 uses TLS; port 587 requires STARTTLS. Set `CLIENT_URL` to an HTTPS address in production. The transport uses [Nodemailer's SMTP configuration](https://nodemailer.com/smtp).

For local testing without an email provider, the local `.env` enables `PASSWORD_RESET_DEV_MODE=true`. A successful request shows an **Open reset link** on the page. This is available only for direct localhost requests, when SMTP is absent and `NODE_ENV` is not `production`; forwarded requests cannot use it. `.env.example` defaults this option to `false`. This mode is for testing your own local accounts; email delivery is the normal ownership check.

Reset links expire after 15 minutes and can be used once. Only a SHA-256 hash of the token is stored in MongoDB. Tokens are sent in the link fragment, which is not sent in HTTP page requests. Successful resets remove the reset fields, advance the account's session version, and disconnect its existing sockets. New logins use the updated session version. These controls follow [OWASP's password recovery guidance](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html).

Public email-mode responses do not identify whether an account exists. Requests are limited per IP to five reset emails and ten reset submissions per 15 minutes. These limits use memory in this single-process server; multiple instances need a shared rate-limit store.

## API

All connection routes, message routes, and profile/check routes require the existing `token` header or `Authorization: Bearer <token>`.

| Method | Path | Purpose |
| --- | --- | --- |
| POST | /api/auth/signup | Register with name, email, password, optional bio |
| POST | /api/auth/login | Sign in |
| POST | /api/auth/forgot-password | Request a reset link with `{ email }` |
| POST | /api/auth/reset-password | Set a password with `{ token, password }` |
| GET | /api/auth/check | Validate session |
| PUT | /api/auth/update-profile | Update name/bio, optional data-URL profile picture |
| GET | /api/connections/search?q=:name | Search public profiles and connection states |
| POST | /api/connections/:peerId/request | Send a connection request |
| POST | /api/connections/:peerId/accept | Recipient accepts a pending request; optional `{ revision }` |
| DELETE | /api/connections/:peerId/request | Decline incoming or cancel outgoing request; optional `{ revision }` |
| DELETE | /api/connections/:peerId | Remove an accepted connection; optional `{ revision }` |
| GET | /api/messages/users | Accepted connections, last messages, unread counts, incoming/outgoing requests and connection states |
| GET | /api/messages/:peerId | Last 50 messages, ascending order in the response |
| GET | /api/messages/:peerId?before=:messageId | Earlier page |
| PUT | /api/messages/mark/:messageId | Mark received message read |
| POST | /api/messages/send/:peerId | Send text/image and optional replyTo message ID |
| PATCH | /api/messages/:messageId | Edit own text within 15 minutes |
| DELETE | /api/messages/:messageId | Unsend own message; content is scrubbed |
| PUT | /api/messages/:messageId/reaction | Toggle/replace your emoji reaction |
| PUT | /api/messages/conversations/:peerId/disappearing | Set shared mode with `{ mode: 'off' / 'after_seen' / '24h' / '7d' }` |
| POST | /api/messages/conversations/:peerId/leave | Fallback leave notification; only expires messages received by the authenticated user |

Add `read=true` to a history request to mark the returned incoming messages read. Omitting it or using `read=false` leaves read state unchanged. History includes `hasMore`.

Text is limited to 4000 characters. Uploads must be base64 PNG/JPEG/WebP/GIF images up to 10 MB decoded; JSON requests allow 14 MB for base64 overhead. Local uploads also check the image signature against the declared type. The client optimizes still photos over 2 MB before uploading, preserving transparency and keeping GIF animation. Replies must reference a non-unsent message in the same conversation. Reactions are limited to ❤️ 😂 😮 😢 🔥 👍.

Local image URLs use `/uploads/<random filename>`. MongoDB stores the URL and an internal storage ID; image bytes are stored on disk. The client resolves these paths against `VITE_BACKEND_URL`. Static image responses use `nosniff` and `no-store`; anyone with a complete image URL can view it, as with the previous Cloudinary delivery. Keep the server's uploads directory; removing it breaks stored photo links. Multiple server instances require shared media storage or Cloudinary.

Responses use `success` plus appropriate HTTP status codes: 400 validation, 401 authentication, 403 connection required, 404 unavailable message/user, 409 conflict, and 500 internal failure. Concurrent message mutations use Mongoose optimistic concurrency; retry on a 409.

## Disappearing message storage and cleanup

`conversations` stores a canonical key for the two participant IDs, the shared mode, its revision, and who changed it. History includes the latest `settings`. Setting changes also create permanent system notices; notices cannot be edited, reacted to, quoted, or unsent. Existing messages are not converted when the setting changes.

Each new user message snapshots `disappearMode` from the database. The server ignores sender-supplied expiry fields. The first read atomically sets `seenAt`; for timed messages it also sets `expiresAt` to 24 hours or 7 days later. Repeated read receipts do not restart the timer.

For `after_seen`, Socket.IO tracks visible chat views per user/peer/socket. Seen incoming messages expire when their recipient leaves their final view, closes the page, or disconnects. A five-second reconciliation grace handles read/leave requests arriving out of order. Unread messages stay available. Startup reconciles previously seen messages whose views were lost during a restart.

A worker runs every two seconds. It deletes expired message documents, clears their reply references, and emits `messagesExpired` to both users. Queries and reply population exclude expired content immediately, independently of cleanup timing. On reconnect, the client discards cached history and refetches it; expiry events also prevent late HTTP/socket responses from restoring deleted messages.

`mediacleanups` queues storage IDs for expired photos. Cleanup deletes local files or requests Cloudinary deletion with cache invalidation, and retries after five minutes on failure. New uploads record their storage ID internally; the ID is excluded from message responses and previews. Previously downloaded copies cannot be revoked.

Run the normal `server.js` entry point so the cleanup worker starts. If the app is stopped, timed deadlines remain in MongoDB and cleanup resumes on startup. Expiry uses an ordinary index rather than MongoDB TTL so deletion can scrub replies, queue media cleanup, and notify clients reliably. A multiple-instance deployment needs a shared view/presence store and a coordinated cleanup worker.

## Socket contract

Connect with `io(serverUrl, { auth: { token } })`. Query-string user IDs are not used for identity.

Server events:

- `getOnlineUsers`: array of online accepted connection IDs; users remain online until their last socket closes.
- `connectionChanged`: `{ peerId, connection: { status: 'none' / 'incoming' / 'outgoing' / 'accepted', revision } }`, sent to both participants and all their tabs. Refetch the inbox and ignore snapshots older than the cached revision.
- `newMessage`: populated message, sent to both participants and all their tabs.
- `messageUpdated`: edited, unsent, or reacted message.
- `messagesSeen`: `{ readerId, peerId, messageIds, messages: [{ _id, seenAt, expiresAt }] }`.
- `conversationSettings`: `{ peerId, mode, revision, updatedAt, updatedBy }`.
- `messagesExpired`: `{ senderId, receiverId, messageIds }`; remove content and quotes from every tab.
- `typing`: `{ senderId, isTyping }`.
- `sessionExpired`: the account password was reset; sign out locally before the server disconnects the socket.

Client event: `typing` with `{ receiverId, isTyping }`. The server supplies the authenticated sender and throttles positive typing events. The client expires typing after 4.5 seconds.

Visible chat lifecycle events: `chat:open` and `chat:leave`, both with `{ peerId }`. They support acknowledgement callbacks and are serialized per socket to preserve navigation order.

## Integration tests

```powershell
npm.cmd test
```

Tests use the local MongoDB service at `mongodb://127.0.0.1:27017`. Set `TEST_MONGODB_URI` to use a test MongoDB instance instead. The test account must be allowed to create/drop a database.

Each run generates its own `quickchat_test_<random UUID>` database, creates synthetic accounts/messages, and drops only that exact database during cleanup. Tests never use `MONGODB_DB` or the application database.

Coverage includes password serialization, validation, simulated upload failure, cross-user message authorization, reply scope, edit expiry, reaction toggling, unsend/quote scrubbing, pagination/unread counts, forged socket identities, live updates/read receipts, typing sender identity, and multiple tabs.

Connection tests cover public-profile search, stranger/pending restrictions, recipient-only acceptance, duplicate and crossed requests, cancellation and decline, stale revisions, removal by either participant, every message mutation after removal, retained history after reconnection, live multi-tab updates, private presence and typing, view revocation, and removal during image upload.

Local upload tests use a disposable temporary directory and cover photos over 2 MB, the exact 10 MB limit, malformed/disguised images, profile photos, disk retrieval, disappearing-photo deletion, and traversal rejection. They do not require Cloudinary credentials.

Password recovery tests additionally cover token hashing, matching public responses, expiry, replacement and reuse, concurrent reset attempts, password validation, session/socket revocation, email failures, local-only preview restrictions, and rate limits. SMTP delivery is stubbed, so tests do not send real emails.

Disappearing-message tests cover shared settings, system notices, unchanged permanent messages, multiple views, recipient-versus-sender exit, disconnect, first-read timing, unchanged deadlines, expired API/quote/preview filtering, restart cleanup, and Cloudinary cleanup retries. Timed tests advance fixture deadlines rather than waiting 24 hours or 7 days.

See the client README for the audit summary and remaining product/production work. This server still uses a single-process presence map; a multi-instance deployment needs a shared Socket.IO adapter and presence store.
