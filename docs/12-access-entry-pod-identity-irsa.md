# 12. Access Entry · EKS Pod Identity · IRSA 심화

EKS 의 "권한"은 질문 세 개로 나눠 보면 정리됩니다.

| 질문 | 메커니즘 | 방향 |
|---|---|---|
| ① **누가 클러스터(K8s API)에 들어올 수 있고, 무엇을 할 수 있나?** | **Access Entry** (+ Access Policy / RBAC) | IAM → Kubernetes |
| ② **Pod 가 AWS API(S3, DynamoDB…)를 어떤 권한으로 호출하나?** | **EKS Pod Identity** 또는 **IRSA** | Kubernetes → IAM |
| ③ 노드 자체는 어떻게 AWS 자격증명을 얻나? | SSM / IAM Roles Anywhere (→ [04장](04-security-iam.md)) | 서버 → IAM |

```mermaid
flowchart LR
    subgraph IAM["AWS IAM"]
        U["IAM User / Role<br/>(사람, CI/CD)"]
        HR["Hybrid Nodes Role"]
        AR["애플리케이션 Role"]
    end
    subgraph EKS["EKS 클러스터"]
        API["kube-apiserver"]
        AE["Access Entry<br/>+ Access Policy / RBAC"]
        POD["Pod (ServiceAccount)"]
    end
    AWSAPI["AWS 서비스 API<br/>S3, DynamoDB, ..."]
    U -- "① 인증 토큰" --> API
    HR -- "① kubelet" --> API
    API -. "인가" .- AE
    POD -- "② Pod Identity / IRSA" --> AR --> AWSAPI
```

---

## 12.1 Access Entry – IAM 주체를 클러스터에 연결하기

### 12.1.1 인증 흐름: IAM 토큰이 Kubernetes 사용자가 되기까지

```mermaid
sequenceDiagram
    participant C as kubectl / kubelet
    participant API as kube-apiserver
    participant AUTH as EKS 인증 (aws-iam-authenticator)
    participant STS as AWS STS
    C->>C: aws eks get-token<br/>(STS GetCallerIdentity 를 미리 서명한 URL = 토큰)
    C->>API: Authorization: Bearer k8s-aws-v1.xxxx
    API->>AUTH: TokenReview
    AUTH->>STS: 서명된 GetCallerIdentity 실행
    STS-->>AUTH: arn:aws:sts::111122223333:assumed-role/MyRole/session
    AUTH->>AUTH: Access Entry 조회 (Role ARN 기준)<br/>→ username / groups 결정
    AUTH-->>API: user=..., groups=[...]
    API->>API: 인가: Access Policy → RBAC 순서로 평가
```

- 토큰 자체에는 비밀이 없습니다. **STS 가 서명을 검증**하는 방식이라 15분 안에 만료됩니다.
- Assumed Role 세션은 **Role ARN 으로 정규화**되어 매칭됩니다. Access Entry 에는 `arn:aws:iam::...:role/MyRole` 형식으로 등록합니다. `sts::...:assumed-role/...` 형식은 등록 대상이 아닙니다.
- 경로(path)가 있는 Role 도 Access Entry 에서는 Role ARN 그대로 등록합니다. 과거 `aws-auth` ConfigMap 에서는 경로를 빼고 적어야 했던 것과 다릅니다.

### 12.1.2 인증 모드

| 모드 | Access Entry API | `aws-auth` ConfigMap | 비고 |
|---|---|---|---|
| `CONFIG_MAP` | ❌ | ✅ | 레거시. **Hybrid Nodes 는 사용 불가** |
| `API_AND_CONFIG_MAP` | ✅ | ✅ | 마이그레이션 단계. 두 곳에 같은 주체가 있으면 **Access Entry 가 우선** |
| `API` | ✅ | ❌ | **권장 최종 상태** |

```bash
aws eks update-cluster-config --name my-cluster \
  --access-config authenticationMode=API
```
> ⚠️ 모드 변경은 **한 방향**(`CONFIG_MAP → API_AND_CONFIG_MAP → API`)으로만 가능하고 되돌릴 수 없습니다. `API` 로 바꾸기 전에 `aws-auth` 에 있는 모든 매핑을 Access Entry 로 옮겼는지 확인하세요.

