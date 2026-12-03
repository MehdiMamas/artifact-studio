# Self-hosting

Blueprint: https://claude.ai/artifact/6fwudhCLQKLUKiv2hqcKYv (boards Deploy, Deployment, Security). Two ways to run it; neither costs a hosting bill.

## Docker (compose)

Needs a Linux x86-64 host (the image is built for x86-64 only: the pinned render engine is an amd64 image) with Docker and Compose 2.24 or newer (`docker compose version`). The image is about 4 GB on disk; it carries the pinned render engine (the same Playwright image CI renders in), Node 24, git and the PlantUML jar. It runs as a non-root user (uid 1000) on a read-only filesystem with no capabilities, 2 GB of memory and a process cap, and keeps all data in the `studio-data` volume at `/data`.

The four secrets are files in `./secrets`, mounted into the container at `/run/secrets` and read through the `*_FILE` variables. `.env` holds only the plain values. (For a quick try on your own machine you can put everything in `.env` instead; see the end of step 5.)

1. Decide the public address first: `http://127.0.0.1:7420` for your own machine, or `https://<your name>` for friends (it must be https, and its DNS must point at this machine). The GitHub App is registered for that exact address, so changing it later means registering again.
2. Get the code and pull the image (`ghcr.io/mehdimamas/artifact-studio`, published with every release, with an SBOM and build provenance; pin a version with `STUDIO_VERSION=0.2.0`, default `latest`):

   ```sh
   git clone https://github.com/MehdiMamas/artifact-studio.git && cd artifact-studio
   GITHUB_APP_ID=0 GITHUB_APP_CLIENT_ID=0 docker compose pull
   ```

   To build the image from this checkout instead (the 4 GB build), run `GITHUB_APP_ID=0 GITHUB_APP_CLIENT_ID=0 docker compose build`; it gets the same name, so the rest is unchanged. (The two placeholder values only satisfy compose's required-variable check; the real ones come in step 4.)
3. Register the GitHub App. Open `deploy/register-app.html` in any browser (it is a plain file, no Node needed), type your address from step 1 and press the button. If the address is on the internet, tick the webhooks box. On GitHub's page press **Create GitHub App**; GitHub then sends the browser to `<address>/github-app-created?code=XXXX`, which is a 404: copy `XXXX` from the address bar (it works once, for one hour).
4. Turn that code into the secret files (the image already has Node; this writes `./secrets/*` and `.env`):

   ```sh
   mkdir -m 700 secrets
   set -o pipefail   # bash or zsh: a failed curl must stop the line below, not leave an empty .env
   curl -fsS -X POST -H "Accept: application/vnd.github+json" https://api.github.com/app-manifests/XXXX/conversions \
     | docker run --rm -i --user "$(id -u):$(id -g)" -v "$PWD/secrets:/out" -v "$PWD/deploy/convert-app.mjs:/convert.mjs:ro" \
         --entrypoint node ghcr.io/mehdimamas/artifact-studio:${STUDIO_VERSION:-latest} /convert.mjs /out > .env.new && mv .env.new .env
   openssl rand -hex 32 > secrets/token-key
   chmod 644 secrets/*
   echo "STUDIO_PUBLIC_URL=<your address from step 1>" >> .env
   ```

   You should now see `private-key.pem`, `client-secret`, `webhook-secret` and `token-key` in `secrets/`, and the App id in `.env`. The files are 0644 inside a 0700 folder so the container user can read them whoever owns them on the host; keep `./secrets` out of backups that others can read, and keep a private copy of `token-key` (stored tokens cannot be read without it).
5. Start it and wait until it is healthy:

   ```sh
   docker compose up -d --wait
   ```

   Then `curl http://127.0.0.1:7420/healthz` answers `{"ok":true}`, and `docker compose ps` shows `healthy`. The port is published on `127.0.0.1` only (`STUDIO_BIND`); do not set it to `0.0.0.0` over plain http, because the sign-in cookie is Secure and the browser drops it. Use the Caddy example below for a public address.

   Quick local route instead of secret files: put `GITHUB_APP_CLIENT_SECRET`, `GITHUB_WEBHOOK_SECRET`, `GITHUB_APP_PRIVATE_KEY` (PEM with newlines as `\n`) and `STUDIO_TOKEN_KEY` in `.env` and start with `docker compose -f compose.yaml -f compose.env.yaml up -d --build`. Values in the environment can be read by anyone who can run `docker inspect`, so use the files for anything shared.

Logs are JSON files kept by Docker with rotation (50 MB x 5), and the container restarts unless you stop it. `docker compose down` keeps your data; **never add `-v`**, it deletes the `studio-data` volume with the database.

### Public HTTPS and webhooks (optional)

Friends opening your install, and push webhooks, need a public https address. Caddy is the example: point a DNS name at the machine, open ports 80 and 443, set `STUDIO_DOMAIN`, `STUDIO_PUBLIC_URL=https://<that name>` and `STUDIO_WEBHOOKS=1` in `.env`, then:

```sh
docker compose -f compose.yaml -f compose.caddy.yaml up -d --wait
```

Caddy fetches its own certificate (config in `deploy/Caddyfile`, which also limits webhook bodies to 1 MB). Any other proxy or tunnel works the same way: forward to port 7420.

`compose.caddy.yaml` sets `STUDIO_TRUST_PROXY=1` for you (Caddy sets `X-Forwarded-For` itself, replacing anything a client sent): the rate limit (600 API requests a minute per signed-in session, per address for anyone else) then counts each visitor by their real address. Without it, everyone behind the proxy shares one address. With any other proxy, set it yourself in `.env`. Never set it when the port is reachable without the proxy, because then a client could choose its own address.

### Updating

```sh
STUDIO_VERSION=X.Y.Z docker compose up -d --pull always --wait
# or build it yourself: git fetch --tags && git checkout vX.Y.Z && docker compose up -d --build --wait
```

When the new version has pending migrations, or its version differs from the last one that started, the server first copies `studio.db` to `studio.db.pre-v<version>` in the data volume, then migrates; the marker moves on only after the migrations succeeded, so a failed upgrade is retried. The newest 3 copies are kept and an existing copy is never overwritten, so no manual backup is needed for an update. The version is `package.json`'s `version`, so bump it when you tag.

**Roll back** after a bad update. A copy is named for the version being started and holds the data from before that version ran. So if you updated from 1.2.0 to 1.3.0 and 1.3.0 broke, the copy to restore is `studio.db.pre-v1.3.0` (the version that broke), and you then go back to the 1.2.0 code. Stop the server first; the restore runs as the container user, so the file stays owned by it:

```sh
docker compose stop studio
docker compose run --rm --no-deps studio ls -l /data          # find studio.db.pre-v1.3.0
docker compose run --rm --no-deps studio sh -c "rm -f /data/studio.db-wal /data/studio.db-shm && cp -a /data/studio.db.pre-v1.3.0 /data/studio.db"
STUDIO_VERSION=1.2.0 docker compose up -d --pull always --wait   # or: git checkout v1.2.0 && docker compose up -d --build --wait
```

Anything written after the update started is lost by this restore. The `-wal` and `-shm` files belong to the database being replaced; removing them is what keeps the old file from being mixed with newer writes.

### Backup

Everything worth keeping is `studio.db` in the volume (reviews, comments, sign-ins). Clones (`repos/`) and renders (`store/`) are rebuilt from Git on demand and need no backup. Take a consistent copy while it runs (it replaces an older `studio.db.bak`), then copy it to the host:

```sh
docker compose exec -T studio node dist/cli/index.js backup /data/studio.db.bak
mkdir -p backups && docker compose cp studio:/data/studio.db.bak ./backups/studio.db.bak
```

`docker compose cp` writes the file as root on the host; that is fine for a backup. Keep `./secrets` (or `.env`) somewhere private and separate: the stored tokens cannot be read without `STUDIO_TOKEN_KEY`.

**Restore** on this or a new machine (start it once so the volume exists, then): the restore container writes as the container user, so ownership is right and `docker compose cp` into the volume, which would make a root-owned file, is not used.

```sh
docker compose stop studio
docker compose run --rm --no-deps -v "$PWD/backups:/in:ro" studio sh -c "cp /in/studio.db.bak /data/studio.db && rm -f /data/studio.db-wal /data/studio.db-shm"
docker compose up -d --wait
```

### Nightly backup, restic and weekly clean-up

The server collects garbage weekly (stamp: `/data/gc.stamp`) and at once when the disk passes 80%; at 90% it stops background renders and at 95% new renders end `failed` with `store_full`. `GET /healthz` returns `{ok, queue, engine, disk: {used, state}}` for your monitor (`state` is `ok`, `warn` from 80%, `low` from 90%, `full` from 95%; Settings shows "Storage is nearly full" from 90%). The clean-up drops renders nobody opened for 30 days, and under pressure the least recently opened go first; a background frame skipped at 90% says it is waiting for storage and renders on the next request. Logs are JSON lines on stdout (`docker compose logs studio`). The nightly copy is a host job:

```sh
# crontab -e   (every night at 03:10; keeps a dated copy)
10 3 * * * cd /srv/artifact-studio && docker compose exec -T studio node dist/cli/index.js backup /data/studio.db.bak && docker compose cp studio:/data/studio.db.bak ./backups/studio-$(date +\%F).db
```

Send `./backups` off the machine with restic (once: `restic -r <repo> init`; then after the cron line):

```sh
restic -r <repo> backup ./backups ./secrets && restic -r <repo> forget --keep-daily 7 --keep-weekly 4 --prune
```

Try the restore above after setting this up and after each update; a backup that was never restored is a guess.

### Rotating secrets

The webhook secret, client secret and private key are changed in the GitHub App settings; put the new value in `./secrets` and run `docker compose up -d --force-recreate studio`. `STUDIO_TOKEN_KEY` is not rotated in place: a new key cannot read the stored tokens, so everyone signs in again.

### Without Docker (after npm publish)

Not available yet: the package is not published. Once it is, `npx artifact-studio serve [folder]` runs the local viewer on `127.0.0.1` with no GitHub App.

---

## Server mode: your own GitHub App

Each install creates its own GitHub App (there is no shared one). The App asks for read access to Contents and Metadata, and sends push events.

### One-time registration (about 5 minutes)

1. Open `deploy/register-app.html` in a browser. Type your public address (`http://127.0.0.1:7420` on your own machine) and press the button. If the address is on the internet, tick the webhooks box.
2. GitHub shows its confirmation page. Press **Create GitHub App**. GitHub then sends your browser to `<address>/github-app-created?code=XXXX`. That page is a 404; copy `XXXX` from the address bar. It works once, for one hour.
3. Turn the code into the App's secrets (run once; the files stay outside the repository and readable only by you):

   ```sh
   umask 077; mkdir -p ~/.artifact-studio/secrets && cd ~/.artifact-studio/secrets
   curl -fsS -X POST -H "Accept: application/vnd.github+json" https://api.github.com/app-manifests/XXXX/conversions > app.json
   node -e 'const a=require("./app.json"),w=require("fs").writeFileSync;w("private-key.pem",a.pem);w("client-secret",a.client_secret);w("webhook-secret",a.webhook_secret||require("crypto").randomBytes(32).toString("hex"));console.log("GITHUB_APP_ID="+a.id,"GITHUB_APP_CLIENT_ID="+a.client_id)'
   node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))' > token-key
   rm app.json
   ```

4. Start the server with those values (a `_FILE` variable reads the secret from a file):

   ```sh
   export GITHUB_APP_ID=... GITHUB_APP_CLIENT_ID=...          # printed in step 3
   export GITHUB_APP_PRIVATE_KEY_FILE=~/.artifact-studio/secrets/private-key.pem
   export GITHUB_APP_CLIENT_SECRET_FILE=~/.artifact-studio/secrets/client-secret
   export GITHUB_WEBHOOK_SECRET_FILE=~/.artifact-studio/secrets/webhook-secret
   export STUDIO_TOKEN_KEY_FILE=~/.artifact-studio/secrets/token-key
   export STUDIO_PUBLIC_URL=http://127.0.0.1:7420             # your public address
   export STUDIO_WEBHOOKS=1                                   # only if you ticked webhooks
   npm run studio -- server
   ```

5. Open the address, choose **Sign in with GitHub**, install the App on the repositories you want, then choose them in Studio.

You should see the Welcome screen after sign-in, and your repositories in the chooser after the install.

Without webhooks the server polls with `git fetch` every 60 seconds; with them it also checks every 6 hours. The webhook URL `<address>/webhooks/github` needs a public https address; a laptop on `127.0.0.1` uses polling.

Keep `STUDIO_TOKEN_KEY` safe: losing it signs everyone out, and anyone holding it together with the database can read the stored GitHub tokens. Browsers accept the sign-in cookie on `http://127.0.0.1` and `localhost`; any other address needs https.
