# Lab 00. 사전 준비

## 필요 도구

| 도구 | 최소 버전 | 확인 |
|---|---|---|
| AWS CLI v2 | 2.15+ | `aws --version` |
| Session Manager 플러그인 (선택) | 최신 | `session-manager-plugin --version` |
| Terraform | 1.5+ | `terraform version` |
| kubectl | 클러스터 버전 ±1 | `kubectl version --client` |
| Helm | 3.12+ | `helm version` |
| jq | 1.6+ | `jq --version` |

macOS:
```bash
brew install awscli terraform kubectl helm jq
```

> AWS CloudShell 에서도 진행할 수 있습니다 (terraform 은 별도 설치 필요).

## AWS 권한

실습 계정에 다음 리소스를 생성할 권한이 필요합니다 (실습용 계정에서는 `AdministratorAccess` 권장):
VPC/서브넷/NAT/TGW, EC2, EC2 Instance Connect Endpoint, EKS, IAM Role/Policy, SSM Activation, ELB.

```bash
aws sts get-caller-identity
aws configure get region   # ap-northeast-2 권장
```

## 저장소 위치

이후 모든 명령은 저장소 루트(`eks-hybrid-node/`)에서 실행한다고 가정합니다.

```bash
cd eks-hybrid-node
```

---
다음: [Lab 01. 인프라 배포](01-deploy-infra.md)