### 12.1.3 Access Entry 타입

| 타입 | 대상 | 자동 부여 | Access Policy 연결 |
|---|---|---|---|
| `STANDARD` | 사람, CI/CD, 운영 도구 | 없음 (직접 지정) | ✅ |
| `EC2_LINUX` / `EC2_WINDOWS` | 자체 관리형 EC2 노드 | `system:nodes` 그룹 | ❌ |
| `FARGATE_LINUX` | Fargate 프로파일 Pod 실행 Role | 노드 권한 | ❌ |
| **`HYBRID_LINUX`** | **Hybrid Nodes Role** | `system:nodes`, username `system:node:{{SessionName}}` | ❌ |

- 관리형 노드 그룹이나 Fargate 를 만들면 EKS 가 Access Entry 를 자동으로 생성합니다. **Hybrid Nodes 는 자동 생성되지 않으므로 직접 만들어야 합니다.**
- `HYBRID_LINUX` 의 `{{SessionName}}` 이 노드 이름이 됩니다.
  - SSM: 세션 이름 = `mi-xxxxxxxx` → 노드 이름 `mi-xxxxxxxx`
  - IAM Roles Anywhere: 세션 이름 = NodeConfig 의 `nodeName` (Profile 에 `acceptRoleSessionName` 활성화 필요) → 신뢰 정책에서 `RoleSessionName == 인증서 CN` 조건으로 사칭을 막습니다 ([04장 4.2](04-security-iam.md))
- 노드 권한은 **Node Authorizer + NodeRestriction** 으로 제한됩니다. 노드는 자기 이름의 Node 객체와 자기 노드에 스케줄된 Pod 의 Secret 만 읽을 수 있습니다. SessionName 이 노드 이름과 일치해야 하는 이유가 여기에 있습니다.

```bash
aws eks create-access-entry --cluster-name my-cluster \
  --principal-arn arn:aws:iam::111122223333:role/AmazonEKSHybridNodesRole \
  --type HYBRID_LINUX
```

### 12.1.4 권한 부여: Access Policy vs Kubernetes RBAC

`STANDARD` 타입에는 두 가지 방법으로 권한을 줄 수 있습니다.

| 방법 | 설정 위치 | 범위 | 적합 |
|---|---|---|---|
| **Access Policy** (AWS 관리형) | EKS API (`associate-access-policy`) | 클러스터 전체 또는 지정 namespace | 표준 역할(관리자/편집/조회)을 빠르게 부여, IaC 로 관리 |
| **`kubernetesGroups` + RBAC** | Access Entry 에 그룹 지정 → 클러스터 안 `RoleBinding` | 원하는 대로 세분화 | 사용자 정의 권한, 리소스 단위 통제 |

주요 Access Policy:

| 정책 | 대응 K8s 역할 | 설명 |
|---|---|---|
| `AmazonEKSClusterAdminPolicy` | `cluster-admin` | 모든 권한 |
| `AmazonEKSAdminPolicy` | `admin` | namespace 관리자 (RBAC 편집 포함) |
| `AmazonEKSEditPolicy` | `edit` | 대부분의 리소스 수정, RBAC 제외 |
| `AmazonEKSViewPolicy` | `view` | 조회 (Secret 제외) |

