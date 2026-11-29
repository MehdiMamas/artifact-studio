# Server mode: your own GitHub App

Each install creates its own GitHub App (there is no shared one). The App asks for read access to Contents and Metadata, and sends push events.

## One-time registration (about 5 minutes)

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
