#!/usr/bin/env bash
set -euo pipefail

[[ "$RELEASE_SHA" =~ ^[a-f0-9]{40}$ ]]
headers=$(mktemp)
trap 'rm -f "$headers"' EXIT
attempts=${1:-12}
# Render's free plan sleeps idle services, so the first request can take well over 15 seconds
# while the instance wakes. Each request gets a generous timeout, and the total wait is bounded by
# attempts x (request timeout + retry delay). Both knobs are overridable for tests.
request_timeout=${RENDER_REQUEST_TIMEOUT_S:-45}
retry_delay=${RENDER_RETRY_DELAY_S:-15}
[[ "$attempts" =~ ^[1-9][0-9]*$ ]]
[[ "$request_timeout" =~ ^[1-9][0-9]*$ ]]
[[ "$retry_delay" =~ ^[0-9]+$ ]]

for ((attempt = 1; attempt <= attempts; attempt++)); do
  main_revision=$(git ls-remote --exit-code origin refs/heads/main | cut -f1)
  if [[ "$main_revision" != "$RELEASE_SHA" ]]; then
    echo "Release $RELEASE_SHA was superseded by main at $main_revision." >&2
    exit 1
  fi

  if status=$(curl --silent --show-error --connect-timeout 10 --max-time "$request_timeout" \
    -H 'Cache-Control: no-cache' -D "$headers" -o /dev/null -w '%{http_code}' "$RENDER_ORIGIN/api/ready"); then
    revision=$(awk 'tolower($0) ~ /^x-campusbus-revision:/ { sub(/^[^:]*:[ \t]*/, ""); sub(/[ \t\r]*$/, ""); print }' "$headers")
    if [[ "$status" == 200 && "$revision" == "$RELEASE_SHA" ]]; then
      echo "Render is ready at $RELEASE_SHA."
      exit 0
    fi
    if [[ ! "$revision" =~ ^[a-f0-9]{40}$ ]]; then
      revision='missing or invalid'
    fi
    echo "Attempt $attempt/$attempts. Render returned HTTP $status, revision $revision."
  else
    echo "Attempt $attempt/$attempts. Render readiness request failed."
  fi
  if ((attempt < attempts)); then sleep "$retry_delay"; fi
done

echo "Render did not report HTTP 200 and release $RELEASE_SHA." >&2
exit 1
