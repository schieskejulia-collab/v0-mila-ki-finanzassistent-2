#!/usr/bin/env bash
# Explicitly local, one-shot synthetic tests; no published ports or mounts.
set -euo pipefail
image=mila-petraplan-worker:test
name="mila-petra-${RANDOM}-$$"
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; }
trap cleanup EXIT
# An additional host-side timeout bounds stdin waiting and entire container.
args=(--rm --name "$name" -i --network none --read-only --cap-drop ALL
      --security-opt=no-new-privileges=true --user 1000:1000
      --memory 2g --memory-swap 2g --cpus 2 --pids-limit 128
      --shm-size 256m --tmpfs /tmp:rw,noexec,nosuid,nodev,size=128m
      --ulimit core=0:0 --ulimit nofile=256:256)
if [[ "${1:-}" == fixture ]]; then
  [[ "${2:-}" == 0 || "${2:-}" == 1 ]] || exit 2
  timeout --signal=KILL 155s docker run "${args[@]}" --entrypoint /opt/invoice-python/bin/python "$image" /opt/petraplan/make-hybrid.py "$2"
elif [[ $# == 0 ]]; then
  timeout --signal=KILL 155s docker run "${args[@]}" "$image"
else
  exit 2
fi