```bash
# 예 1) 플랫폼팀: 클러스터 전체 관리자
aws eks create-access-entry --cluster-name my-cluster \
  --principal-arn arn:aws:iam::111122223333:role/PlatformAdmin
aws eks associate-access-policy --cluster-name my-cluster \
  --principal-arn arn:aws:iam::111122223333:role/PlatformAdmin \
  --policy-arn arn:aws:eks::aws:cluster-access-policy/AmazonEKSClusterAdminPolicy \
  --access-scope type=cluster

# 예 2) ML 팀: ml, ml-batch namespace 편집만
aws eks create-access-entry --cluster-name my-cluster \
  --principal-arn arn:aws:iam::111122223333:role/MLTeam
aws eks associate-access-policy --cluster-name my-cluster \
  --principal-arn arn:aws:iam::111122223333:role/MLTeam \
  --policy-arn arn:aws:eks::aws:cluster-access-policy/AmazonEKSEditPolicy \
  --access-scope type=namespace,namespaces=ml,ml-batch

# 예 3) 감사팀: RBAC 그룹으로 세분화
aws eks create-access-entry --cluster-name my-cluster \
  --principal-arn arn:aws:iam::111122223333:role/Auditor \
  --kubernetes-groups auditors
```
```yaml
# 예 3 의 RBAC – 노드/Pod 조회만 허용
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata: { name: auditor-read }
rules:
  - apiGroups: [""]
    resources: ["nodes", "pods", "events"]
    verbs: ["get", "list", "watch"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata: { name: auditors }
subjects:
  - kind: Group
    name: auditors
    apiGroup: rbac.authorization.k8s.io
roleRef:
  kind: ClusterRole
  name: auditor-read
  apiGroup: rbac.authorization.k8s.io
```

> 💡 **평가 순서**: Access Policy 와 RBAC 는 **합집합**입니다. 둘 중 하나라도 허용하면 허용됩니다. 거부(deny) 규칙은 없으므로 "Access Policy 로 넓게 주고 RBAC 로 줄이는" 방식은 동작하지 않습니다.

### 12.1.5 클러스터 생성자 권한

- `bootstrapClusterCreatorAdminPermissions=true`(기본값)이면 클러스터를 만든 IAM 주체에게 `AmazonEKSClusterAdminPolicy` Access Entry 가 자동으로 생깁니다.
- 프로덕션에서는 생성 파이프라인 Role 이 영구 관리자로 남지 않도록 **`false` 로 생성하고 관리자 Access Entry 를 명시적으로 추가**하는 것을 권장합니다. 일반 Access Entry 이므로 나중에 삭제할 수도 있습니다.

### 12.1.6 Hybrid Nodes 관점 체크리스트
- [ ] 인증 모드 `API` 또는 `API_AND_CONFIG_MAP`
- [ ] Hybrid Role 에 `HYBRID_LINUX` Access Entry 생성 (자동 생성되지 않음)
- [ ] Hybrid Role 에 `eks:ListAccessEntries` 부여 → 없으면 `nodeadm init` 사전 검증이 403 으로 실패
- [ ] 클러스터/환경(개발·운영)별 Hybrid Role 분리 → 한 Role 이 여러 클러스터의 노드가 되지 않도록
- [ ] 사람 사용자는 SSO(IAM Identity Center) Permission Set Role 을 Access Entry 로 등록 (Role ARN 에 경로 `/aws-reserved/sso.amazonaws.com/...` 포함)
- [ ] CloudTrail 로 `CreateAccessEntry`, `AssociateAccessPolicy` 감사

---

## 12.2 Pod → AWS 자격증명: 왜 노드 Role 을 쓰면 안 되나

```mermaid
flowchart LR
    subgraph Bad["❌ 노드 Role 공유"]
        P1["Pod A"] & P2["Pod B"] & P3["악성/탈취 Pod"] --> NR["노드 자격증명<br/>(Hybrid Role)"] --> S3["S3 전체"]
    end
    subgraph Good["✅ ServiceAccount 단위 Role"]
        Q1["Pod A (sa: reader)"] --> R1["Role: S3 Read<br/>bucket-a"]
        Q2["Pod B (sa: writer)"] --> R2["Role: DynamoDB Write<br/>table-b"]
    end
```

- 하이브리드 노드에는 IMDS 가 없습니다. 노드 자격증명은 **호스트 파일**(SSM/Roles Anywhere 가 갱신하는 credentials 파일)에 있으므로, `hostPath` 나 특권 Pod 은 이를 읽을 수 있습니다.
- 따라서 Hybrid Role 에는 노드 동작에 필요한 권한만 주고, 애플리케이션 권한은 **ServiceAccount 단위로** 줘야 합니다. 방법은 Pod Identity 와 IRSA 두 가지입니다.

