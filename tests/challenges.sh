#!/usr/bin/env bash
# Fresh local stack with every dummy challenge: seed it with tools/seed.py, then solve
# them all as a player, then check announcements across browser tabs. Needs podman,
# podman-compose, python3, curl, websocat, node and chromium.
# Run from the repo root with a built UI in out/. Works on x86-64 and aarch64.
set -u
POL=${POL:+--signature-policy $POL}
PORT=${PORT:-18081}
PROJECT=ctfchal
SITE=http://127.0.0.1:$PORT
work=$(mktemp -d); chmod 755 "$work"
rand() { head -c24 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
cat > "$work/env" <<E
SITE_HOST=127.0.0.1
DB_PASSWORD=$(rand)
SECRET_KEY=$(rand)
HTTP_BIND=127.0.0.1:$PORT
E
containers=$(for f in challenges/*/challenge.json; do grep -q '"container": true' $f && basename "$(dirname "$f")"; done)
{
  echo "services:"
  for s in $containers; do
    printf '  chal-%s:\n    image: localhost/chal-%s\n    read_only: true\n    cap_add: [SYS_ADMIN]\n    security_opt: [seccomp=unconfined, unmask=/sys/fs/cgroup]\n    mem_limit: 1g\n    pids_limit: 512\n    networks: [challenges]\n' $s $s
  done
} > infra/.challenges.test.yml
compose() { podman-compose -p $PROJECT --env-file "$work/env" -f infra/compose.yml -f infra/.challenges.test.yml "$@"; }
cleanup() { compose down -v > "$work/down.log" 2>&1; rm -rf "$work" infra/.challenges.test.yml; }
trap cleanup EXIT

BUILDAH_FORMAT=docker podman build $POL --build-arg WEBSOCAT_ARCH="$(uname -m)" -t ctf-nsjail-base infra/nsjail-base > "$work/base.log" 2>&1 || { tail -20 "$work/base.log"; exit 1; }
for s in $containers; do
  BUILDAH_FORMAT=docker podman build $POL -t localhost/chal-$s challenges/$s > "$work/$s.log" 2>&1 || { tail -20 "$work/$s.log"; exit 1; }
done
compose up -d --no-build > "$work/up.log" 2>&1 || { cat "$work/up.log"; exit 1; }
for _ in $(seq 150); do curl -fs -o /dev/null $SITE/setup && break; sleep 2; done

python3 tests/ctfd_admin.py $SITE "$work/token" || exit 1
python3 tools/seed.py --url $SITE --token-file "$work/token" || exit 1
python3 tools/seed.py --url $SITE --token-file "$work/token" | grep -c skipped | sed 's/^/second run skipped: /'
sleep 2
python3 tests/player.py --url $SITE; rc=$?
# a jail with the default syscall filter must not be able to make namespaces
printf 'FROM localhost/ctf-nsjail-base\nRUN sed -i %s /etc/nsjail.cfg\n' "'s|^exec_bin .*|exec_bin { path: \"/bin/sh\" }|'" > "$work/Probe"
BUILDAH_FORMAT=docker podman build $POL -t localhost/ctf-probe -f "$work/Probe" "$work" > "$work/probe.log" 2>&1 || { tail -20 "$work/probe.log"; exit 1; }
podman run -d --name $PROJECT-probe --read-only --cap-add SYS_ADMIN --security-opt seccomp=unconfined \
  --security-opt unmask=/sys/fs/cgroup -p 127.0.0.1:$((PORT + 1)):8080 localhost/ctf-probe > /dev/null
sleep 2
ns=$( (sleep 2; echo '/bin/busybox unshare -U /bin/busybox true && echo ns-$((1))made || echo ns-$((0))denied'; sleep 3) |
  timeout 20 websocat --binary ws://127.0.0.1:$((PORT + 1)) 2>&1)
podman rm -f $PROJECT-probe > /dev/null
if echo "$ns" | grep -q ns-0denied; then echo "PASS jail cannot make a user namespace"; else echo "FAIL user namespace in jail: $ns"; rc=1; fi
node tests/news_tabs.mjs $SITE "$work/token" || rc=1
python3 tools/seed.py --url $SITE --token-file "$work/token" --remove
[ $rc -ne 0 ] && compose logs 2>&1 | grep -iE "error|traceback" | tail -20
exit $rc
