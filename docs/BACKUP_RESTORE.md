# Backups and restore

Supabase Free has no managed backups, so CloudPulse makes its own.

## What is backed up
`.github/workflows/backup.yml` runs every night at 19:17 UTC (02:17 in Bangkok) and on demand:

- `auth.users` (data only) and every table in the `public` and `private` schemas (data only).
- The schema is **not** in the backup. It always comes from the migrations in git, so a restore never brings back an old or tampered schema.
- The two dumps are put in one tar file and encrypted with [age](https://age-encryption.org) to a public key. GitHub only ever holds the encrypted file and the public key.
- Stored as a GitHub Actions artifact for 7 days (free for private repositories within the Actions storage quota; one backup is a few MB at beta scale (est.)).

## One-time setup (Grant)
1. On your own computer: `age-keygen -o cloudpulse-backup.key`. It prints `Public key: age1…`.
2. Keep `cloudpulse-backup.key` offline (password manager or USB). Without it, backups cannot be read by anyone, including you.
3. In GitHub → Settings → Secrets and variables → Actions, add:
   - `BACKUP_AGE_RECIPIENT` = the `age1…` public key
   - `SUPABASE_DB_URL` = the Supabase **session pooler** connection string (Project Settings → Database), with the database password.
4. Run the workflow once by hand (Actions → Nightly database backup → Run workflow) and check an artifact appears.

Until both secrets exist the job succeeds without doing anything and prints a notice.

## Restore
1. Create a fresh database with the current schema: a new Supabase project followed by `supabase db push`, or locally `make db-reset`.
2. Download the artifact (`cloudpulse-backup`) from the workflow run and unzip it to get `cloudpulse-<time>.tar.age`.
3. Run:
   ```bash
   scripts/restore.sh cloudpulse-<time>.tar.age cloudpulse-backup.key "postgresql://postgres:<password>@<host>:5432/postgres"
   ```
   The script refuses a database that already has organizations, asks you to type `RESTORE` for hosted Supabase targets, restores `auth.users` first and then the application data inside one transaction with triggers disabled, and prints row counts.
4. Users keep their passwords (hashes are in `auth.users`). Sessions are not restored; everyone signs in again.

## Restore drill (2026-12-10, local Postgres 16)
Dumped two local test databases with the same commands as the workflow, encrypted with a fresh age key, restored into a new database built from the migrations, and compared row counts table by table. Every table matched, including `auth.users` (14), `profiles` (14), `organizations` (5), `organization_members` (7), `incident_events` (6), `audit_logs` (29), `check_results`, `worker_runs`, `notification_deliveries` and `private.quota_snapshots`.

Not yet done: a drill against a real Supabase project (needs the production project, so it is on Grant's checklist).
