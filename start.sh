#!/bin/sh
set -eu
cd "$(dirname "$0")"
umask 077
case "$(uname -sm)" in
  "Darwin x86_64") os=darwin ;;
  "Linux x86_64") os=linux ;;
  *) echo "Intel Mac or x86-64 Linux required"; exit 1;;
esac
command -v ffmpeg >/dev/null || { echo 'Install compatible FFmpeg first'; exit 1; }
mkdir -p private
chmod 700 private
cd private
if [ ! -f camera.json ]; then echo "Configure private/camera.json first (see README.md)" >&2; exit 1; fi
ln -sf "../dist/go2rtc_${os}_amd64" go2rtc
exec "../dist/patio-$os"
