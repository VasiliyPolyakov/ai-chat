# RUNBOOK — production

Server: Hetzner Cloud, Ubuntu LTS, user `deploy` (SSH key only, member of `docker`).
App directory: `~/chat` on the server.

| File in `~/chat` | What |
|---|---|
| `compose.prod.yml` | Stack definition; CI copies it on every deploy |
| `deploy.sh` | Deploy and rollback; CI copies it on every deploy |
| `.env` | `POSTGRES_PASSWORD`, `DOMAIN`; created by hand, `chmod 600`, never in git |
| `.current_tag`, `.previous_tag` | SHA running now and the one before it (written by `deploy.sh`) |

## First setup

1. Create the server with `infra/cloud-init.yml` as cloud config; firewall inbound 22, 80, 443 only.
2. DNS: A record for the domain → server IP, not proxied.
3. On the server:

   ```bash
   mkdir -p ~/chat && cd ~/chat
   umask 077
   printf 'POSTGRES_PASSWORD=%s\nDOMAIN=%s\n' "$(openssl rand -hex 32)" chat.example.com > .env
   ```

   Use hex for the password: it goes into `DATABASE_URL`, and `/`, `+`, `=` from base64 break the URL.
   Do not change the password after the first start: Postgres keeps the one from its first initialisation.

4. Copy files once by hand (later CI does it): `scp infra/compose.prod.yml infra/deploy.sh deploy@<domain>:chat/`.

## Deploy

Normal path: merge into `main` → CI jobs → `images` → `deploy` (environment `prod`).

Manual deploy of a commit that already has images in GHCR:

```bash
ssh deploy@<domain> '~/chat/deploy.sh deploy <full-git-sha>'
```

Steps: pull images (failure = no change) → `run --rm migrate` → `up -d --wait api web` → version check.
If the new version is not healthy, the script starts the previous tag again and exits with an error.

Dry run (prints commands, runs nothing): `DRY_RUN=1 DEPLOY_DIR=/tmp/x infra/deploy.sh deploy abc1234`.

## Rollback

```bash
ssh deploy@<domain> '~/chat/deploy.sh rollback'
curl -s https://<domain>/api/health   # "version" = previous SHA
```

- Rollback starts the image from `.previous_tag`. A second rollback returns to the newer one.
- **The schema is never rolled back.** `migration:revert` deletes data written by the newer version.
  The old image works with the new schema because every migration is backward compatible
  (expand → contract: add nullable columns and tables first, remove old ones a release later).
- Back to the latest version: `deploy.sh deploy <sha of main>`.

## Health is red

```bash
ssh deploy@<domain>
cd ~/chat
docker compose -f compose.prod.yml ps                  # which service is unhealthy or restarting
docker compose -f compose.prod.yml logs --tail 100 api
docker compose -f compose.prod.yml logs --tail 100 web # TLS: certificate errors, ACME rate limits
docker compose -f compose.prod.yml logs --tail 100 db
```

Note: `compose` commands need `IMAGE_TAG`. Use `export IMAGE_TAG="$(cat .current_tag)"` first.

| Symptom | Where to look |
|---|---|
| `version` did not change after deploy | CI `deploy` job log; `cat ~/chat/.current_tag` |
| No HTTPS certificate | DNS points elsewhere or is proxied; port 80 closed; `logs web` |
| api restarts in a loop | `logs api`: env (`DATABASE_URL`), failed migration in `logs migrate` |
| Disk full | `docker system df`; logs rotate at 10 MB × 5 per container |

## Logs and data

- Container logs: `docker compose -f compose.prod.yml logs <service>` (json-file, rotated).
- Database: volume `chat_db-data`. Certificates: volume `chat_caddy-data` — never delete it.
- CI access: separate key in `~/.ssh/authorized_keys` (comment `ci-deploy`). Remove that line to revoke CI.
