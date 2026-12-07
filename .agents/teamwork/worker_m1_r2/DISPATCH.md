# Dispatch — worker_m1_r2
Assigned by: orchestrator_1
Role: M1 Worker (R2 Storage Core, Env Config, Schema, Entrypoints, CSP, Asset Sync Script)
Original Request: c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\.agents\teamwork\ORIGINAL_REQUEST.md
Scope Document: c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\PROJECT.md
Working Directory: c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\.agents\teamwork\worker_m1_r2

## 2026-11-25T08:03:49Z

Sender: b1d030a4-c627-484e-8624-24904266b66d (parent)
Role: M1 Worker (worker_m1_r2) for Milestone M1: R2 Storage Core, Env Config & Schema.
Tasks:
1. Install @aws-sdk/client-s3 and @aws-sdk/s3-request-presigner in package.json dependencies (+ optional r2:sync-assets script).
2. Update .env.example and src/vite-env.d.ts.
3. Implement server/services/r2Storage.ts.
4. Implement server/routes/r2Storage.ts and mount before projectsRouter in server/index.ts and api/index.ts.
5. Update server/schema.ts with ensureColumnExists, R2 columns, and indexes.
6. Update CSP headers in server/index.ts, api/index.ts, netlify.toml, vercel.json.bak.
7. Implement scripts/upload-assets-to-r2.ts.
8. Run required verification commands (lint, build, tsc NodeNext check, upload-assets --dry-run, temp-DB + Express + HTTP S3 endpoint smoke test) and report via handoff.md + send_message.
