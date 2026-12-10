#!/usr/bin/env bash
set -euo pipefail
api=${MERCERY_API_URL:-https://mercery-api.delealufejoel.workers.dev}
case "${1:-catalog}" in
  catalog) curl --fail --silent --show-error -- "${api%/}/v1/services" ;;
  report)
    [[ ${2:-} =~ ^[1-9][0-9]*$ ]] || { echo "Usage: bash example.sh report BUSINESS_ID" >&2; exit 2; }
    token=${MERCERY_SESSION_TOKEN:-}
    if [[ -z $token ]]; then read -rsp 'Owner session token: ' token; echo >&2; fi
    [[ $token =~ ^[[:alnum:]_+=/-]+$ ]] || { echo "Invalid session token format" >&2; exit 2; }
    printf 'header = "Authorization: Bearer %s"\n' "$token" |
      curl --config - --fail --silent --show-error -- "${api%/}/v1/financial/report?businessId=$2"
    ;;
  *) echo "Usage: bash example.sh [catalog | report BUSINESS_ID]" >&2; exit 2 ;;
esac
