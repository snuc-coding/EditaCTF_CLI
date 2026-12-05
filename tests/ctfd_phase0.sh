#!/usr/bin/env bash
# Starts a throwaway CTFd stack with Podman, runs the checks, removes it. Run from repo root.
set -u
POL=${POL:+--signature-policy $POL}
DBPW=$(head -c16 /dev/urandom | od -An -tx1 | tr -d ' \n')
cleanup() { podman rm -f -v p0-ctfd p0-db p0-redis >/dev/null 2>&1; podman network rm -f p0 >/dev/null 2>&1; }
trap cleanup EXIT
cleanup
for i in docker.io/ctfd/ctfd:latest docker.io/library/mariadb:10.11 docker.io/library/redis:7-alpine; do
  podman pull $POL "$i" > pull.log 2>&1 || { cat pull.log; exit 1; }
  podman image inspect "$i" --format "$i arch={{.Architecture}}"
done
podman network create p0 >/dev/null
podman run -d --name p0-db --network p0 -e MARIADB_ROOT_PASSWORD="$DBPW" -e MARIADB_USER=ctfd \
  -e MARIADB_PASSWORD="$DBPW" -e MARIADB_DATABASE=ctfd docker.io/library/mariadb:10.11 \
  --character-set-server=utf8mb4 --collation-server=utf8mb4_unicode_ci >/dev/null
podman run -d --name p0-redis --network p0 docker.io/library/redis:7-alpine >/dev/null
podman run -d --name p0-ctfd --network p0 -p 127.0.0.1:18000:8000 \
  -e DATABASE_URL="mysql+pymysql://ctfd:$DBPW@p0-db/ctfd" -e REDIS_URL=redis://p0-redis:6379 \
  -e SECRET_KEY="$DBPW" -e REVERSE_PROXY=false -e WORKERS=4 docker.io/ctfd/ctfd:latest >/dev/null
for i in $(seq 90); do curl -fs -o /dev/null http://127.0.0.1:18000/setup && break; sleep 2; done
echo "ready after ~$((i*2))s"
podman exec p0-ctfd sh -c 'grep -m1 __version__ /opt/CTFd/CTFd/__init__.py'
python3 tests/ctfd_phase0.py http://127.0.0.1:18000; rc=$?
sleep 6   # let the login rate-limit window from the checks above expire
node tests/ctfd_client.ts http://127.0.0.1:18000 || rc=1
podman stats --no-stream --format '{{.Name}} mem={{.MemUsage}}' p0-ctfd p0-db p0-redis
[ $rc -ne 0 ] && podman logs p0-ctfd 2>&1 | tail -20
exit $rc
