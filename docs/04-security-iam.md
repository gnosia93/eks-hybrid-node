# 04. 보안 / IAM

## 4.1 하이브리드 노드는 어떻게 AWS 자격증명을 얻는가?

EC2 노드는 **인스턴스 프로파일**로 자격증명을 받지만, 온프레미스 서버에는 그런 장치가 없습니다. 그래서 두 가지 방법을 제공합니다.

```mermaid
flowchart TB
    subgraph SSM["방법 1: SSM 하이브리드 활성화"]
        s1["관리자: create-activation<br/>(ActivationId + Code)"] --> s2["노드: SSM Agent 등록<br/>→ mi-xxxxxxxx"]
        s2 --> s3["SSM 이 Hybrid Nodes Role 의<br/>임시 자격증명 발급·자동 갱신"]
    end
    subgraph IRA["방법 2: IAM Roles Anywhere"]
        r1["사내 PKI / AWS Private CA<br/>→ Trust Anchor 등록"] --> r2["노드: X.509 인증서 + 개인키 보유"]
        r2 --> r3["aws_signing_helper 로<br/>CreateSession → 임시 자격증명"]
    end
    s3 --> K["kubelet / aws-iam-authenticator<br/>→ EKS API 인증"]
    r3 --> K
```

| 비교 | SSM 하이브리드 활성화 | IAM Roles Anywhere |
|---|---|---|
| 사전 요건 | 없음 (AWS 만으로 가능) | **사내 PKI 또는 AWS Private CA** |
| 노드 식별자(노드 이름) | `mi-xxxxxxxx` 자동 부여 | NodeConfig `nodeName` (신뢰 정책 조건 속성, 보통 인증서 CN 과 **일치 필수**, 최대 64자) |
| 부가 기능 | Session Manager, Run Command, Patch Manager, Inventory | 없음 (자격증명만) |
| 비밀 관리 | Activation Code (만료·등록수 제한) | 노드별 개인키 (HSM/TPM 보관 가능) |
| 대규모 | 1,000대 초과 시 고급 인스턴스 티어(유료) 고려 | 인증서 발급 자동화 필요 |
| 권장 | PKI 가 없는 조직, 빠른 시작 | PKI 가 있는 조직, 인증서 기반 신원 관리 정책 |

## 4.2 Hybrid Nodes IAM Role

### 신뢰 정책 – SSM
```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": { "Service": "ssm.amazonaws.com" },
    "Action": "sts:AssumeRole",
    "Condition": {
      "StringEquals": { "aws:SourceAccount": "111122223333" },
      "ArnEquals": { "aws:SourceArn": "arn:aws:ssm:ap-northeast-2:111122223333:*" }
    }
  }]
}
```

### 신뢰 정책 – IAM Roles Anywhere
```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": { "Service": "rolesanywhere.amazonaws.com" },
      "Action": ["sts:TagSession", "sts:SetSourceIdentity"],
      "Condition": {
        "StringEquals": { "aws:PrincipalTag/x509Subject/CN": "${aws:PrincipalTag/x509Subject/CN}" },
        "ArnEquals": { "aws:SourceArn": "arn:aws:rolesanywhere:ap-northeast-2:111122223333:trust-anchor/TA_ID" }
      }
    },
    {
      "Effect": "Allow",
      "Principal": { "Service": "rolesanywhere.amazonaws.com" },
      "Action": "sts:AssumeRole",
      "Condition": {
        "StringEquals": {
          "sts:RoleSessionName": "${aws:PrincipalTag/x509Subject/CN}",
          "aws:PrincipalTag/x509Subject/CN": "${aws:PrincipalTag/x509Subject/CN}"
        },
        "ArnEquals": { "aws:SourceArn": "arn:aws:rolesanywhere:ap-northeast-2:111122223333:trust-anchor/TA_ID" }
      }
    }
  ]
}
```
> `RoleSessionName = 인증서 CN` 조건은 **노드가 다른 노드 이름을 사칭하지 못하게** 하는 중요한 통제입니다. `sts:RoleSessionName` 조건은 `sts:AssumeRole` 에만 걸어야 하므로 AWS 공식 예시처럼 Statement 를 둘로 나눕니다.
> Roles Anywhere **Profile 에서 "Accept custom role session name"(`acceptRoleSessionName`)을 반드시 활성화**해야 NodeConfig 의 `nodeName` 이 세션 이름으로 전달됩니다.

### 권한 정책 (최소 권한)

| 권한 | 용도 |
|---|---|
| `eks:DescribeCluster` (해당 클러스터 ARN 한정) | nodeadm 이 엔드포인트/CA/Service CIDR 조회 |
| `eks:ListAccessEntries` (해당 클러스터 ARN 한정) | `nodeadm init` 사전 검증(cluster-access-validation). **없으면 init 이 403 으로 실패** (또는 `--skip cluster-access-validation`) |
| `AmazonEC2ContainerRegistryPullOnly` | ECR 이미지 Pull |
| `AmazonSSMManagedInstanceCore` (SSM 방식) | SSM Agent 동작 |
| `ssm:DescribeInstanceInformation` + `ssm:DeregisterManagedInstance` (SSM 방식, Deregister 는 `ssm:resourceTag/EKSClusterARN` 조건으로 한정 권장) | `nodeadm uninstall` 시 등록 해제 |
| `eks-auth:AssumeRoleForPodIdentity` (선택) | Pod Identity 사용 시 |

