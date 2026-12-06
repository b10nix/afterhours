# VPS Update, Backup & Rollback Guide

## 1. Routine Update from GitHub

```bash
cd /path/to/afterhours-v2
./deploy/scripts/vps-update.sh
```

What `vps-update.sh` does safely:
1. Aborts if local tracked files are dirty (never silently discards changes).
2. Runs `git fetch --prune` and `git pull --ff-only` (never force-pulls).
3. Validates `deploy/docker-compose.vps.yml` before touching containers.
4. Runs `./deploy/scripts/vps-backup.sh` to create a timestamped PostgreSQL dump in `backups/`.
5. Rebuilds and restarts **only** `afterhours-live-test` services (`up -d --build`).
6. Runs pending TypeORM migrations (`npx typeorm migration:run -d dist/database/data-source.js`).
7. Runs `./deploy/scripts/vps-health-check.sh`.

`x-ui` and its ports (`80`, `443`, `8080`) are never touched.

---

## 2. Database Backup & Migration Safety

Manual backup:

```bash
./deploy/scripts/vps-backup.sh
```

Check migration status before applying:

```bash
docker compose \
  --project-name afterhours-live-test \
  --env-file .env.vps \
  -f deploy/docker-compose.vps.yml \
  exec -T server npx typeorm migration:show -d dist/database/data-source.js
```

Optional test data restore (only if you explicitly want to import a dump into the isolated `afterhours_v2_live_test` DB using the `server` container's PostgreSQL 17 client tools, which support both PG 16 and PG 17 custom-format dumps):

```bash
./deploy/scripts/vps-restore.sh backups/<dump_file>.dump afterhours_v2_live_test --clean-existing
```

---

## 3. Application & Database Rollback

> [!IMPORTANT]
> Treat **application rollback** and **database rollback** separately. Never run `docker compose down -v`.

### Application Code Rollback

```bash
# 1. Identify the last known-good commit
git log -n 5 --oneline

# 2. Check out the target commit (detached or reset local branch if no unpushed commits)
git checkout <GOOD_COMMIT_SHA>

# 3. Rebuild and restart only Afterhours services
docker compose \
  --project-name afterhours-live-test \
  --env-file .env.vps \
  -f deploy/docker-compose.vps.yml \
  up -d --build

# 4. Verify health
./deploy/scripts/vps-health-check.sh
```

### Database Rollback (Only if a Migration Must Be Reverted)

1. Revert the latest migration if safe:
   ```bash
   docker compose \
     --project-name afterhours-live-test \
     --env-file .env.vps \
     -f deploy/docker-compose.vps.yml \
     exec -T server npx typeorm migration:revert -d dist/database/data-source.js
   ```
2. Or restore the pre-update dump from `backups/` using `./deploy/scripts/vps-restore.sh` (which runs PostgreSQL 17 `pg_restore` + `psql` inside the `server` container against `db`).
