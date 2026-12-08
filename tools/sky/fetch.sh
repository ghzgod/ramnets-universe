#!/bin/sh
# Download the raw sky data into tools/.cache/sky (gitignored). Run from anywhere.
set -e
d="$(cd "$(dirname "$0")/../.." && pwd)/tools/.cache/sky"
mkdir -p "$d"
curl -fL -o "$d/milkyway_2020_4k.exr" https://svs.gsfc.nasa.gov/vis/a000000/a004800/a004851/milkyway_2020_4k.exr
curl -fL -o "$d/ybsc5.gz" http://tdc-www.harvard.edu/catalogs/ybsc5.gz
gzip -dc "$d/ybsc5.gz" > "$d/ybsc5.txt"
