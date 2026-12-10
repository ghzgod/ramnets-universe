#!/bin/bash
# usage: fetch.sh <job> [dest]   Pull jobs/out/<job>/ and the job log (default dest /tmp/ru_worker/<job>).
. "$(dirname "$0")/_common.sh"
[ $# -ge 1 ] || { echo "usage: fetch.sh <job> [dest]" >&2; exit 2; }
id="$1"; dest="${2:-/tmp/ru_worker/$id}"
mkdir -p "$dest"
rsync -rlt -e "ssh -o BatchMode=yes" "$WORKER_HOST:$RSYNC_ROOT/jobs/out/$id/" "$dest/" 2>/dev/null
for s in done failed running; do
  rsync -t -e "ssh -o BatchMode=yes" "$WORKER_HOST:$RSYNC_ROOT/jobs/$s/$id.log" "$WORKER_HOST:$RSYNC_ROOT/jobs/$s/$id.json" "$dest/" 2>/dev/null
done
echo "$dest"; ls -la "$dest"
