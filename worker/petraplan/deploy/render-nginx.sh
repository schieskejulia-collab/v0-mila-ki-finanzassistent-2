#!/bin/bash
set -euo pipefail
domain="${1:-}"
if [[ $# != 1 || ${#domain} -gt 253 || ! "$domain" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$ ]]; then
  echo 'A dedicated lowercase DNS hostname is required.' >&2
  exit 1
fi
sed "s/__FQDN__/$domain/g" "$(dirname "$0")/nginx.conf.template"
