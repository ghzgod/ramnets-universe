#!/bin/bash
# usage: submit.sh <name> <script-file|->   Syncs the repo, queues the job, prints the job id.
. "$(dirname "$0")/_common.sh"
[ $# -eq 2 ] || { echo "usage: submit.sh <name> <script-file|->" >&2; exit 2; }
name=$(printf '%s' "$1" | tr -c 'A-Za-z0-9._-' '-')
if [ "$2" = "-" ]; then body=$(cat); else body=$(cat "$2"); fi
id="$(date +%Y%m%d-%H%M%S)-$name"
"$(dirname "$0")/sync.sh" >&2 || exit 1
# written under a non-.sh name first, so the runner never sees a partial file
printf '%s\n' "$body" | $SSH "cat > $JOBS/queue/.$id.tmp && chown 99:100 $JOBS/queue/.$id.tmp && mv $JOBS/queue/.$id.tmp $JOBS/queue/$id.sh" || exit 1
echo "$id"
