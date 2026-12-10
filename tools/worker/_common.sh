# Shared settings for the Ramnets Universe job worker helpers.
_LOCAL="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/local.env"
[ -f "$_LOCAL" ] && { set -a; . "$_LOCAL"; set +a; }
: "${WORKER_HOST:?set WORKER_HOST in tools/local.env}" "${WORKER_ROOT:?set WORKER_ROOT in tools/local.env}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
JOBS="$WORKER_ROOT/jobs"
SSH="ssh -o BatchMode=yes $WORKER_HOST"
RSYNC_ROOT="${RSYNC_ROOT:-$WORKER_ROOT}"  # set to the real path when WORKER_ROOT is a symlink rsync refuses
