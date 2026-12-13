#!/bin/sh
set -eu
cd "$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)"
out=client/public
logo="$out/brand/campusbus-logo.svg"
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT HUP INT TERM

cp "$logo" "$out/favicon.svg"
inkscape "$logo" --export-type=png --export-width=1024 --export-filename="$tmp/logo.png"
magick "$tmp/logo.png" -strip -resize 512x512 -define png:compression-level=9 "$out/brand/campusbus-logo.png"
magick "$tmp/logo.png" -strip -resize 512x512 -define webp:lossless=true -define webp:method=6 "$out/brand/campusbus-logo.webp"
for row in '16 favicon-16x16.png' '32 favicon-32x32.png' '180 apple-touch-icon.png' '192 icon-192x192.png' '512 icon-512x512.png'; do
  set -- $row
  magick "$tmp/logo.png" -strip -resize "${1}x${1}" -define png:compression-level=9 "$out/$2"
done
magick "$tmp/logo.png" -strip -define icon:auto-resize=16,32,48 "$out/favicon.ico"
inkscape docs/branding/social/social-layout.svg --export-type=png --export-filename="$tmp/social.png"
magick "$tmp/social.png" \( "$tmp/logo.png" -resize 344x344 \) -gravity east -geometry +38+0 -composite -strip -define png:compression-level=9 "$out/brand/social-preview.png"
