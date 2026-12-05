FROM localhost/ctf-nsjail-base
# the same binary players download (see tools/build-challenges.sh)
COPY --chmod=755 dist/chall /jail/srv/chall
COPY --chmod=444 flag.txt /jail/srv/flag.txt
