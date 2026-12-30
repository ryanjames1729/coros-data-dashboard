# Training dashboard

A private, phone-first dashboard built on my own Coros data: a consistency calendar, workout
deep-dives, recovery trends, and a warning when training load is building toward an overuse
injury.

It is being built in milestones. [SCOPE.md](SCOPE.md) says what v1 includes and
[PLAN.md](PLAN.md) tracks progress. So far the app has password sign-in, the four tabs, a
Settings screen that shows what is set up, and the Coros sign-in with a connection check.

> This repository is public. Training data, tokens and passwords never go in it. They live in
> Supabase and in Render's environment settings.

## How it runs

- **Render** runs the Node and Express server.
- **Supabase** stores the data.
- **GitHub Actions** runs the tests on every push. From milestone M3 it also starts the
  hourly Coros sync.

## Setup

### 1. Supabase

1. Create a project at [supabase.com](https://supabase.com).
2. Open the **SQL editor**, paste in the whole of [`supabase/schema.sql`](supabase/schema.sql)
   and run it. Run it again after any update that changes that file; it skips what already
   exists.
3. From the project's API settings, note the **project URL** (`https://<project-ref>.supabase.co`)
   and the **secret key** (older
   projects call it the `service_role` key). The secret key gives full access to the data, so
   it only ever goes into Render.

### 2. Render

1. Create a **Web Service** from this repository.
2. Use these settings:

   | Setting | Value |
   |---|---|
   | Branch | `claude/clever-newton-dqwl69` during the build, `main` after handover |
   | Runtime | Node |
   | Build command | `npm install` |
   | Start command | `npm start` |
   | Health check path | `/healthz` |

3. Add the environment variables:

   | Variable | Value |
   |---|---|
   | `DASHBOARD_PASSWORD` | The password you will type to open the dashboard. Make it long. |
   | `SESSION_SECRET` | Any long random string. Render's **Generate** button works. |
   | `SUPABASE_URL` | The project URL from Supabase. It looks like `https://abcdefgh.supabase.co`. Not the dashboard address in your browser's address bar. |
   | `SUPABASE_SERVICE_KEY` | The secret key from Supabase |
   | `APP_URL` | The service's public address, e.g. `https://your-app.onrender.com`, no trailing slash |
   | `TOKEN_KEY` | Any long random string. Encrypts the Coros sign-in before it is stored. Render's **Generate** button works. |

4. Deploy, then open the address on your phone.

### 3. Check it

- Before signing in, only the password box shows.
- After signing in, **Settings** lists Password protection and Database, each with a green
  dot. An amber or red dot comes with a line saying what to fix.

Changing `DASHBOARD_PASSWORD` or `SESSION_SECRET` signs every device out. Eight wrong passwords
from one address lock sign-in from that address for 15 minutes.

### 4. Connect Coros

1. In **Settings**, tap **Connect Coros** and sign in on Coros's own page.
2. Back in Settings, the Coros row turns green. Tap **Run connection check**. It lists the
   tools Coros offers and takes one small sample from each one this app reads.
3. **Download sample pack** saves the full responses from that check. They include your own
   health data, so keep the file private.

What the connection can and cannot do:

- **Read-only.** Coros's sign-in grants write access as well; it has no read-only option. The
  app keeps a fixed list of read-only tools in
  [`src/coros/client.js`](src/coros/client.js) and refuses to call anything else.
- **Encrypted at rest.** The Coros tokens are stored in Supabase encrypted with `TOKEN_KEY`.
  Changing `TOKEN_KEY` makes the stored sign-in unreadable, so you would connect again.
- **Long-lived.** The app renews the sign-in by itself. If Coros ever stops accepting it,
  Settings asks you to connect again.
- **Disconnect** revokes the sign-in at Coros and deletes the stored tokens. Synced data stays.

The app finds your regional Coros server by itself (for US accounts, `mcpus.coros.com`). If
calls fail because your account lives in another region, set `COROS_MCP_URL` on Render to
that region's address, for example `https://mcpeu.coros.com/mcp`, and connect again.

## Running it locally

Needs Node 22.

```bash
npm install
cp .env.example .env    # then fill in the values
npm run dev             # http://localhost:3000
```

Without the Supabase values the app still starts, and Settings says that nothing is being
saved.

## Tests

```bash
npm test
```
