# Training dashboard

A private, phone-first dashboard built on my own Coros data: a consistency calendar, workout
deep-dives, recovery trends, and a warning when training load is building toward an overuse
injury.

It is being built in milestones. [SCOPE.md](SCOPE.md) says what v1 includes and
[PLAN.md](PLAN.md) tracks progress. So far the app is a locked shell: password sign-in, the
four tabs, and a Settings screen that shows what is set up.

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
3. From the project's API settings, note the **project URL** and the **secret key** (older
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
   | `SUPABASE_URL` | The project URL from Supabase |
   | `SUPABASE_SERVICE_KEY` | The secret key from Supabase |
   | `APP_URL` | The service's public address, e.g. `https://your-app.onrender.com`, no trailing slash |

4. Deploy, then open the address on your phone.

### 3. Check it

- Before signing in, only the password box shows.
- After signing in, **Settings** lists Password protection and Database, each with a green
  dot. An amber or red dot comes with a line saying what to fix.

Changing `DASHBOARD_PASSWORD` or `SESSION_SECRET` signs every device out. Eight wrong passwords
from one address lock sign-in from that address for 15 minutes.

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
