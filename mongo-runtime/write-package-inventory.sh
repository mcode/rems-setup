#!/bin/bash
set -euo pipefail

cache="$1"
rootfs="$2"
index=$(mktemp -d)
trap 'rm -rf "$index"' EXIT
status="$rootfs/var/lib/dpkg/status"

# Report every installed slice package using its verified archive's control data.
while IFS= read -r -d '' archive; do
    if control=$(dpkg-deb --field "$archive" 2>/dev/null); then
        read -r checksum _ < <(sha256sum "$archive")
        printf '%s\n' "$control" > "$index/$checksum"
    fi
done < <(find "$cache" -type f -print0)

zstd --decompress --stdout "$rootfs/var/lib/chisel/manifest.wall" | jq -r '
    select(.kind == "package") | [.name, .version, .arch, .sha256] | @tsv' > "$index/packages.tsv"
test -s "$index/packages.tsv"
: > "$status"
while IFS=$'\t' read -r name version architecture checksum; do
    control="$index/$checksum"
    grep -Fxq "Package: $name" "$control"
    grep -Fxq "Version: $version" "$control"
    grep -Fxq "Architecture: $architecture" "$control"
    printf 'Status: install ok installed\n' >> "$status"
    cat "$control" >> "$status"
    printf '\n' >> "$status"
done < "$index/packages.tsv"
