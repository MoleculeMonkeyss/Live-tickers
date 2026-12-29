# Putting the website online

You need a domain name, a small server with a disk that is kept (1 GB of memory is a sensible start), and an email provider that offers SMTP.

## Option A: your own server with Docker

This includes automatic https through Caddy.

1. Point your domain’s DNS “A” record at the server.
2. Install Docker, copy this folder to the server and go into it.
3. Create `.env` (`npm run setup` on your own computer makes most of it, then copy it over securely). Set:
   ```
   BASE_URL=https://help.example.co.za
   DOMAIN=help.example.co.za
   SMTP_HOST=…   SMTP_PORT=587   SMTP_USER=…   SMTP_PASS=…
   MAIL_FROM=Shaun’s Digital Helping Hand <hello@example.co.za>
   ```
   Put each setting on its own line. Docker Compose sets `NODE_ENV`, `DATA_DIR` and `TRUST_PROXY` for you.
4. Start it: `docker compose up -d --build`
5. Look for problems: `docker compose logs web`

To update: copy the new files over and run `docker compose up -d --build`. Your data is kept in the `app-data` volume. Never run `docker compose down -v`, because `-v` deletes it.

## Option B: a managed host

Any host that runs a Dockerfile **and offers a persistent disk** will do.

- Mount the disk and set `DATA_DIR` to its path. The app runs as user `node` (id 1000), which must be able to write there.
- Add the settings from `.env.example` as environment variables, with `NODE_ENV=production`.
- Set `TRUST_PROXY=1` (check how many proxies your host uses).
- Run exactly one copy.
- Check the host’s upload size and time limits. If they are lower than the limits in your dashboard, large files will fail.

To make the secrets without an `.env` file: `npm run set-password -- --print` and `npm run setup-2fa -- --print`.

## Email

- Follow your provider’s steps for SPF and DKIM on your domain, or messages may land in spam.
- After starting, open Settings in the dashboard and press **Send me a test email**.

## Backups

Everything is in the data folder. `npm run backup` makes a safe copy of the database and files in `backups/`. With Docker:

```bash
docker compose exec web node scripts/backup.js /data/backups
docker compose cp web:/data/backups ./backups
docker compose exec web rm -r /data/backups
```

Backups contain customers’ private files. Encrypt them, keep them off the server, and delete old ones in line with your privacy page. Keep a copy of `.env` somewhere safe too: without the same `APP_SECRET`, existing private links stop working.

To restore: stop the site, put `helping-hand.db` and `files/` back in the data folder, remove any `helping-hand.db-wal` and `-shm` files, and start it.

## Extra care

- Proxies and hosts may keep access logs. Private links appear in web addresses, so turn access logs off or keep them for a short time. The supplied Caddy setup does not write them.
- Install server updates, and run `npm audit` and `npm update` from time to time.