---

## 12.3 EKS Pod Identity

### 12.3.1 동작 원리

```mermaid
sequenceDiagram
    participant P as Pod (SDK)
    participant AG as eks-pod-identity-agent<br/>(DaemonSet, hostNetwork)<br/>169.254.170.23:80
    participant EA as EKS Auth API<br/>eks-auth.<region>.api.aws
    participant STS as STS (EKS 내부)
    Note over P: Webhook 이 env 주입<br/>AWS_CONTAINER_CREDENTIALS_FULL_URI<br/>AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE
    P->>AG: GET /v1/credentials<br/>Authorization: (projected SA 토큰)
    AG->>EA: AssumeRoleForPodIdentity(토큰)<br/>※ 노드 자격증명(Hybrid Role)으로 서명
    EA->>EA: 토큰 검증 → (namespace, SA) 로<br/>Pod Identity Association 조회
    EA->>STS: 연결된 Role AssumeRole + 세션 태그
    STS-->>EA: 임시 자격증명
    EA-->>AG: 자격증명
    AG-->>P: 자격증명 (agent 가 캐시)
```

| 구성 요소 | 설명 |
|---|---|
| **Pod Identity Association** | `(클러스터, namespace, ServiceAccount) → IAM Role` 매핑. EKS API 로 관리 |
| **eks-pod-identity-agent** | 노드마다 1개. 링크 로컬 주소 `169.254.170.23`(IPv6 `fd00:ec2::23`)에서 자격증명 제공 |
| **Mutating Webhook** (컨트롤 플레인) | Association 이 있는 SA 의 Pod 에 환경변수와 projected 토큰(`audience: pods.eks.amazonaws.com`) 주입 |
| **Role 신뢰 정책** | Principal `pods.eks.amazonaws.com`. **클러스터와 무관하게 동일** |

### 12.3.2 설정

```json
// 애플리케이션 Role 신뢰 정책 – 어떤 클러스터에서든 재사용 가능
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": { "Service": "pods.eks.amazonaws.com" },
    "Action": ["sts:AssumeRole", "sts:TagSession"],
    "Condition": {
      "StringEquals": { "aws:SourceAccount": "111122223333" }
    }
  }]
}
```
```bash
# 0) 각 하이브리드 노드: NodeConfig 에 spec.hybrid.enableCredentialsFile: true 추가 후 nodeadm init 재실행

# 1) Agent 애드온 – 하이브리드 노드용 DaemonSet 활성화
aws eks create-addon --cluster-name my-cluster --addon-name eks-pod-identity-agent \
  --configuration-values '{"daemonsets":{"hybrid":{"create":true}}}'

# 2) Hybrid Role 에 Agent 가 쓸 권한 추가
#    eks-auth:AssumeRoleForPodIdentity (Resource: 클러스터 ARN)

# 3) Association 생성
aws eks create-pod-identity-association --cluster-name my-cluster \
  --namespace ml --service-account s3-reader \
  --role-arn arn:aws:iam::111122223333:role/ml-s3-reader

# 4) ServiceAccount (어노테이션 불필요)
kubectl -n ml create serviceaccount s3-reader
```
> 💡 Association 을 만들기 전에 떠 있던 Pod 에는 env 가 주입되지 않습니다. **Pod 를 재시작**해야 합니다.

### 12.3.3 세션 태그로 ABAC

Pod Identity 는 자격증명에 아래 세션 태그를 자동으로 붙입니다. Role 하나로 여러 팀/namespace 를 처리할 수 있습니다.

| 태그 | 예 |
|---|---|
| `eks-cluster-arn`, `eks-cluster-name` | `my-cluster` |
| `kubernetes-namespace` | `ml` |
| `kubernetes-service-account` | `s3-reader` |
| `kubernetes-pod-name`, `kubernetes-pod-uid` | |

