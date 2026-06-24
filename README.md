# yuseiito-static

Static file host for `static.yuseiito.com`.

A single Cloudflare Worker, bound to a private R2 bucket, serves objects over a
custom domain. R2 is never exposed directly — every read goes through the Worker,
which adds edge caching and a seam for future per-path access control.

## Architecture

```
Browser ──HTTPS──▶ static.yuseiito.com (Worker custom domain)
                        │
                        ├─ Cache API (caches.default) ── hit ─▶ return
                        │
                        └─ miss ─▶ R2 binding .get(key) ─▶ Response
                                   (+ ctx.waitUntil(cache.put))
```

- Path → key mapping: `/` and `/dir/` resolve to `index.html`; otherwise the path
  is the object key.
- `GET` / `HEAD` only. Conditional (`If-None-Match` → 304) and `Range` (→ 206)
  requests are supported. Missing objects fall back to `404.html` if present.
- Access control is deferred. `resolveAccess()` in `src/index.ts` always returns
  `"public"` in v1; path-prefix Basic/Auth0 gating slots in there later.

## Layout

| Path              | Purpose                                          |
| ----------------- | ------------------------------------------------ |
| `src/index.ts`    | Worker: routing, R2 fetch, caching, access seam  |
| `test/serve.test.ts` | Vitest (workers pool) tests for serving logic |
| `wrangler.jsonc`  | Worker config: R2 binding, custom domain route   |
| `scripts/sync.sh` | rclone wrapper to upload content to R2           |

Serving content is **not** stored in this repo; it is synced into R2 separately.

## Develop

```sh
npm install
npm test          # runs the Vitest suite against a simulated R2 binding
npm run typecheck
npm run dev        # local Worker at http://localhost:8787 (wrangler dev)
```

`wrangler types` runs automatically before `test`/`typecheck` to regenerate
`worker-configuration.d.ts` (gitignored).

## Deploy

Deployment is wired through **Cloudflare Workers Builds** (GitHub integration):
pushing to the repo triggers Cloudflare to build and deploy the Worker. Do not run
`wrangler deploy` locally.

One-time setup (run once by an admin):

```sh
wrangler r2 bucket create yuseiito-static
```

The custom domain `static.yuseiito.com` is provisioned from the `routes` entry in
`wrangler.jsonc` on first deploy (the zone is already on Cloudflare).

## Upload content

Configure an rclone remote for R2 (rclone >= 1.59). Get an R2 API token (Access Key
ID / Secret) from the Cloudflare dashboard, then add a remote — for example in
`~/.config/rclone/rclone.conf`:

```ini
[r2]
type = s3
provider = Cloudflare
access_key_id = <ACCESS_KEY_ID>
secret_access_key = <SECRET_ACCESS_KEY>
endpoint = https://<ACCOUNT_ID>.r2.cloudflarestorage.com
region = auto
acl = private
```

Then sync a local directory into the bucket:

```sh
./scripts/sync.sh ./path/to/content
```

`rclone sync` mirrors the directory (deletes bucket objects absent locally). Put an
`index.html` and optional `404.html` at the directory root.

> Secrets (the R2 API token, rclone config) must never be committed. The Worker
> itself needs no secrets — it reads R2 through its binding.
