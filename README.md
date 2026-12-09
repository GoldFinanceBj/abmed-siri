# SIRI ABMed

Système d'information de régulation intégré de l'Agence Béninoise du
Médicament (REG-PHARMA phase 2). Règles et organisation : `CLAUDE.md`.

```bash
docker compose up -d
cp .env.exemple .env.local        # poser BJ_SESSION_SECRET (openssl rand -base64 48)
corepack pnpm install
pnpm migrer -- --pays bj
pnpm amorcer -- --pays bj --courriel admin.essai@siri.invalid --nom Essai --prenom Ada
pnpm dev                          # http://localhost:3000 — compte Keycloak d'essai : admin.essai / essai-admin-2026
```
