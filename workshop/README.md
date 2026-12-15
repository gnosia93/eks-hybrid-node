# EKS Hybrid Nodes 핸즈온 워크샵

이 워크샵에서는 **AWS 계정 하나만으로** EKS Hybrid Nodes 의 전체 흐름을 직접 구성해 봅니다.
실제 온프레미스 대신 **별도 VPC 를 "가상 데이터센터"**로 쓰고, **Transit Gateway 를 VPN/Direct Connect 대용**으로 씁니다.

> ⚠️ 하이브리드 노드로 EC2 를 사용하는 것은 **학습용**입니다. 프로덕션에서는 실제 온프레미스/엣지 서버를 사용하세요.

## 실습 아키텍처

```mermaid
flowchart LR
    U["실습자 터미널<br/>terraform · kubectl · helm · aws"]
    subgraph EKSVPC["EKS VPC 10.0.0.0/16"]
        CP["EKS 컨트롤 플레인<br/>(Public 엔드포인트)"]
        MNG["클라우드 노드 x2<br/>VPC CNI · CoreDNS · LBC"]
        ALB["ALB (Lab 06)"]
    end
    TGW(("Transit Gateway<br/>= VPN/DX"))
    subgraph ONP["가상 온프레미스 VPC 10.80.0.0/16"]
        N1["onprem-node-1<br/>Ubuntu 22.04"]
        N2["onprem-node-2<br/>Ubuntu 22.04"]
        NAT["NAT GW"]
        EICE["EC2 Instance Connect<br/>Endpoint"]
    end
    U -->|kubectl| CP
    U -->|SSH tunnel| EICE --> N1 & N2
    EKSVPC --- TGW --- ONP
    N1 & N2 --> NAT -->|"443: EKS API, SSM, ECR"| CP
```

| 항목 | 값 |
|---|---|
| 리전 | `ap-northeast-2` (변수로 변경 가능) |
| EKS VPC | 10.0.0.0/16 |
| Remote Node Network | 10.80.0.0/16 |
| Remote Pod Network | 10.85.0.0/16 (Cilium cluster-pool, 노드당 /25) |
| 하이브리드 노드 | Ubuntu 22.04, t3.large × 2, IAM 프로파일 없음 / 퍼블릭 IP 없음 |
| 자격증명 | SSM 하이브리드 활성화 |
| CNI | Cilium (하이브리드), VPC CNI (클라우드) |

## 랩 구성 (약 2.5 ~ 3시간)

| Lab | 내용 | 소요 |
|---|---|---|
| [Lab 00](labs/00-prerequisites.md) | 사전 준비 (도구, 권한) | 10분 |
| [Lab 01](labs/01-deploy-infra.md) | Terraform 으로 EKS + 가상 온프레미스 + TGW 배포, 네트워크 확인 | 30분 |
| [Lab 02](labs/02-credentials.md) | Hybrid Nodes IAM Role · Access Entry 확인, SSM 하이브리드 활성화 생성 | 10분 |
| [Lab 03](labs/03-join-nodes.md) | nodeadm 으로 온프레미스 서버를 클러스터에 조인 | 20분 |
| [Lab 04](labs/04-cni-cilium.md) | Cilium 설치, Pod CIDR 라우팅 구성 → 노드 Ready | 20분 |
| [Lab 05](labs/05-workloads.md) | 하이브리드/클라우드 워크로드 배치, 크로스 환경 통신 | 20분 |
| [Lab 06](labs/06-load-balancing.md) | AWS Load Balancer Controller + ALB → 온프레미스 Pod | 25분 |
| [Lab 07](labs/07-day2-operations.md) | Day-2: 관측·트러블슈팅, drain/업그레이드, 노드 제거·재조인, 단절 시뮬레이션 | 25분 |
| [Lab 08](labs/08-cleanup.md) | 리소스 정리 | 15분 |

## 예상 비용

시간당 대략 **USD 0.6 ~ 0.9** (EKS 클러스터, TGW 첨부 2개, NAT GW 2개, EC2 4대, 하이브리드 노드 vCPU 요금, ALB 포함 / 리전·시점에 따라 다름).
**실습이 끝나면 반드시 [Lab 08](labs/08-cleanup.md) 로 정리**하세요.

## 디렉터리

```
workshop/
├── terraform/       # 인프라 코드 (VPC x2, TGW, EKS, IAM, 가상 온프레미스 서버)
├── scripts/         # env.sh, SSM 활성화, 노드 조인, Pod 라우트, 정리 스크립트
├── manifests/       # Cilium values, 데모 앱, ALB Ingress
└── labs/            # 단계별 실습 가이드
```

이론 자료는 [../docs](../docs) 를 참고하세요.
