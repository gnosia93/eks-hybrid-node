#!/usr/bin/env bash
# add-pod-routes.sh 로 추가한 Pod CIDR 라우트를 삭제합니다 (terraform destroy 전에 실행).
# Pod CIDR 전체(/16) 라우트는 bgp 모드에서 Terraform 이 관리하는 "-> FRR 라우터" 경로이므로 지우지 않습니다.
# 사전: source workshop/scripts/env.sh
set -euo pipefail
: "${AWS_REGION:?source env.sh first}" "${ONPREM_RT_IDS:?}" "${REMOTE_POD_CIDR:?}"

PREFIX="$(echo "$REMOTE_POD_CIDR" | cut -d. -f1-2)."
for RT in $ONPREM_RT_IDS; do
  aws ec2 describe-route-tables --region "$AWS_REGION" --route-table-ids "$RT" \
    --query 'RouteTables[0].Routes[?InstanceId!=`null`].DestinationCidrBlock' --output text |
  tr '\t' '\n' | { grep "^${PREFIX}" || true; } | { grep -vxF "$REMOTE_POD_CIDR" || true; } | while read -r CIDR; do
    aws ec2 delete-route --region "$AWS_REGION" --route-table-id "$RT" --destination-cidr-block "$CIDR"
    echo "deleted $CIDR in $RT"
  done
done
