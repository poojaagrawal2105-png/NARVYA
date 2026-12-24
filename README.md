# AutoLek Route Manager (production build)
Node 22.13+ (built-in SQLite, no compiler needed) · Express · JWT cookie login (admin / staff roles)

## Run
    npm install
    cp .env.example .env      # fill JWT_SECRET and ADMIN_PASSWORD
    node --env-file=.env server.js
JWT secret is generated automatically on first start (saved in data/jwt.secret). Admin login: `admin` / password from .env.
Open http://localhost:3100/back, sign in as `admin`, add staff logins under **Staff**. Staff enter cash on **Cash**. Admin confirms on **Cash**, then this PC posts the receipt in BUSY. The public Narvya site is separate and is not changed by this app.

## Go live (required for GPS)
Phones only allow GPS on **HTTPS**. Deploy on a VPS/Render/Railway, put it behind HTTPS (Caddy/nginx/platform TLS), keep NODE_ENV=production, and use a persistent disk for DB_PATH. Back up the `data/` folder daily.

## What the server enforces
- Staff see only their own routes; only admins create routes/customers/users.
- Check-in time and distance are computed on the server. Outside CHECKIN_RADIUS_M (200 m), weak GPS, or GPS off => saved as "GPS Exception".
- Stops can only be checked in on the day of the route, once.
- Passwords hashed (bcrypt), login rate-limited, CSV export protected from formula injection.
- Staff back office asks for login before any cash, route, or visit screen.
- Official BUSY receipt is created only after admin confirm. Party name in BUSY must match the customer BUSY name. The website saves the receipt through the BUSY API, then sends WhatsApp through the existing gateway. This does not click or type in the open BUSY window. Keep the WhatsApp gateway running. One BUSY post or send runs at a time.
- To use the main BUSY on another laptop with this same server, copy the Desktop folder `BUSY-LAPTOP` to that laptop, start `START-TUNNEL.bat` on this PC, paste the tunnel address into the laptop `config.json`, then start `START.bat` on the laptop. Staff open the tunnel address `/back`.
