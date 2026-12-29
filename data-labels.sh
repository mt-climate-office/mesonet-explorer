#!/usr/bin/env bash
# Label anchor points for the county and watershed overlays.
#
# A polygon labelled directly by MapLibre gets a label per vector tile it
# crosses, repeated or clipped at tile edges. So each area gets one point,
# its pole of inaccessibility (the centre of the largest circle that fits
# inside it), which keeps the name clear of the boundary lines. Watersheds
# are clipped to Montana first, so a basin that is mostly in Wyoming is
# labelled on its Montana side, and one with under 500 km2 in the state (the
# Spokane, Salmon, Clearwater, Upper Snake and Belle Fourche slivers) gets no
# label; its line still draws. Computed in Montana State Plane (EPSG:32100)
# so the circle is a circle on the map, then written back as WGS84.
#
# Inputs are this folder's own overlay files (data.R writes the counties and
# state; mt_hucs.fgb is the vendored CDN copy). Rerun after either changes.
# Needs GDAL built with SpatiaLite (GEOSMaximumInscribedCircle).
#
#   bash data-labels.sh
set -euo pipefail
cd "$(dirname "$0")/data"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
gpkg="$tmp/overlays.gpkg"

ogr2ogr -f GPKG "$gpkg" mt_counties_simple.geojson -nln county
ogr2ogr -f GPKG "$gpkg" mt_state_simple.geojson    -nln state  -update
ogr2ogr -f GPKG "$gpkg" mt_hucs.fgb                -nln huc    -update -nlt MULTIPOLYGON

# Tolerance 100 m: far finer than a label, and fast.
pole='ST_Transform(StartPoint(GEOSMaximumInscribedCircle(ST_Transform(%s, 32100), 100)), 4326)'

county_sql="SELECT GEOID, NAME,
  replace(NAME, ' County', '') AS label,
  $(printf "$pole" geom) AS geom
FROM county ORDER BY GEOID"

huc_sql="SELECT h.id AS id, h.name AS name, h.name AS label,
  $(printf "$pole" 'ST_Intersection(h.geom, s.geom)') AS geom
FROM huc h, state s
WHERE ST_Intersects(h.geom, s.geom)
  AND ST_Area(ST_Transform(ST_Intersection(h.geom, s.geom), 32100)) >= 500e6
ORDER BY h.id"

write() {   # out.geojson, sql
  rm -f "$1"
  ogr2ogr -f GeoJSON "$1" "$gpkg" -dialect SQLite -sql "$2" \
    -nlt POINT -lco COORDINATE_PRECISION=5 -lco RFC7946=YES
}
write mt_county_labels.geojson "$county_sql"
write mt_huc_labels.geojson    "$huc_sql"

for f in mt_county_labels.geojson mt_huc_labels.geojson; do
  printf '%s: %s features\n' "$f" \
    "$(ogrinfo -so -al "$f" | sed -n 's/^Feature Count: //p')"
done
