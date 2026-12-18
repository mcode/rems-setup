#!/bin/sh
set -eu

certificate=/tmp/curl-build-ca.pem
cp /tmp/ubuntu-public-ca.pem "$certificate"
if [ -f /run/secrets/mongosh_build_ca ]; then
    cat /run/secrets/mongosh_build_ca >> "$certificate"
fi
trap 'rm -f "$certificate"' EXIT

sed -i -e 's|http://|https://|g' \
    -e 's/^Components: .*$/Components: main/' /etc/apt/sources.list.d/ubuntu.sources
rm -f /etc/apt/apt.conf.d/docker-clean

archive() {
    apt-get -o "Acquire::https::CaInfo=$certificate" -o Acquire::Retries=3 "$@"
}

if [ "$1" = fetch ]; then
    minimum_version=8.18.0-1ubuntu2.9
    sed -i 's/^Types: deb$/Types: deb deb-src/' /etc/apt/sources.list.d/ubuntu.sources
    archive update --error-on=any
    source_version=$(apt-cache policy libcurl4t64 | sed -n 's/^  Candidate: //p')
    if ! dpkg --compare-versions "$source_version" ge "$minimum_version"; then
        echo "Expected signed Ubuntu curl $minimum_version or later, found $source_version" >&2
        exit 1
    fi
    archive install -y --no-install-recommends dpkg-dev patch
    install -d -o _apt /curl-source
    cd /curl-source
    archive source --only-source "curl=$source_version"
    mkdir /out
    mv curl-*/ /out/source
    printf '%s\n' "$source_version" > /out/ubuntu-version
    exit 0
fi

source_version=$(cat /curl-source/ubuntu-version)
installed_version="$source_version+rems1"
archive update --error-on=any
archive install -y --no-install-recommends \
    autoconf automake libtool build-essential pkg-config \
    libssl-dev libkrb5-dev libnghttp2-dev libssh2-1-dev libidn2-dev libldap2-dev \
    libpsl-dev libzstd-dev libbrotli-dev zlib1g-dev
cd /curl-source/source

export DEB_BUILD_MAINT_OPTIONS=hardening=+all
CFLAGS=$(dpkg-buildflags --get CFLAGS)
CPPFLAGS=$(dpkg-buildflags --get CPPFLAGS)
LDFLAGS=$(dpkg-buildflags --get LDFLAGS)
export CFLAGS CPPFLAGS LDFLAGS
multiarch=$(dpkg-architecture -qDEB_HOST_MULTIARCH)
autoreconf -fi
./configure --prefix=/usr --libdir="/usr/lib/$multiarch" \
    --enable-shared --disable-static --disable-dependency-tracking \
    --enable-symbol-hiding --enable-versioned-symbols --enable-threaded-resolver \
    --with-lber-lib=lber --with-gssapi=/usr --with-nghttp2 \
    --without-ngtcp2 --without-nghttp3 --without-libssh --with-libssh2 \
    --with-openssl --with-ca-path=/etc/ssl/certs \
    --with-ca-bundle=/etc/ssl/certs/ca-certificates.crt --without-librtmp
make -C lib -j "$(nproc)"
readelf -d lib/.libs/libcurl.so.4 | grep -E 'NEEDED|SONAME' > /tmp/libcurl-links
if grep -E 'NEEDED.*(librtmp|libgnutls)' /tmp/libcurl-links; then
    echo 'The rebuilt libcurl still links to RTMP or GnuTLS' >&2
    exit 1
fi

package=/out
mkdir -p "$package/DEBIAN" "$package/usr/lib/$multiarch" "$package/usr/share/doc/libcurl4t64"
cp -P lib/.libs/libcurl.so.4* "$package/usr/lib/$multiarch/"
install -m 0644 debian/copyright "$package/usr/share/doc/libcurl4t64/copyright"
cat > "$package/DEBIAN/control" <<CONTROL
Package: libcurl4t64
Source: curl ($source_version)
Version: $installed_version
Architecture: $(dpkg --print-architecture)
Maintainer: REMS MongoDB image maintainers
Depends: libc6, libbrotli1, libgssapi-krb5-2, libidn2-0, libldap2, libnghttp2-14, libpsl5t64, libssh2-1t64, libssl3t64, libzstd1, zlib1g
Description: Ubuntu curl OpenSSL library built for the REMS runtime without RTMP support
CONTROL
