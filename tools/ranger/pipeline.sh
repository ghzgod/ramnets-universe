#!/bin/sh
# full chain on the Blender host: build, bake 4096, pack, assemble, render, compare. Needs run_remote.sh and /tmp scratch for pulls.
set -e
D=$(cd "$(dirname "$0")" && pwd); cd "$D"
set -a; . ../local.env; set +a
OUT=${1:-$RANGER_OUT}
W=$(mktemp -d)
./run_remote.sh exterior.py /config/ranger/out
ssh "$BLENDER_HOST" "docker exec blender blender -b -t 32 -P /config/ranger/bake.py -- /config/ranger/out/ranger_geo.blend /config/ranger/out/tex 4096 16 32"
ssh "$BLENDER_HOST" "tar -C $BLENDER_DIR/out/tex -cf - ." | tar -C "$W" -xf -
mkdir -p "$OUT/tex"; python3 pack_tex.py "$W" "$OUT/tex"
COPYFILE_DISABLE=1 tar -C "$OUT/tex" -cf - . | ssh "$BLENDER_HOST" "mkdir -p $BLENDER_DIR/out/texj && tar -C $BLENDER_DIR/out/texj -xf -"
./run_remote.sh assemble.py /config/ranger/out/tex/ranger_unwrapped.blend /config/ranger/out/texj /config/ranger/out/ranger_baked.blend
./run_remote.sh render.py /config/ranger/out/ranger_baked.blend /config/ranger/out/final all 128 1.5
mkdir -p "$W/r"; ssh "$BLENDER_HOST" "tar -C $BLENDER_DIR/out/final -cf - ." | tar -C "$W/r" -xf -
python3 compare.py "$W/r" "$OUT"; cp "$W/r"/*.png "$OUT/"
./run_remote.sh build.py /config/ranger/out/tex/ranger_unwrapped.blend /config/ranger/out/ranger_raw.glb
ssh "$BLENDER_HOST" "cd $BLENDER_DIR && python3 pack.py out/ranger_raw.glb out/texj int out/craft.glb"
scp -q "$BLENDER_HOST:$BLENDER_DIR"/out/craft.glb ../../public/ship/craft.glb
rm -rf "$W"
