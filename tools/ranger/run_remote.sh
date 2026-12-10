#!/bin/sh
# usage: run_remote.sh <script.py> [args after --]   (copies tools/ranger to the Blender host and runs it in its blender container; host settings in tools/local.env)
set -e
D=$(cd "$(dirname "$0")" && pwd)
S=$1; shift
set -a; . "$D/../local.env"; set +a
COPYFILE_DISABLE=1 tar -C "$D" --exclude __pycache__ --exclude '*.sh' -cf - . | ssh "$BLENDER_HOST" "tar -C $BLENDER_DIR -xf -"
ssh "$BLENDER_HOST" "docker exec blender blender -b -t 32 -P /config/ranger/$S -- $*"
