# Shared base for TCP challenges: nsjail + qemu-x86_64 + websocat (aarch64 hosts).
FROM docker.io/library/debian:bookworm-slim AS nsjail
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates make gcc g++ pkg-config \
    autoconf bison flex libtool protobuf-compiler libprotobuf-dev libnl-route-3-dev
RUN git clone --depth 1 --branch 3.4 https://github.com/google/nsjail /nsjail && make -C /nsjail -j4

FROM docker.io/library/debian:bookworm-slim
# the host architecture; challenge binaries are x86-64 either way
ARG WEBSOCAT_ARCH=aarch64
RUN apt-get update && apt-get install -y --no-install-recommends \
    qemu-user-static busybox-static libprotobuf32 libnl-route-3-200 util-linux
COPY --from=nsjail /nsjail/nsjail /usr/local/bin/nsjail
ADD --chmod=755 https://github.com/vi/websocat/releases/download/v1.14.2/websocat.${WEBSOCAT_ARCH}-unknown-linux-musl /usr/local/bin/websocat
RUN mkdir -p /jail/bin /jail/srv /jail/dev \
 && touch /jail/dev/null \
 && cp /usr/bin/qemu-x86_64-static /bin/busybox /jail/bin/ \
 && for c in sh cat ls id uname sleep; do ln -s busybox /jail/bin/$c; done
COPY nsjail.cfg /etc/nsjail.cfg
COPY --chmod=755 entrypoint.sh /entrypoint.sh
ENTRYPOINT ["/entrypoint.sh"]
