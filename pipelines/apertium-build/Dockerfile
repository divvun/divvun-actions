# Apertium's tools for the Linux agent image, each as a tree to unpack at /. The
# programs are static: the image needs no library for them.
FROM ubuntu:24.04 AS base
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      autoconf automake build-essential bzip2 ca-certificates cmake curl flex \
      gawk libboost-dev libicu-dev liblzma-dev libtool libutfcpp-dev libxml2-dev \
      libxml2-utils pkg-config python3 xsltproc zip zlib1g-dev
# CMake takes these over the static libraries beside them, whatever it is told.
RUN cd /usr/lib/x86_64-linux-gnu && rm libicu*.so liblzma.so libxml2.so libz.so
COPY fetch.sh /usr/local/sbin/fetch
ENV PKG_CONFIG="pkg-config --static" LDFLAGS="-static"

FROM base AS lttoolbox
ARG LTTOOLBOX_VERSION LTTOOLBOX_SHA256
RUN fetch lttoolbox "$LTTOOLBOX_VERSION" "$LTTOOLBOX_SHA256"
# CMake does not follow a static library to what it needs itself.
RUN cmake -S /src -B /build \
      -DCMAKE_BUILD_TYPE=Release \
      -DCMAKE_INSTALL_PREFIX=/usr/local \
      -DCMAKE_INSTALL_LIBDIR=lib \
      -DBUILD_SHARED_LIBS=OFF \
      -DCMAKE_CXX_STANDARD_LIBRARIES="$(pkg-config --static --libs libxml-2.0 icu-i18n icu-io)" && \
    cmake --build /build --parallel && \
    ctest --test-dir /build --output-on-failure && \
    DESTDIR=/out cmake --install /build --strip

FROM base AS lexd
COPY --from=lttoolbox /out /
# For lexd's own tests.
RUN DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends hfst
ARG LEXD_VERSION LEXD_SHA256
RUN fetch lexd "$LEXD_VERSION" "$LEXD_SHA256"
RUN cd /src && autoreconf -fi && ./configure && make -j"$(nproc)" && \
    make check && make install-strip DESTDIR=/out

FROM base AS apertium
COPY --from=lttoolbox /out /
ARG APERTIUM_VERSION APERTIUM_SHA256
RUN fetch apertium "$APERTIUM_VERSION" "$APERTIUM_SHA256"
RUN cd /src && autoreconf -fi && ./configure && \
    make -j"$(nproc)" LDFLAGS=-all-static && make install-strip DESTDIR=/out

FROM base AS apertium-lex-tools
COPY --from=lttoolbox /out /
ARG APERTIUM_LEX_TOOLS_VERSION APERTIUM_LEX_TOOLS_SHA256
RUN fetch apertium-lex-tools "$APERTIUM_LEX_TOOLS_VERSION" "$APERTIUM_LEX_TOOLS_SHA256"
RUN cd /src && autoreconf -fi && ./configure && \
    make -j"$(nproc)" LDFLAGS=-all-static && make install-strip DESTDIR=/out

FROM scratch
COPY --from=lttoolbox /out /lttoolbox
COPY --from=lexd /out /lexd
COPY --from=apertium /out /apertium
COPY --from=apertium-lex-tools /out /apertium-lex-tools
