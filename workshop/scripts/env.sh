#!/usr/bin/env bash
# Terraform 출력값을 환경 변수로 로드합니다.
# 사용법:  source workshop/scripts/env.sh
_TF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../terraform" && pwd)"

_tf() { terraform -chdir="$_TF_DIR" output -raw "$1"; }

export AWS_REGION="$(_tf region)"
export CLUSTER_NAME="$(_tf cluster_name)"
export CLUSTER_ARN="$(_tf cluster_arn)"
export CLUSTER_VERSION="$(_tf cluster_version)"
export EKS_VPC_ID="$(_tf eks_vpc_id)"
export REMOTE_POD_CIDR="$(_tf remote_pod_cidr)"
export HYBRID_ROLE_NAME="$(_tf hybrid_nodes_role_name)"
export ONPREM_RT_IDS="$(terraform -chdir="$_TF_DIR" output -json onprem_route_table_ids | jq -r 'join(" ")')"
export HYBRID_INSTANCE_IDS="$(terraform -chdir="$_TF_DIR" output -json hybrid_node_instance_ids | jq -r 'join(" ")')"
export ACCOUNT_ID="$(aws sts get-caller-identity --query Account --output text)"

echo "AWS_REGION=$AWS_REGION"
echo "CLUSTER_NAME=$CLUSTER_NAME (k8s $CLUSTER_VERSION)"
echo "HYBRID_ROLE_NAME=$HYBRID_ROLE_NAME"
echo "REMOTE_POD_CIDR=$REMOTE_POD_CIDR"
echo "HYBRID_INSTANCE_IDS=$HYBRID_INSTANCE_IDS"
echo "ONPREM_RT_IDS=$ONPREM_RT_IDS"
