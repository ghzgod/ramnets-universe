#!/bin/bash
# usage: wait.sh <job>   Poll every 20 s until the job is done or failed; print status; exit with the job's exit code.
. "$(dirname "$0")/_common.sh"
[ $# -eq 1 ] || { echo "usage: wait.sh <job>" >&2; exit 2; }
id="$1"
while true; do
  st=$($SSH "for s in done failed; do [ -f $JOBS/\$s/$id.sh ] && { echo \$s; exit 0; }; done; for s in queue running; do [ -f $JOBS/\$s/$id.sh ] && { echo \$s; exit 0; }; done; echo missing")
  case "$st" in
    done|failed) break ;;
    missing) echo "job $id not found" >&2; exit 3 ;;
  esac
  sleep 20
done
"$(dirname "$0")/status.sh" "$id"
rc=$($SSH "sed -n 's/.*\"exit_code\":\([0-9-]*\).*/\1/p' $JOBS/$st/$id.json")
exit "${rc:-1}"
