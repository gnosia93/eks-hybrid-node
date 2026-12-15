#!/usr/bin/env bash
# SSM 하이브리드 활성화를 생성하고 노드용 nodeConfig.yaml 을 만듭니다.
# 사전: source workshop/scripts/env.sh
set -euo pipefail

: "${AWS_REGION:?source env.sh first}" "${CLUSTER_NAME:?}" "${CLUSTER_ARN:?}" "${HYBRID_ROLE_NAME:?}"

OUT_DIR="$(cd "$(dirname "$0")/.." && pwd)/out"
mkdir -p "$OUT_DIR"

# 활성화 코드는 비밀번호처럼 취급하세요. 만료/등록 수 제한을 최소로 설정합니다.
EXPIRY="$(date -u -v+1d +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d '+1 day' +%Y-%m-%dT%H:%M:%SZ)"

ACT_JSON="$(aws ssm create-activation \
  --region "$AWS_REGION" \
  --default-instance-name "eks-hybrid-${CLUSTER_NAME}" \
  --description "Activation for EKS hybrid nodes (${CLUSTER_NAME})" \
  --iam-role "$HYBRID_ROLE_NAME" \
  --registration-limit 5 \
  --expiration-date "$EXPIRY" \
  --tags Key=EKSClusterARN,Value="$CLUSTER_ARN" \
  --output json)"

ACTIVATION_ID="$(echo "$ACT_JSON" | jq -r .ActivationId)"
ACTIVATION_CODE="$(echo "$ACT_JSON" | jq -r .ActivationCode)"

cat > "$OUT_DIR/nodeConfig.yaml" <<EOF
apiVersion: node.eks.aws/v1alpha1
kind: NodeConfig
spec:
  cluster:
    name: ${CLUSTER_NAME}
    region: ${AWS_REGION}
  hybrid:
    ssm:
      activationCode: ${ACTIVATION_CODE}
      activationId: ${ACTIVATION_ID}
EOF
chmod 600 "$OUT_DIR/nodeConfig.yaml"

echo "ActivationId : $ACTIVATION_ID (expires $EXPIRY)"
echo "nodeConfig   : $OUT_DIR/nodeConfig.yaml"
