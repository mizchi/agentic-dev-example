#!/bin/sh
set -eu

destination=${1:?Pass the path for the installed outbox binary}
case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) echo "outbox binaries are available for Linux and macOS" >&2; exit 1 ;;
esac
case "$(uname -m)" in
  x86_64|amd64) arch=amd64 ;;
  aarch64|arm64) arch=arm64 ;;
  *) echo "outbox binaries are available for amd64 and arm64" >&2; exit 1 ;;
esac

checksum() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}
download() {
  curl --proto '=https' --fail --silent --show-error --location --retry 2 \
    --output "$scratch/$1" "$release/$1"
}

release=https://github.com/mizchi/outbox/releases/download/v0.1.0
manifest_sha256=bade990577ecf7fe17d1e699dcd8f34677fecd5fcf7b2dd311d2a35aa05c0bfc
asset=outbox-$os-$arch
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
download SHA256SUMS
if [ "$(checksum "$scratch/SHA256SUMS")" != "$manifest_sha256" ]; then
  echo "outbox checksum manifest did not match the pinned release" >&2
  exit 1
fi
expected=$(awk -v name="$asset" '$2 == name {print $1}' "$scratch/SHA256SUMS")
download "$asset"
if [ "$(checksum "$scratch/$asset")" != "$expected" ]; then
  echo "outbox binary checksum did not match the pinned manifest" >&2
  exit 1
fi
install -m 755 "$scratch/$asset" "$destination"
