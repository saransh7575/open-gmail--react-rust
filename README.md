# OpenInstagram

A fast, photography-first social web app built on **React 19**, **Vite 8**, **Tailwind CSS v4**, **Express 4**, **SQLite (WAL + FTS5)**, and **binary MessagePack WebSocket RPC** with automatic HTTP fallback.

## Features

- **Home Feed**: Multi-slide photo carousels, double-tap heart burst, likes, nested comments, share-to-DM, and save-to-collections.
- **24-Hour Stories**: Stories tray with unseen gradient rings and a fullscreen Story Viewer supporting progress bars, pause/next/prev, likes, and direct DM replies.
- **Explore**: Discovery grid filtered by category or `#hashtag`.
- **Reels**: Vertical snap-scroll media view.
- **Search**: Slide-out full-text search across posts (`posts_fts` FTS5), users, and hashtags.
- **Direct Messages**: Real-time WebSocket chat inbox with shared post cards and unread counters.
- **Notifications**: Real-time activity drawer for likes, comments, follows, story likes, and story replies.
- **Create Composer**: Upload JPEG, PNG, or WebP photos (verified server-side), build carousels, apply CSS film filters (`original`, `clarendon`, `gingham`, `moon`, `lark`, `warm`), choose aspect ratios (`4:5`, `1:1`, `16:9`), or publish a 24-hour story.
- **Profiles & Collections**: Story ring, editable bio/website/theme, posts and saved grids, and custom saved collections.
- **Auth & Demo Account**: Register/login with email or handle, or sign in instantly as the seeded `@saransh` demo account from the auth modal.
- **Light & Dark Mode + PWA**: Theme toggle synced to user preferences, web app manifest, and service worker support.

## Tech Stack

| Layer | Technology |
| --- | --- |
| Frontend | React 19, TypeScript, Vite 8, Tailwind CSS v4, `lucide-react` |
| Transport | Binary MessagePack (`@msgpack/msgpack`) over WebSocket (`/ws`) with HTTP `POST /api/rpc` fallback |
| Backend | Node.js, Express 4, `ws`, `compression` |
| Database | SQLite via `better-sqlite3` (`WAL` mode, 64 MB page cache, 256 MB mmap, `FTS5` search index) |
| Security | `crypto.scryptSync` password hashing, timing-safe verification, SHA-256 hashed opaque session tokens held in JS memory, magic-byte upload validation |

## Getting Started

1. Install dependencies:
   ```bash
   npm install
   ```
2. Start the development server (Express + Vite middleware + WebSocket RPC on port `3000`):
   ```bash
   npm run dev
   ```
3. Open `http://localhost:3000`.

The SQLite database (`data/instagram.sqlite`) and uploaded images (`data/uploads/`) are initialized and seeded automatically on first boot. If `./data` is not writable, storage falls back to `/tmp/openinstagram-data`.

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Run `tsx server.ts` with Vite middleware on port `3000` |
| `npm run build` | Build the client (`dist/`) and bundle `server.ts` to `server.js` |
| `npm run build:bun` | Same build using Bun for the Vite step |
| `npm start` | Start the production server (`NODE_ENV=production node server.js`) |
| `npm run lint` | Run TypeScript type checking (`tsc --noEmit`) |
| `npm run clean` | Remove `dist/` and `server.js` |

To run the unit tests for formatting and media helpers:
```bash
npx tsx --test src/lib/format.test.ts
```

## HTTP & WebSocket Endpoints

- `GET /api/health` — Returns server status, SQLite journal mode, and connected WebSocket client count.
- `POST /api/upload` — Authenticated binary image upload (`image/jpeg`, `image/png`, `image/webp`, max `5 MB`), validated by magic bytes and stored under `data/uploads/` with UUID filenames.
- `GET /api/uploads/:filename` — Serves validated uploaded images with `X-Content-Type-Options: nosniff` and immutable caching.
- `POST /api/rpc` — MessagePack or JSON HTTP fallback matching the WebSocket RPC contract (`Authorization: Bearer <token>`).
- `WS /ws` — Primary binary MessagePack RPC channel with live broadcast events (`post_created`, `post_deleted`, `like_updated`, `comment_added`, `story_created`, `follow_updated`, `dm_message`, `notification_created`).

## RPC Methods

- **App / Auth**: `app.bootstrap`, `auth.bind`, `auth.demo`, `auth.register`, `auth.login`, `auth.logout`
- **Users / Follows**: `users.profile`, `users.updateProfile`, `follows.toggle`
- **Posts / Search**: `posts.feed`, `posts.explore`, `posts.reels`, `posts.search`, `posts.get`, `posts.create`, `posts.delete`
- **Engagement**: `likes.togglePost`, `likes.toggleComment`, `comments.list`, `comments.create`, `comments.delete`
- **Stories**: `stories.list`, `stories.create`, `stories.markSeen`, `stories.toggleLike`, `stories.reply`
- **Collections**: `collections.all`, `collections.create`, `collections.delete`, `collections.togglePost`
- **Direct Messages**: `dm.conversations`, `dm.open`, `dm.messages`, `dm.send`
- **Notifications**: `notifications.list`, `notifications.markAllRead`

## Security Safeguards

- Passwords are salted and hashed with `scrypt`, and session tokens are stored hashed (`SHA-256`) in SQLite and kept in memory on the client rather than `localStorage`.
- All SQL statements are parameterized, and private WebSocket events (`dm_message`, `notification_created`) are delivered only to the intended participant sockets.
- Photo uploads verify file magic bytes, limit payloads to `5 MB`, allow only JPEG/PNG/WebP, and enforce path confinement inside the uploads directory.
- Media URLs and profile websites are validated to reject unsafe protocols such as `javascript:` or `data:`.

## Project Structure

```text
server.ts              # Express server, uploads, HTTP RPC fallback, WebSocket server
server/db.ts           # SQLite WAL schema, FTS5 setup, auth helpers, seed data
server/handlers.ts     # RPC method dispatcher and real-time broadcasts
shared/types.ts        # Shared domain and RPC TypeScript contracts
src/App.tsx            # App shell, navigation, theme, and live event sync
src/lib/rpc.ts         # Binary MessagePack WebSocket client with HTTP fallback
src/lib/format.ts      # Pure formatting, caption parsing, filters, and media helpers
src/lib/format.test.ts # Unit tests (node:test)
src/components/        # Feed, Stories, Explore, Reels, Messages, Profile, Modals, Drawers
public/                # PWA manifest, icon, and service worker
```
