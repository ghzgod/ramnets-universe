#!/bin/bash
# Rsync the repo to the worker mirror (no node_modules, .git, dist), then give the container user (99:100) ownership.
. "$(dirname "$0")/_common.sh"
M="$RSYNC_ROOT/src/ramnet_version"
rsync -rlt --delete --chmod=Du+rwx,Dgo+rx,Fu+rw,Fgo+r \
  --exclude node_modules --exclude .git --exclude dist --exclude .DS_Store \
  -e "ssh -o BatchMode=yes" "$REPO_ROOT/" "$WORKER_HOST:$M/" || exit 1
$SSH "find $M -path $M/node_modules -prune -o \( ! -user 99 -o ! -group 100 \) -exec chown 99:100 {} +"
