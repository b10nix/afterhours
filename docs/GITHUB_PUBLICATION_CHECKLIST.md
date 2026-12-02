# GitHub Publication Checklist

Use this checklist before initializing/pushing `afterhours-v2` to GitHub.

> [!IMPORTANT]
> **Repository Visibility:** Create the GitHub repository as **Private**. This codebase contains application-specific operational logic, Telegram integration, and deployment scripts.

---

## 1. Secret & Sensitive File Audit Findings

During pre-publication auditing of `afterhours-v2`, the following sensitive items were identified:

| File | Finding | Remediation Applied / Required |
| :--- | :--- | :--- |
| `server/.env.example` | Contained **real** `TELEGRAM_BOT_TOKEN`, `TELEGRAM_API_ID`, `TELEGRAM_API_HASH`, `TELEGRAM_VAULT_CHAT_ID`, `TELEGRAM_VAULT_STRING_SESSION`, and `ADMIN_TELEGRAM_USER_IDS`. | **Sanitized** to placeholders in `server/.env.example`. **Rotate** these Telegram credentials if `server/.env.example` was ever shared outside this machine. |
| `deploy/.env` | Contains real Telegram & Cloudflare R2 credentials (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_API_HASH`, `TELEGRAM_VAULT_STRING_SESSION`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`). | Excluded by updated `.gitignore` (`.env`, `.env.*`). **Never commit.** |
| `server/.env` | Contains real `TELEGRAM_BOT_TOKEN`. | Excluded by updated `.gitignore`. **Never commit.** |
| `deploy/secrets/*`, `secrets/*` | Contains `sc_cookies.txt` and `youtube-cookies.txt` / `youtube-cookie-01.txt`. | Excluded by `.gitignore` and `.dockerignore`. **Never commit.** |
| `client/.env.development.local` | Contains `VITE_ENABLE_DEV_LOGIN=true` (local dev flag only). | Excluded by `.gitignore` (`*.local`, `.env.*.local`). |

---

## 2. Pre-Push Verification Commands

`afterhours-v2` does not yet have a `.git` directory. Run these commands from `afterhours-v2/` before pushing:

```bash
cd afterhours-v2

# 1. Initialize Git repository on main branch
git init -b main

# 2. Verify what would be staged (confirm NO .env, secrets/, server/data/, or cookie files appear)
git status --ignored -s
git status

# 3. Stage files and inspect staged list
git add .
git diff --cached --name-only

# 4. Verify no secrets in staged files
git diff --cached | grep -E "TELEGRAM_BOT_TOKEN=|TELEGRAM_VAULT_STRING_SESSION=|R2_SECRET_ACCESS_KEY=|CF_API_TOKEN=" || echo "OK: No secret values detected"

# 5. Initial commit
git commit -m "chore: prepare Afterhours V2 for GitHub and VPS live testing"

# 6. Add private GitHub remote and push (SSH recommended)
git remote add origin git@github.com:<YOUR_ORG_OR_USER>/afterhours-v2.git
git push -u origin main
```

---

## 3. VPS Read-Only Deploy Key Setup (Recommended for Private Repos)

On the VPS, use a read-only SSH Deploy Key instead of a personal GitHub PAT:

```bash
# On the VPS:
ssh-keygen -t ed25519 -C "afterhours-vps-deploy" -f ~/.ssh/afterhours_deploy -N ""
cat ~/.ssh/afterhours_deploy.pub
```

1. In GitHub: **Repository → Settings → Deploy keys → Add deploy key**.
2. Paste `~/.ssh/afterhours_deploy.pub` and leave **Allow write access** **unchecked** (read-only).
3. Configure `~/.ssh/config` on the VPS:

```sshconfig
Host github-afterhours
  HostName github.com
  User git
  IdentityFile ~/.ssh/afterhours_deploy
  IdentitiesOnly yes
```

4. Clone using `git clone git@github-afterhours:<YOUR_ORG_OR_USER>/afterhours-v2.git`.
