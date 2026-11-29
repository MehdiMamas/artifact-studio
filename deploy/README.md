# Self-hosting

Blueprint: https://claude.ai/artifact/6fwudhCLQKLUKiv2hqcKYv (boards Deploy, Deployment, Security). Two ways to run it; neither costs a hosting bill.

## Docker (compose)

Needs Docker with the compose plugin. The image carries the pinned render engine (the same Playwright image CI renders in), Node 24, git and the PlantUML jar, runs as a non-root user, and keeps all data in the `studio-data` volume at `/data`.

1. Register your GitHub App first (the last section of this file) and keep the values it gives you.
2. Copy `.env.example` to `.env`, run `chmod 600 .env`, and fill in the App values and `STUDIO_TOKEN_KEY` (`node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))'`). Set `STUDIO_PUBLIC_URL` to the address people will open.
3. Start it:

   ```sh
   docker compose up -d
   ```

4. Check it: `curl http://127.0.0.1:7420/healthz` answers `{"ok":true}`, and `docker compose ps` shows `healthy`.

The port is published on `127.0.0.1` only (`STUDIO_BIND`), logs are JSON files kept by Docker with rotation (50 MB x 5), and the container restarts unless you stop it.

### Public HTTPS and webhooks (optional)

Friends opening your install, and push webhooks, need a public https address. Caddy is the example: point a DNS name at the machine, open ports 80 and 443, set `STUDIO_DOMAIN`, `STUDIO_PUBLIC_URL=https://<that name>` and `STUDIO_WEBHOOKS=1` in `.env`, then:

```sh
docker compose -f compose.yaml -f compose.caddy.yaml up -d
```

Caddy fetches its own certificate (config in `deploy/Caddyfile`). Any other proxy or tunnel works the same way: forward to port 7420.

### Registering the GitHub App

Use `deploy/register-app.html` as described in the last section. In its steps 3 and 4, instead of the secret files, put the values in `.env`: `GITHUB_APP_ID`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_WEBHOOK_SECRET`, `GITHUB_APP_PRIVATE_KEY` (the PEM with newlines written as `\n`) and `STUDIO_TOKEN_KEY`. (Or mount the files and use the `*_FILE` variables.)

### Updating

```sh
git fetch --tags && git checkout vX.Y.Z && docker compose up -d --build
```

At start, when the version changed, the server first copies `studio.db` to `studio.db.pre-v<version>` in the data volume, then runs migrations; no manual backup is needed for an update. Roll back by checking out the previous tag, restoring that copy over `studio.db` (`docker compose cp`, as under Backup) and running the same command. The version is `package.json`'s `version`, so bump it when you tag. Take the Backup below for regular off-machine copies.

### Backup

Everything worth keeping is `studio.db` in the volume (reviews, comments, sign-ins). Clones (`repos/`) and renders (`store/`) are rebuilt from Git on demand and need no backup. Take a consistent copy while it runs, then copy it out:

```sh
docker compose exec studio node -e "new (require('node:sqlite').DatabaseSync)('/data/studio.db').exec(\"VACUUM INTO '/data/studio.db.bak'\")"
docker compose cp studio:/data/studio.db.bak ./studio.db.bak
docker compose exec studio rm /data/studio.db.bak
```

Keep `.env` (or your secret files) somewhere private and separate: the stored tokens cannot be read without `STUDIO_TOKEN_KEY`. To restore on a new machine: start once, `docker compose stop`, copy the file back to `/data/studio.db` (`docker compose cp ./studio.db.bak studio:/data/studio.db`), and `docker compose up -d`.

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
