#!/usr/bin/env bash
# Bundles the Kite Passport CLI (kpass) into the build so live mode can run on
# a host where nothing is installed, such as Vercel. Runs before `next build`
# (npm "prebuild"). Live is the default, so it runs unless KITE_PASSPORT_MODE=mock
# (set KPASS_BUNDLE=1 to bundle anyway).
set -euo pipefail

if [[ "${KITE_PASSPORT_MODE:-live}" == "mock" && "${KPASS_BUNDLE:-}" != "1" ]]; then
  exit 0
fi

dest="$(pwd)/.kpass-bundle"
if [[ -x "$dest/bin/kpass" ]]; then
  echo "kpass already bundled: $("$dest/bin/kpass" --version 2>/dev/null || echo unknown)"
  exit 0
fi

# Kite's installer needs jq; the Vercel build image can add it with dnf.
if ! command -v jq >/dev/null 2>&1; then
  if command -v dnf >/dev/null 2>&1; then
    dnf install -y -q jq >/dev/null
  else
    echo "fetch-kpass: jq is required by the kpass installer" >&2
    exit 1
  fi
fi

# Install into the project with a throwaway HOME, so the installer edits no shell rc files.
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
curl -fsSL https://cli.gokite.ai/install.sh -o "$scratch/install.sh"
HOME="$scratch" KPASS_INSTALL_DIR="$dest" bash "$scratch/install.sh"

# Ship real files, not symlinks, so file tracing copies the binary itself.
bin="$dest/bin/kpass"
if [[ -L "$bin" ]]; then cp --remove-destination "$(readlink -f "$bin")" "$bin"; fi
chmod +x "$bin"
echo "Bundled kpass: $("$bin" --version 2>/dev/null || echo "$bin")"
