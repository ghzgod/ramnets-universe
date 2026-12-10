#!/bin/bash
# usage: status.sh [job]   No arg: list queue/running/done/failed, newest first. With a job id: state plus log tail.
. "$(dirname "$0")/_common.sh"
if [ $# -eq 0 ]; then
  $SSH "cd $JOBS; for s in queue running done failed; do
    for f in \$(ls -1 \$s/*.sh 2>/dev/null | sort -r); do
      id=\$(basename \$f .sh); info=''
      [ -f \$s/\$id.json ] && info=\$(sed -n 's/.*\"exit_code\":\([0-9-]*\).*\"duration_s\":\([0-9]*\).*/exit=\1 dur=\2s/p' \$s/\$id.json)
      printf '%-8s %s %s\n' \$s \$id \"\$info\"
    done
  done"
else
  id="$1"
  $SSH "cd $JOBS; for s in queue running done failed; do
    if [ -f \$s/$id.sh ]; then echo \"state: \$s\"; [ -f \$s/$id.json ] && cat \$s/$id.json; [ -f \$s/$id.log ] && { echo '--- log tail'; tail -n 40 \$s/$id.log; }; exit 0; fi
  done; echo 'not found'; exit 3"
fi
