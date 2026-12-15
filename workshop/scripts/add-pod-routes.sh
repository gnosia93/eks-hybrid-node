#!/usr/bin/env bash
# Cilium 이 각 하이브리드 노드에 할당한 PodCIDR 을 조회해
# '가상 온프레미스 VPC' 라우트 테이블에 "PodCIDR -> 해당 노드" 라우트를 추가합니다.
#
# 실환경에서는 이 역할을 다음 중 하나가 담당합니다:
#   - Cilium BGP Control Plane 이 온프레미스 라우터에 PodCIDR 광고 (권장)
#   - 네트워크팀이 라우터에 정적 라우트 설정
#
# 사전: source workshop/scripts/env.sh
set -euo pipefail
: "${AWS_REGION:?source env.sh first}" "${ONPREM_RT_IDS:?}"

kubectl get ciliumnodes -o json | jq -r '
  .items[]
  | . as $n
  | ($n.spec.addresses[] | select(.type=="InternalIP") | .ip) as $ip
  | $n.spec.ipam.podCIDRs[] | "\($n.metadata.name) \($ip) \(.)"' |
while read -r NODE IP CIDR; do
  INSTANCE_ID="$(aws ec2 describe-instances --region "$AWS_REGION" \
    --filters "Name=private-ip-address,Values=${IP}" "Name=instance-state-name,Values=running" \
    --query 'Reservations[0].Instances[0].InstanceId' --output text)"

  for RT in $ONPREM_RT_IDS; do
    if aws ec2 create-route --region "$AWS_REGION" --route-table-id "$RT" \
         --destination-cidr-block "$CIDR" --instance-id "$INSTANCE_ID" >/dev/null 2>&1; then
      echo "added   $CIDR -> $INSTANCE_ID ($NODE/$IP) in $RT"
    else
      aws ec2 replace-route --region "$AWS_REGION" --route-table-id "$RT" \
        --destination-cidr-block "$CIDR" --instance-id "$INSTANCE_ID" >/dev/null
      echo "updated $CIDR -> $INSTANCE_ID ($NODE/$IP) in $RT"
    fi
  done
done
