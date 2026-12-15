#!/usr/bin/env bash
# 워크샵에서 만든 SSM 하이브리드 활성화와 등록된 관리형 인스턴스(mi-*)를 정리합니다.
# 사전: source workshop/scripts/env.sh
set -euo pipefail
: "${AWS_REGION:?source env.sh first}" "${CLUSTER_NAME:?}"

NAME="eks-hybrid-${CLUSTER_NAME}"

for MI in $(aws ssm describe-instance-information --region "$AWS_REGION" \
    --filters "Key=ResourceType,Values=ManagedInstance" \
    --query "InstanceInformationList[?Name=='${NAME}'].InstanceId" --output text); do
  aws ssm deregister-managed-instance --region "$AWS_REGION" --instance-id "$MI"
  echo "deregistered $MI"
done

for ACT in $(aws ssm describe-activations --region "$AWS_REGION" \
    --query "ActivationList[?DefaultInstanceName=='${NAME}'].ActivationId" --output text); do
  aws ssm delete-activation --region "$AWS_REGION" --activation-id "$ACT"
  echo "deleted activation $ACT"
done