```json
// namespace 이름과 같은 S3 prefix 만 접근 허용
{
  "Effect": "Allow",
  "Action": ["s3:GetObject", "s3:PutObject"],
  "Resource": "arn:aws:s3:::ml-datasets/${aws:PrincipalTag/kubernetes-namespace}/*"
}
```

### 12.3.4 Hybrid Nodes 에서의 주의사항

| 항목 | 내용 |
|---|---|
| Agent 배포 | 기본 DaemonSet 은 하이브리드 노드를 제외합니다 → **`daemonsets.hybrid.create: true`** 필요 (Bottlerocket 은 `hybrid-bottlerocket`). 또한 각 노드 NodeConfig 에 **`spec.hybrid.enableCredentialsFile: true`** 를 설정하고 `nodeadm init` 을 다시 실행해야 Agent 가 `/eks-hybrid/.aws/credentials` 를 사용할 수 있습니다 |
| 노드 권한 | Agent 는 **노드 자격증명으로** `AssumeRoleForPodIdentity` 를 호출 → Hybrid Role 에 권한 필요 |
| 네트워크 | 노드 → `eks-auth.<region>.api.aws:443`. 폐쇄망이면 **`com.amazonaws.<region>.eks-auth` Interface Endpoint** + 온프레미스 DNS 포워딩 |
| CNI | Pod → `169.254.170.23` 은 노드 로컬로 처리되어야 합니다. Cilium 기본 설정에서 동작하지만, 엄격한 egress NetworkPolicy 를 쓰면 이 주소(TCP 80)를 허용해야 합니다 |
| SDK 버전 | Pod Identity 를 지원하는 최소 SDK 버전 이상이어야 합니다. 오래된 SDK 는 env 를 무시하고 노드 자격증명 체인으로 넘어갑니다 (AWS 문서 "Supported SDKs" 참고) |
| 회선 단절 | Agent 가 자격증명을 캐시하므로 이미 발급받은 자격증명은 만료 전까지 사용할 수 있습니다. 갱신 시점에 eks-auth 에 닿지 않으면 실패합니다 |

---

## 12.4 IRSA (IAM Roles for Service Accounts)

### 12.4.1 동작 원리

```mermaid
sequenceDiagram
    participant API as kube-apiserver<br/>(OIDC Issuer)
    participant P as Pod (SDK)
    participant STS as AWS STS
    participant OIDC as OIDC Discovery<br/>(issuer URL, 공개)
    Note over API,P: SA 어노테이션 eks.amazonaws.com/role-arn<br/>→ Webhook 이 env + projected 토큰 주입<br/>(audience: sts.amazonaws.com)
    API->>P: 서명된 SA 토큰 (JWT) 마운트<br/>/var/run/secrets/eks.amazonaws.com/serviceaccount/token
    P->>STS: AssumeRoleWithWebIdentity(JWT, AWS_ROLE_ARN)
    STS->>OIDC: 공개키(JWKS) 조회 → JWT 서명 검증
    STS->>STS: 신뢰 정책 조건 평가 (sub, aud)
    STS-->>P: 임시 자격증명
```

| 구성 요소 | 설명 |
|---|---|
| **IAM OIDC Provider** | 클러스터 OIDC Issuer URL 을 계정에 등록 (**클러스터마다 1개**) |
| SA 어노테이션 | `eks.amazonaws.com/role-arn: arn:aws:iam::...:role/xxx` |
| Webhook 주입 env | `AWS_ROLE_ARN`, `AWS_WEB_IDENTITY_TOKEN_FILE`, `AWS_STS_REGIONAL_ENDPOINTS=regional` |
| Role 신뢰 정책 | **클러스터 OIDC Provider ARN + `sub`(namespace/SA) 조건** |

### 12.4.2 설정

