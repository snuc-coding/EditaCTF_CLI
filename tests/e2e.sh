#!/usr/bin/env bash
# Whole stack through infra/compose.yml with throwaway secrets and volumes, then removed.
# Needs podman, podman-compose, node, python3, curl, websocat, nm and chromium, and a
# built UI in out/. Run from the repo root.
# `$?` right after a test is how check() is fed here.
# shellcheck disable=SC2319
set -u
POL=${POL:+--signature-policy $POL}
PORT=${PORT:-18081}
PROJECT=ctfe2e
SITE=http://127.0.0.1:$PORT
work=$(mktemp -d)
rand() { head -c24 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
# Test only: trust the container network, standing in for the proxy in front.
printf 'set_real_ip_from 10.0.0.0/8;\nreal_ip_header CF-Connecting-IP;\n' > "$work/trusted.conf"
chmod 755 "$work"; chmod 644 "$work/trusted.conf"
cat > "$work/env" <<E
SITE_HOST=127.0.0.1
DB_PASSWORD=$(rand)
SECRET_KEY=$(rand)
HTTP_BIND=127.0.0.1:$PORT
TRUSTED_PROXIES=$work/trusted.conf
CTFD_IP_RATE_LIMITS=on
E
compose() { podman-compose -p $PROJECT --env-file "$work/env" -f infra/compose.yml -f infra/compose.example.yml "$@"; }
fails=0
check() { if [ "$2" = 0 ]; then echo "PASS $1"; else echo "FAIL $1 ${3:-}"; fails=$((fails + 1)); fi; }
cleanup() { compose down -v > "$work/down.log" 2>&1; rm -rf "$work"; }
trap cleanup EXIT

for i in docker.io/ctfd/ctfd:3.8.9 docker.io/library/mariadb:10.11 docker.io/library/redis:7-alpine docker.io/library/nginx:stable-alpine; do
  podman image exists $i || podman pull $POL $i > "$work/pull.log" 2>&1 || { cat "$work/pull.log"; exit 1; }
done
BUILDAH_FORMAT=docker podman build $POL --build-arg WEBSOCAT_ARCH="$(uname -m)" -t ctf-nsjail-base infra/nsjail-base > "$work/base.log" 2>&1 || { tail "$work/base.log"; exit 1; }
BUILDAH_FORMAT=docker podman build $POL -t chal-ret2win challenges/ret2win > "$work/chal.log" 2>&1 || { tail "$work/chal.log"; exit 1; }
compose up -d --no-build > "$work/up.log" 2>&1 || { cat "$work/up.log"; exit 1; }
for i in $(seq 120); do curl -fs -o /dev/null $SITE/setup && break; sleep 2; done

echo "--- CTFd through nginx"
python3 tests/ctfd_phase0.py $SITE | tee "$work/phase0.log"; check "setup and API checks" "${PIPESTATUS[0]}"
grep -q "spoofed X-Forwarded-For: *\[429, 429, 429\]" "$work/phase0.log"; check "forged X-Forwarded-For cannot dodge the login limit" $?
sleep 6
node tests/ctfd_client.ts $SITE; check "browser client library" $?

echo "--- routing"
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
curl -s $SITE/ | grep -q 'id="root"'; check "/ serves the terminal UI" $?
asset=$(curl -s $SITE/ | grep -oE '/assets/[^"]+\.js'); [ "$(code "$SITE$asset")" = 200 ]; check "assets" $?
[ "$(code $SITE/rules.txt)" = 200 ]; check "rules.txt" $?
curl -s $SITE/login | grep -q csrfNonce; check "/login is CTFd's" $?
curl -s $SITE/ctfd | grep -q csrfNonce; check "/ctfd is CTFd's home page" $?
curl -s $SITE/oct-22/chall -o /dev/null -w '%{http_code}' | grep -qv '^200$'; check "other files in out/ are not served" $?
[ "$(code -H 'Host: unknown.invalid' http://127.0.0.1:$PORT/)" = 000 ]; check "unknown hostnames are dropped" $?
! podman exec ${PROJECT}_chal-ret2win_1 /jail/bin/busybox nc -w 3 ctfd 8000 </dev/null >/dev/null 2>&1; check "challenge containers cannot reach CTFd" $?
! podman exec ${PROJECT}_chal-ret2win_1 /jail/bin/busybox nc -w 3 db 3306 </dev/null >/dev/null 2>&1; check "challenge containers cannot reach the database" $?
inchal() { podman exec ${PROJECT}_chal-ret2win_1 /jail/bin/busybox "$@"; }
! inchal nc -w 3 1.1.1.1 443 </dev/null >/dev/null 2>&1; check "challenge containers have no route out" $?
inchal nc -w 3 nginx 80 </dev/null >/dev/null 2>&1; check "challenge containers do reach nginx (so the next check means something)" $?
! inchal wget -q -T 3 -O /dev/null --header 'Host: 127.0.0.1' http://nginx/login >/dev/null 2>&1; check "nginx refuses the site to challenge containers" $?

echo "--- terminal UI in Chromium"
sleep 6
node tests/ui_e2e.mjs $SITE/; check "UI end to end" $?

echo "--- challenge through the websocket route"
PORT=$PORT bash tests/route.sh | tee "$work/route.log"
grep -q "solve via nginx: exit 0" "$work/route.log"; check "exploit solves through nginx" $?
grep -q "got prompt: 5" "$work/route.log"; check "per-user connection limit" $?
for who in anonymous "bad token" "forged user"; do
  grep -q "$who -> 401" "$work/route.log"; check "challenge route refuses: $who" $?
done
grep -q "nosuchchal -> 502" "$work/route.log"; check "unknown slug" $?
grep -q "plain GET -> 426" "$work/route.log"; check "challenge route refuses non-websocket requests" $?
grep -q "a/b -> 404" "$work/route.log"; check "nested challenge paths" $?

[ $fails -ne 0 ] && compose logs 2>&1 | grep -iE "error|traceback" | tail -20
podman stats --no-stream --format '{{.Name}} mem={{.MemUsage}}' | grep $PROJECT
echo "$fails failure(s)"
exit $((fails > 0))
