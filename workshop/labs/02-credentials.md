# Lab 02. 자격증명 준비 (IAM Role · Access Entry · SSM 하이브리드 활성화)

## 목표
- 하이브리드 노드가 AWS 및 클러스터에 인증하는 구조 이해
- SSM 하이브리드 활성화 생성 및 NodeConfig 작성

```mermaid
flowchart LR
    ACT["SSM Activation<br/>(Id + Code)"] -->|nodeadm init| AG["노드 SSM Agent<br/>mi-xxxx 등록"]
    AG -->|AssumeRole| ROLE["Hybrid Nodes Role"]
    ROLE -->|임시 자격증명| KL["kubelet<br/>(aws-iam-authenticator)"]
    KL -->|IAM 토큰| API["EKS API"]
    AE["Access Entry<br/>HYBRID_LINUX"] -.인가.-> API
```

## 1. Hybrid Nodes IAM Role 확인

```bash
source workshop/scripts/env.sh

# 신뢰 정책: ssm.amazonaws.com 이 AssumeRole
aws iam get-role --role-name $HYBRID_ROLE_NAME --query 'Role.AssumeRolePolicyDocument' --output json

# 연결된 정책
aws iam list-attached-role-policies --role-name $HYBRID_ROLE_NAME --output table
aws iam get-role-policy --role-name $HYBRID_ROLE_NAME --policy-name eks-hybrid-node --query PolicyDocument
```
| 정책 | 용도 |
|---|---|
| AmazonSSMManagedInstanceCore | SSM Agent |
| AmazonEC2ContainerRegistryPullOnly | ECR 이미지 Pull |
| eks:DescribeCluster | nodeadm 이 클러스터 엔드포인트/CA 조회 |
| eks:ListAccessEntries | nodeadm init 사전 검증 (Access Entry 존재 확인) – **없으면 init 실패** |
| ssm:DeregisterManagedInstance | `nodeadm uninstall` 시 등록 해제 (활성화 태그 `EKSClusterARN` 으로 범위 한정) |

## 2. Access Entry 확인

```bash
aws eks list-access-entries --cluster-name $CLUSTER_NAME --output table
aws eks describe-access-entry --cluster-name $CLUSTER_NAME \
  --principal-arn arn:aws:iam::${ACCOUNT_ID}:role/${HYBRID_ROLE_NAME} \
  --query 'accessEntry.{type:type,groups:kubernetesGroups,username:username}'
```
기대 결과: `type = HYBRID_LINUX`, username 은 `system:node:{{SessionName}}` 형태
→ SSM 에서는 세션 이름이 관리형 인스턴스 ID(`mi-...`)이므로 **노드 이름 = mi-ID** 가 됩니다.

## 3. SSM 하이브리드 활성화 생성

```bash
./workshop/scripts/create-ssm-activation.sh
cat workshop/out/nodeConfig.yaml
```

스크립트가 실행하는 핵심 명령:
```bash
aws ssm create-activation \
  --default-instance-name eks-hybrid-$CLUSTER_NAME \
  --iam-role $HYBRID_ROLE_NAME \
  --registration-limit 5 \
  --expiration-date <24시간 후> \
  --tags Key=EKSClusterARN,Value=$CLUSTER_ARN
```

> 🔒 **보안 포인트**
> - Activation Code 는 **비밀번호처럼** 취급합니다. 이 코드와 Id 만 있으면 누구나 서버를 등록해 Role 자격증명을 받을 수 있습니다.
> - 실무에서는 만료를 짧게, 등록 수를 필요한 만큼만, 배포는 Vault/Secrets Manager 로.
> - PKI 가 있는 조직은 **IAM Roles Anywhere** 를 고려하세요 ([docs/04](../../docs/04-security-iam.md)).

## ✅ 체크포인트
- [ ] Role 신뢰 정책 / 권한 이해
- [ ] Access Entry type = HYBRID_LINUX
- [ ] `workshop/out/nodeConfig.yaml` 생성

---
다음: [Lab 03. 노드 조인](03-join-nodes.md)
