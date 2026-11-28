# Leads

Finds contractors within a radius (up to 500 miles) that have **no website** (or only a Facebook/Yelp-style page), and lets you work through them like a to-do list.

Two tabs:

- **Cold call:** contractors with no website, sorted by rating, checked off as you call.
- **In person:** "hubs" of up to 10 walk-in shops (barbers, phone stores, music stores, boutiques, bakeries…) with no website,
  all within about a mile of each other, around home base in Fenton, MO. Check off each stop as you visit; finish all of them to conquer the hub.
  One scout is about 294 Google searches (~$10). "Find more hubs" searches slightly different spots each time to turn up new shops.

## Run it on your Mac

```bash
npm start
```

Then open http://localhost:5190. Your phone can use the "On your phone" address the terminal prints, as long as it's on the same Wi-Fi.
With no API key it runs on sample data so you can try it.

## Connect Google (real leads)

1. Go to https://console.cloud.google.com, create a project, and turn on billing.
2. Enable **Places API (New)**.
3. Go to Credentials → Create credentials → API key. Restrict it to "Places API (New)".
4. Copy `.env.example` to `.env` and paste the key after `GOOGLE_PLACES_API_KEY=`.
5. Restart `npm start`.

## Put it online (Railway)

Every push to `main` on GitHub redeploys the app.

1. Sign in at https://railway.com with GitHub → **New Project** → **Deploy from GitHub repo** → pick `Lead-Tracker-2027`.
2. In the service, open **Variables** and add:
   - `GOOGLE_PLACES_API_KEY` — your Google key
   - `APP_PASSWORD` — the password you'll sign in with (make it long)
   - `DATA_DIR` = `/data`
3. Right-click the service (or use the **+ Create** menu) → **Volume** → mount path `/data`. This keeps your lists and call history between deploys.
4. **Settings → Networking → Generate Domain.** That's your app's address.
5. Open the address on your phone, sign in, then Share → **Add to Home Screen**.

Don't set `PORT` or `HOST` on Railway; it provides them.

## Cost

Each search is one Google "Text Search Enterprise" request: **$35 per 1,000, and the first 1,000 each month are free.**
A full 150-mile scan with all 10 niches is about 700 searches; 500 miles is about 5,800. The New list sheet shows an estimate before you start,
and `MAX_REQUESTS_PER_SCAN` (default 1,500) is a hard stop. Searches cover the closest areas first, so a capped scan trims the far edge.
A budget alert in Google Cloud is worth setting too.

## How it works

- The radius is split into 80 km tiles. Dense tiles (St. Louis metro) automatically split into smaller tiles, because Google returns at most 60 results per search.
- A business is kept if Google lists no website, or the only website is Facebook, Instagram, Yelp, Nextdoor, Angi, etc. (tagged "Facebook only" and so on).
- Permanently closed businesses are dropped.
- Lists, call check-offs and notes are saved in `db.json` inside `DATA_DIR` (default `data/`).
- When `APP_PASSWORD` is set, every page and API call needs a sign-in. Eight wrong tries locks that address out for 15 minutes.
