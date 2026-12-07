## 2026-11-26T01:02:45Z

Sender: `0ea75b70-8188-46ed-85a2-1ce856e6262d`
Role: `worker_m1_it2_v2` (`teamwork_worker`)

Scope:
1. `server/services/r2Storage.ts` & `scripts/upload-assets-to-r2.ts` (Explorer 1): strict MIME normalization, `R2_BLOCKED_CONTENT_TYPES`, `R2_ALLOWED_CONTENT_TYPES_BY_FOLDER`, `validateContentType`, wire into `createPresignedUploadUrl` and `putObjectBuffer` (with `allowSvgInAssets`), update `scripts/upload-assets-to-r2.ts` to pass `allowSvgInAssets: true`.
2. `server/services/r2Storage.ts` validation hardening (Explorer 2): `R2_ACCOUNT_ID_REGEX`, `ASCII_CONTROL_CHAR_REGEX`, `ENCODED_TRAVERSAL_REGEX`, reject control chars & encoded traversal tokens, reject leading/trailing `/` on filename in `buildObjectKey`, require `Number.isInteger(input.sizeBytes)`, validate `R2_ACCOUNT_ID` when `R2_ENDPOINT` is unset.
3. `server/schema.ts` & `server/index.ts` (Explorer 3): `ensureIndexExists(sql)` helper and split grouped index blocks for `dtr_generator`, `dtr_storage`, and `signing_workspace_documents`; add `${r2CspOrigins}` to `frame-src` in `server/index.ts`.

Hard constraints:
- Integrity mode `demo`: do NOT read `tests/` or `.env`.
- Strict write ownership: ONLY modify `server/services/r2Storage.ts`, `scripts/upload-assets-to-r2.ts`, `server/schema.ts`, `server/index.ts`.
