#!/usr/bin/env bash
#
# Sync a local directory to the R2 bucket backing static.yuseiito.com.
#
# Requires an rclone remote configured for Cloudflare R2 (rclone >= 1.59).
# See README.md for the remote setup.
#
#   ./scripts/sync.sh <local-dir>
#
# Environment overrides:
#   RCLONE_REMOTE   rclone remote name           (default: r2)
#   R2_BUCKET       destination bucket name       (default: yuseiito-static)
#   CACHE_CONTROL   Cache-Control set on uploads  (default: public, max-age=3600)
#
# Note: `rclone sync` mirrors the directory — objects in the bucket that are not
# in <local-dir> are deleted. Use `rclone copy` instead if you want additive uploads.
set -euo pipefail

LOCAL_DIR="${1:?usage: sync.sh <local-dir>}"
RCLONE_REMOTE="${RCLONE_REMOTE:-r2}"
R2_BUCKET="${R2_BUCKET:-yuseiito-static}"
CACHE_CONTROL="${CACHE_CONTROL:-public, max-age=3600}"

rclone sync "$LOCAL_DIR" "${RCLONE_REMOTE}:${R2_BUCKET}" \
  --header-upload "Cache-Control: ${CACHE_CONTROL}" \
  --progress