```bash
OIDC=$(aws eks describe-cluster --name my-cluster --query 'cluster.identity.oidc.issuer' --output text | sed 's#https://##')
# OIDC Provider 등록 (eksctl utils associate-iam-oidc-provider 로도 가능)
aws iam create-open-id-connect-provider --url https://$OIDC --client-id-list sts.amazonaws.com
```
```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": { "Federated": "arn:aws:iam::111122223333:oidc-provider/oidc.eks.ap-northeast-2.amazonaws.com/id/EXAMPLE" },
    "Action": "sts:AssumeRoleWithWebIdentity",
    "Condition": {
      "StringEquals": {
        "oidc.eks.ap-northeast-2.amazonaws.com/id/EXAMPLE:sub": "system:serviceaccount:ml:s3-reader",
        "oidc.eks.ap-northeast-2.amazonaws.com/id/EXAMPLE:aud": "sts.amazonaws.com"
      }
    }
  }]
}
```
```yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: s3-reader
  namespace: ml
  annotations:
    eks.amazonaws.com/role-arn: arn:aws:iam::111122223333:role/ml-s3-reader
```
> ⚠️ `sub` 조건을 `StringLike "system:serviceaccount:*"` 처럼 넓게 쓰면 **클러스터의 모든 SA 가 이 Role 을 가져갈 수 있습니다.** 반드시 namespace/SA 를 정확히 지정하세요.

### 12.4.3 Hybrid Nodes 에서의 주의사항

| 항목 | 내용 |
|---|---|
| 노드 에이전트 | **불필요**. Webhook 은 컨트롤 플레인에서 실행되고, Pod 가 STS 를 직접 호출합니다 |
| 노드 권한 | Hybrid Role 에 추가 권한 불필요 |
| 네트워크 | **Pod → STS 리전 엔드포인트** `sts.<region>.amazonaws.com:443`. 폐쇄망이면 STS Interface Endpoint + DNS 포워딩. Masquerade 환경에서는 노드 IP 로 나갑니다 |
| OIDC Discovery | STS 가 AWS 내부에서 조회하므로 온프레미스에서 접근할 필요가 없습니다 |
| 회선 단절 | SDK 는 만료 전에 갱신합니다. 인터넷 경로로 퍼블릭 STS 에 닿을 수 있으면 VPN/DX 단절과 무관하게 계속 동작할 수 있습니다 (Pod Identity 와의 차이점) |

---

## 12.5 Pod Identity vs IRSA 비교

| 항목 | EKS Pod Identity | IRSA |
|---|---|---|
| 신뢰 정책 | `pods.eks.amazonaws.com` – **클러스터와 무관** | 클러스터별 OIDC Provider + `sub` 조건 |
| Role 재사용 (여러 클러스터) | 쉬움 (Association 만 추가) | 클러스터마다 신뢰 정책에 Statement 추가 (신뢰 정책 크기 제한 있음) |
| OIDC Provider | 불필요 | 클러스터마다 1개 (계정당 개수 한도 있음) |
| 매핑 위치 | EKS API (Association) – **IAM/EKS 권한으로 통제** | SA 어노테이션 – **K8s 권한으로 변경 가능** (단, 신뢰 정책이 막음) |
| 세션 태그 / ABAC | ✅ 자동 | ❌ |
| 노드 에이전트 | 필요 (`eks-pod-identity-agent`, 하이브리드 활성화) | 불필요 |
| Hybrid Role 추가 권한 | `eks-auth:AssumeRoleForPodIdentity` | 없음 |
| 필요한 엔드포인트 | 노드 → `eks-auth` | Pod → `sts` |
| 교차 계정 | Association 에 Target IAM Role 지정(role chaining) 지원 | 대상 계정에 OIDC Provider 등록 |
| EKS 외 K8s (EKS Anywhere, 자체 K8s) | ❌ (EKS 전용) | ✅ (OIDC 를 직접 구성하면 동일 패턴) |
| 일부 애드온 지원 | 대부분 지원, 일부 구버전 애드온은 IRSA 만 지원 | 폭넓게 지원 |

### 선택 가이드

```mermaid
flowchart TD
    A{"신규 워크로드?"} -->|예| B{"하이브리드 노드에서<br/>eks-auth 엔드포인트 접근 가능?"}
    A -->|"기존 IRSA 운영 중"| K["IRSA 유지<br/>(점진 전환 가능)"]
    B -->|예| C["✅ EKS Pod Identity"]
    B -->|"아니오 / 회선 단절 내성이<br/>중요하고 인터넷 STS 경로 보유"| D["IRSA"]
    C --> E{"사용하는 SDK/애드온이<br/>Pod Identity 지원?"}
    E -->|아니오| D
```

