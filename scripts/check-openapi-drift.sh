#!/usr/bin/env bash
# Fails when the local openapi.yaml copy differs from toko-api's source of truth.
#
# Usage: pnpm api:drift   (TOKO_API_DIR defaults to ../toko-api, relative to the repo root)
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

TOKO_API_DIR=${TOKO_API_DIR:-../toko-api}

if [ ! -f "$TOKO_API_DIR/openapi.yaml" ]; then
  echo "openapi drift check: $TOKO_API_DIR/openapi.yaml not found (set TOKO_API_DIR)" >&2
  exit 1
fi

diff -u "$TOKO_API_DIR/openapi.yaml" openapi.yaml || {
  echo "openapi.yaml drifted from toko-api; run pnpm api:sync && pnpm api:generate"
  exit 1
}
echo "openapi.yaml matches $TOKO_API_DIR/openapi.yaml"
