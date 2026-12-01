#!/usr/bin/env sh
# Downloads the free DB-IP "IP to City Lite" database (MMDB, CC BY 4.0) to
# infra/geoip/dbip-city-lite.mmdb. DB-IP publishes a new file every month;
# re-run this script monthly (the server reads the file at startup, so
# restart it afterwards). If the current month's file is not published yet
# (404), the previous month's file is used.
#
# Attribution (required by the licence): "IP Geolocation by DB-IP" — https://db-ip.com
set -eu

DIR=$(cd "$(dirname "$0")" && pwd)
OUT="$DIR/dbip-city-lite.mmdb"
BASE="https://download.db-ip.com/free"

current=$(date -u +%Y-%m)
# Previous month, portable (no GNU date -d needed).
y=$(date -u +%Y); m=$(date -u +%m); m=${m#0}
if [ "$m" -eq 1 ]; then pm=12; py=$((y - 1)); else pm=$((m - 1)); py=$y; fi
previous=$(printf '%04d-%02d' "$py" "$pm")

tmp="$OUT.download.gz"
trap 'rm -f "$tmp" "$OUT.tmp"' EXIT

ok=""
for month in "$current" "$previous"; do
  url="$BASE/dbip-city-lite-$month.mmdb.gz"
  echo "downloading $url"
  if curl -fsSL --retry 3 -o "$tmp" "$url"; then ok=$month; break; fi
  echo "  not available ($month)"
done
[ -n "$ok" ] || { echo "error: no DB-IP City Lite file found for $current or $previous" >&2; exit 1; }

gunzip -c "$tmp" > "$OUT.tmp"
mv -f "$OUT.tmp" "$OUT"
echo "wrote $OUT ($ok, $(wc -c < "$OUT") bytes)"
echo "IP Geolocation by DB-IP (https://db-ip.com), CC BY 4.0"