> 💡 같은 Pod 에 둘 다 설정하면 SDK 의 자격증명 체인 순서에 따라 하나만 사용됩니다. 전환 중에는 **한 ServiceAccount 에 한 방식만** 설정하세요.

---

## 12.6 실습: 워크샵 클러스터에서 확인하기

```bash
source workshop/scripts/env.sh

# --- Access Entry ---
aws eks list-access-entries --cluster-name $CLUSTER_NAME --output table
aws eks list-associated-access-policies --cluster-name $CLUSTER_NAME \
  --principal-arn $(aws sts get-caller-identity --query Arn --output text | sed -E 's#assumed-role/([^/]+)/.*#role/\1#;s#:sts:#:iam:#')
kubectl auth whoami          # 현재 매핑된 K8s username / groups

# --- Pod Identity (하이브리드 노드) ---
aws eks create-addon --cluster-name $CLUSTER_NAME --addon-name eks-pod-identity-agent \
  --configuration-values '{"daemonsets":{"hybrid":{"create":true}}}'
kubectl -n kube-system get pods -o wide | grep pod-identity   # 하이브리드 노드에도 떠 있는지

# 테스트 Role (S3 ListAllMyBuckets) 은 사전에 생성해 두었다고 가정
kubectl create sa pi-test
aws eks create-pod-identity-association --cluster-name $CLUSTER_NAME \
  --namespace default --service-account pi-test --role-arn arn:aws:iam::${ACCOUNT_ID}:role/pi-test-role

kubectl run pi-test --image=public.ecr.aws/aws-cli/aws-cli:latest \
  --overrides='{"spec":{"serviceAccountName":"pi-test","nodeSelector":{"eks.amazonaws.com/compute-type":"hybrid"}}}' \
  --command -- sleep 3600
kubectl exec pi-test -- env | grep AWS_CONTAINER
kubectl exec pi-test -- aws sts get-caller-identity   # Arn 이 pi-test-role 이면 성공
```

### 트러블슈팅

| 증상 | 확인 | 원인 |
|---|---|---|
| `nodeadm init` 403 | Hybrid Role 정책 | `eks:ListAccessEntries` 누락 |
| 노드 조인 후 `Unauthorized` | `list-access-entries` | `HYBRID_LINUX` Access Entry 누락, 인증 모드 `CONFIG_MAP` |
| kubectl `You must be logged in` | `aws sts get-caller-identity` 결과 Role 이 Access Entry 에 있는지 | 다른 프로파일/Role 사용, SSO Role ARN 경로 불일치 |
| Pod 가 노드 Role 로 AWS 호출 | `env \| grep AWS_` | Association 생성 전 Pod (재시작 필요), 오래된 SDK |
| Pod Identity `connection refused 169.254.170.23` | 하이브리드 노드에 Agent Pod 존재 여부 | `daemonsets.hybrid.create` 미설정 |
| Agent 로그 `AccessDenied AssumeRoleForPodIdentity` | Hybrid Role 정책 | `eks-auth:AssumeRoleForPodIdentity` 누락 |
| Agent 로그 timeout | 노드 → `eks-auth.<region>.api.aws:443` | 방화벽/프록시, 폐쇄망 VPC Endpoint·DNS 미구성 |
| IRSA `InvalidIdentityToken` | OIDC Provider 존재 여부, `aud` | OIDC Provider 미등록, audience 불일치 |
| IRSA `AccessDenied ... AssumeRoleWithWebIdentity` | 신뢰 정책 `sub` | namespace/SA 이름 오타 |

---
이전: [11. Cilium 심화](11-cilium-deep-dive.md) · 다음: [13. CNI 의 역할과 종류](13-cni-overview.md) · 관련: [04. 보안 / IAM](04-security-iam.md) · 실습: [Lab 02. 자격증명](../workshop/labs/02-credentials.md)
