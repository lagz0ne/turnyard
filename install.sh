#!/bin/sh
# Puts the newest turnyard in ~/.local/bin. Set TURNYARD_BIN for another folder.
set -eu

from="${TURNYARD_FROM:-https://github.com/lagz0ne/turnyard/releases/latest/download}"
to="${TURNYARD_BIN:-$HOME/.local/bin}"

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) name=turnyard-linux-x64 ;;
  Linux-aarch64 | Linux-arm64) name=turnyard-linux-arm64 ;;
  Darwin-arm64) name=turnyard-darwin-arm64 ;;
  *)
    echo "There is no turnyard for this machine: $(uname -s) $(uname -m)." >&2
    exit 1
    ;;
esac

dir="$(mktemp -d)"
trap 'rm -rf "$dir"' EXIT
curl -fsSL "$from/$name" -o "$dir/$name"
curl -fsSL "$from/SHA256SUMS" -o "$dir/SHA256SUMS"

cd "$dir"
grep " $name\$" SHA256SUMS > sum
if command -v sha256sum > /dev/null; then
  sha256sum -c sum > /dev/null
else
  shasum -a 256 -c sum > /dev/null
fi

mkdir -p "$to"
chmod 755 "$name"
mv "$name" "$to/turnyard"
echo "turnyard $("$to/turnyard" --version) is in $to."
case ":$PATH:" in
  *":$to:"*) ;;
  *) echo "Add it to your PATH: export PATH=\"$to:\$PATH\"" ;;
esac
