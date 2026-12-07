FROM docker.io/library/debian:bookworm-slim AS launcher
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev
COPY launcher.c /
RUN gcc -static -O2 -Wall -o /launcher /launcher.c

FROM localhost/ctf-nsjail-base
# the same binary players download (see tools/build-challenges.sh)
COPY --chmod=755 dist/chall /jail/srv/.chall.x86_64
COPY --from=launcher /launcher /jail/srv/chall
COPY flag.txt /jail/srv/flag.txt
# only group 1001 reads the flag, and only ./chall gets that group
RUN chgrp 1001 /jail/srv/chall /jail/srv/flag.txt \
 && chmod 2755 /jail/srv/chall && chmod 440 /jail/srv/flag.txt
# players get a shell instead of the binary. setgid needs no_new_privs off, and nsjail
# turns it on for any seccomp policy, so this challenge runs without the syscall filter
RUN sed -i -e '/^seccomp_string:/d' -e 's|^exec_bin .*|exec_bin { path: "/bin/sh" arg: "-i" }\ndisable_no_new_privs: true|' /etc/nsjail.cfg
