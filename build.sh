#!/bin/sh
set -eu
cd "$(dirname "$0")"
case "$(uname -sm)" in
  "Darwin x86_64") os=darwin ;;
  "Linux x86_64") os=linux ;;
  *) echo "Intel Mac or x86-64 Linux required"; exit 1;;
esac
mkdir -p dist
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
case "$os" in
 darwin)
 asset=go2rtc_darwin_amd64.tar.gz
 digest=b9103d0c3e1f95c08a6284dc37814acc7145460665f1876f6cf898f2b6ec9e89 ;;
 linux)
 asset=go2rtc_linux_amd64
 digest=1929e3f41bbb9dae76e0180a25271f019c66e291aef316e225fd044fbb51686c ;;
esac
go test ./...
go build -trimpath -o "dist/patio-$os" .
curl -fsSL "https://github.com/AlexxIT/go2rtc/releases/download/v1.11.0/$asset" -o "$tmp/download"
if command -v sha256sum >/dev/null; then
  echo "$digest  $tmp/download" | sha256sum -c -
else
  echo "$digest  $tmp/download" | shasum -a 256 -c -
fi
if [ "$os" = darwin ]; then
  tar -xOf "$tmp/download" go2rtc_darwin_amd64 > "$tmp/relay"
else
  mv "$tmp/download" "$tmp/relay"
fi
install -m 755 "$tmp/relay" "dist/go2rtc_${os}_amd64"
