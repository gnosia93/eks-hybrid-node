#!/usr/bin/env bash
# [하이브리드 노드(온프레미스 서버)에서 실행]
# nodeadm 을 내려받아 Kubernetes 구성요소를 설치하고 클러스터에 조인합니다.
# 사용법: sudo ./join-node.sh <k8s-version> [nodeConfig.yaml 경로]
set -euo pipefail

K8S_VERSION="${1:?usage: sudo $0 <k8s-version> [nodeConfig.yaml]}"
NODE_CONFIG="${2:-./nodeConfig.yaml}"

case "$(uname -m)" in
  x86_64)  ARCH=amd64 ;;
  aarch64) ARCH=arm64 ;;
  *) echo "unsupported arch"; exit 1 ;;
esac

echo "==> [1/4] nodeadm 다운로드"
curl -fsSL -o /usr/local/bin/nodeadm \
  "https://hybrid-assets.eks.amazonaws.com/releases/latest/bin/linux/${ARCH}/nodeadm"
chmod +x /usr/local/bin/nodeadm
nodeadm version || true

echo "==> [2/4] 의존성 설치 (containerd, kubelet, kubectl, SSM agent, aws-iam-authenticator 등)"
nodeadm install "$K8S_VERSION" --credential-provider ssm

echo "==> [3/4] 노드 초기화 및 클러스터 조인"
nodeadm init -c "file://${NODE_CONFIG}"

echo "==> [4/4] 상태 확인"
systemctl --no-pager --lines=0 status kubelet containerd amazon-ssm-agent || true
echo "완료. 로컬 터미널에서 'kubectl get nodes -o wide' 로 확인하세요 (CNI 설치 전에는 NotReady 가 정상)."
