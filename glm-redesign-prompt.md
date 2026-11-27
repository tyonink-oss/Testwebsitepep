# Prompt for GLM: serve the redesign on a second localhost port

Paste the block below into GLM on the machine that already serves the site on port 8090.
It leaves that instance alone and adds a second one for the `redesign` branch on port 8091.

```
You are working on the machine that already serves the Daltonproof website on http://localhost:8090
from the `main` branch of https://github.com/tyonink-oss/Testwebsitepep.git, with a watcher that
redeploys on every push. DO NOT change, stop or restart that instance, its directory, its watcher
or anything listening on port 8090.

GOAL
Serve the `redesign` branch of the same repository as a SECOND, fully separate instance on
port 8091, and keep it up to date automatically whenever that branch receives a new push, so I
can compare the old site (8090, branch main) with the redesign (8091, branch redesign) side by side.

STEPS
1. Look at how the 8090 instance is run and updated (systemd unit, pm2, tmux/screen session, cron
   or a watcher script). Tell me what you found in one or two lines. Use the same mechanism for the
   new instance so both are managed the same way.
2. Check `node -v`. The app needs Node.js 22.13 or newer (it uses the built-in `node:sqlite`).
   Use the same Node installation as the 8090 instance.
3. Make a separate checkout next to the existing one, never inside it:
     git clone --branch redesign --single-branch https://github.com/tyonink-oss/Testwebsitepep.git ~/daltonproof-redesign
     cd ~/daltonproof-redesign && npm ci
4. Create ~/daltonproof-redesign/.env with exactly these lines (find <HOST> yourself: the Tailscale
   name or IP of this machine from `tailscale status` / `tailscale ip -4`; use localhost if
   Tailscale is not installed):
     PORT=8091
     BASE_URL=http://<HOST>:8091
     ADMIN_EMAIL=admin@example.test
     ADMIN_PASSWORD=redesign-preview-2026
     SEED_PLACEHOLDER_WALLETS=true
   The app stores its database, signing key and uploads in ./data inside its own directory, so the
   new instance automatically has its own data, separate from the 8090 instance. Do not point
   DATA_DIR at the other instance's data.
5. Start it so that it survives a logout and restarts after a crash:
     cd ~/daltonproof-redesign && npm start
   (`npm start` reads .env by itself.) Send its output to ~/daltonproof-redesign/server.log.
6. Add an updater for this checkout only. Every 30 seconds:
     git -C ~/daltonproof-redesign fetch --quiet origin redesign
     if the local HEAD differs from origin/redesign:
        git -C ~/daltonproof-redesign reset --hard origin/redesign
        run `npm ci` only when package-lock.json changed in that update
        restart the 8091 instance
   `reset --hard` is safe here because this directory is deploy-only and `data/` and `.env` are
   git-ignored. Never run it in the 8090 directory.
7. Verify and show me the output:
     curl -fsS http://127.0.0.1:8091/healthz        -> ok
     curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8091/          -> 200
     curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8090/          -> 200 (old site still up)

RULES
- Never edit the code in either checkout, and never commit or push anything.
- Never delete a `data` directory.
- If port 8091 is already in use, stop and ask me which port to use instead.
- If a step fails, show me the exact error and stop; do not improvise around it.

WHEN DONE, REPORT
- The two addresses (old: http://<HOST>:8090, redesign: http://<HOST>:8091) and the admin login for the redesign
  (http://<HOST>:8091/admin, the email and password from step 4).
- Where the checkout, the log file and the updater live, and the commands to stop, start and restart the 8091 instance.
```

## Branches

| Branch | What it is | Served on |
|---|---|---|
| `main` | Current design (dark console) | port 8090, existing watcher |
| `redesign` | The complete redesign, updated as it is built | port 8091, set up by the prompt above |
| `backup-v1-dark-console` | Frozen backup of the site before the redesign | not served |

To go back to the old design at any time: `git checkout backup-v1-dark-console`.
