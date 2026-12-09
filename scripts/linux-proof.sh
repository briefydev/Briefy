#!/usr/bin/env bash
# The Linux proof (rooms task row 6, P4; 2026-09-30): this checkout's committed tree on Debian 12 in Docker, as a user
# who is not root, with bubblewrap as the jail — the checks, then the jail eval (E55: every escape refused, the egress
# proxy the one way out) and the rooms' evals that need no login. CI's own Linux run is held up by the account's
# billing, so this is the run that says Linux works. Needs Docker (`docker info` answering); `--privileged` is what
# lets bubblewrap make its namespaces inside a container. `BRIEFY_LINUX_KEEP=1` leaves the container up to look into.
set -euo pipefail
cd "$(dirname "$0")/.."
command -v docker >/dev/null && docker info >/dev/null 2>&1 || { echo "docker is not answering: start it, then run this again" >&2; exit 1; }
image=briefy-linux-proof
name="briefy-linux-proof-$$"
bun_version="$(bun --version 2>/dev/null || echo 1.4.2)"

docker build -q -t "$image" - >/dev/null <<EOF
FROM node:24-bookworm
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq bubblewrap procps golang-go cargo >/dev/null
RUN curl -fsSL https://bun.sh/install | BUN_INSTALL=/opt/bun bash -s "bun-v${bun_version}" >/dev/null
ENV PATH=/opt/bun/bin:\$PATH
RUN useradd -m -s /bin/bash runner && su runner -c 'git config --global user.email runner@example.com && git config --global user.name runner && git config --global init.defaultBranch main'
USER runner
WORKDIR /home/runner
EOF

# `--init` reaps what exits under it, as a machine's own init does: `sleep` as pid 1 kept every exited hook a zombie,
# and a test that waits for a hook to be gone waited on one (task row 116).
docker run -d --init --privileged --name "$name" "$image" sleep infinity >/dev/null
[ "${BRIEFY_LINUX_KEEP:-}" = 1 ] || trap 'docker rm -f "$name" >/dev/null' EXIT
git archive --format=tar HEAD | docker exec -i "$name" bash -c 'mkdir -p briefy && tar -x -C briefy && cd briefy && git init -q && git add -A && git commit -qm proof'
status=0
run() { echo "== $1"; docker exec "$name" bash -c "set -o pipefail; cd briefy && $2" || status=1; }
run 'install' 'npm ci --no-audit --no-fund >/dev/null && npm run build:extension >/dev/null'
run 'the checks' 'npm run check 2>&1 | tail -6'
run 'E55, the jail on bubblewrap' 'scripts/evals.sh e55 2>&1 | tail -3'
for e in e155 e157 e158; do run "$e, a room with no login" "scripts/evals.sh $e 2>&1 | tail -2"; done
echo "== linux proof: $([ "$status" = 0 ] && echo green || echo RED)"
exit "$status"