> ⚠️ 이 Role 에 애플리케이션 권한(S3, DynamoDB 등)을 주지 마세요. 노드 자격증명은 호스트 파일시스템에 저장되므로, `hostPath`/특권 Pod 이 탈취하면 Role 권한이 그대로 노출됩니다. 노드 권한은 **노드 동작에 필요한 것만** 주고, 애플리케이션 권한은 **EKS Pod Identity 또는 IRSA** 로 분리합니다.

## 4.3 클러스터 인가 – Access Entry

```bash
aws eks create-access-entry \
  --cluster-name my-cluster \
  --principal-arn arn:aws:iam::111122223333:role/AmazonEKSHybridNodesRole \
  --type HYBRID_LINUX
```
- `HYBRID_LINUX` 타입은 노드에 필요한 Kubernetes 권한(`system:nodes` 그룹)을 자동 부여
- 클러스터 인증 모드가 `API` 또는 `API_AND_CONFIG_MAP` 이어야 함 (`CONFIG_MAP` 전용 불가)

## 4.4 보안 통제 체크포인트

### 자격증명/신원
- [ ] SSM Activation: **만료일 짧게(예: 1일), 등록 수 제한**, 사용 후 삭제. Activation Code 는 비밀로 취급 (Secrets Manager/Vault 로 배포)
- [ ] Roles Anywhere: 인증서 수명·갱신 자동화, 개인키 권한 `0600`, 가능하면 TPM/HSM 보관, CRL 등록으로 폐기 지원
- [ ] Hybrid Role 은 클러스터별로 분리, `eks:DescribeCluster` 리소스 한정
- [ ] CloudTrail 로 `ssm:CreateActivation`, `rolesanywhere:CreateSession`, `eks:CreateAccessEntry` 모니터링

### 네트워크
- [ ] 퍼블릭 엔드포인트 사용 시 `publicAccessCidrs` 를 DC 출구 IP 로 제한, 또는 프라이빗 엔드포인트
- [ ] 클러스터 보안그룹 인바운드 443 은 Remote Node/Pod CIDR 로 한정
- [ ] 온프레미스 방화벽: kubelet 10250 은 **VPC(클러스터 ENI 서브넷)에서만** 허용
- [ ] Kubernetes NetworkPolicy / CiliumNetworkPolicy 로 네임스페이스 간 기본 차단
- [ ] VPN/DX 구간 암호화 (DX 는 기본 암호화 아님 → MACsec 또는 DX 위 VPN)

### 노드/OS
- [ ] CIS Benchmark 기반 OS 하드닝, SELinux/AppArmor 활성
- [ ] kubelet 은 nodeadm 이 안전한 기본값으로 구성 (익명 인증 비활성, 웹훅 인가) – 임의 변경 금지
- [ ] 노드 SSH 접근 최소화 → SSM Session Manager 활용 시 감사 로그 확보
- [ ] 런타임 보안(Falco, GuardDuty Runtime Monitoring 의 하이브리드 지원 여부 확인) 및 취약점 스캔

### 워크로드
- [ ] Pod Security Admission(`restricted`/`baseline`) 적용
- [ ] Secrets 봉투 암호화 – EKS 는 KMS 로 etcd 시크릿 암호화 지원 (클러스터 설정)
- [ ] 애플리케이션 AWS 권한은 Pod Identity/IRSA → 상세: [12. Access Entry / Pod Identity / IRSA](12-access-entry-pod-identity-irsa.md)

## 4.5 Pod Identity / IRSA on Hybrid Nodes

| 방식 | 하이브리드 노드 사용 시 요구사항 |
|---|---|
| **EKS Pod Identity** | 각 노드 NodeConfig 에 `spec.hybrid.enableCredentialsFile: true` 설정 후 `nodeadm init`, `eks-pod-identity-agent` 애드온을 하이브리드 노드용 DaemonSet 활성화 구성으로 설치, Hybrid Role 에 `eks-auth:AssumeRoleForPodIdentity`, 노드 → `eks-auth` 엔드포인트 443 |
| **IRSA** | Pod → STS 엔드포인트 443 연결만 있으면 동작 (OIDC 공급자 등록) |

```bash
# Pod Identity Agent 를 하이브리드 노드에도 배포 (애드온 구성값 예시 – 최신 스키마 확인)
aws eks create-addon --cluster-name my-cluster --addon-name eks-pod-identity-agent \
  --configuration-values '{"daemonsets":{"hybrid":{"create":true}}}'
```

---
이전: [03. 네트워크](03-networking.md) · 다음: [05. nodeadm 과 노드 수명주기](05-nodeadm-lifecycle.md)
