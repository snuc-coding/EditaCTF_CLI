#!/bin/sh
set -e

# cgroup v2 forbids processes in a cgroup that delegates controllers to children,
# so move ourselves into a leaf first. Fails (on purpose) if cgroups are read-only.
mkdir -p /sys/fs/cgroup/init
echo $$ > /sys/fs/cgroup/init/cgroup.procs
echo '+pids +memory' > /sys/fs/cgroup/cgroup.subtree_control

# websocat runs unprivileged; nsjail keeps the privileges it needs
setpriv --reuid=65534 --regid=65534 --clear-groups \
  websocat -E --binary ws-l:0.0.0.0:8080 tcp:127.0.0.1:1337 &

exec nsjail --config /etc/nsjail.cfg
