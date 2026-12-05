FROM docker.io/library/debian:bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends gcc-x86-64-linux-gnu libc6-dev-amd64-cross
COPY chall.c .
RUN x86_64-linux-gnu-gcc -static -O0 -fno-stack-protector -no-pie -o /chall chall.c

FROM localhost/ctf-nsjail-base
COPY --from=build /chall /jail/srv/chall
COPY --chmod=444 flag.txt /jail/srv/flag.txt
