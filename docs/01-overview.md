# 01. Amazon EKS Hybrid Nodes 개요

## 1.1 한 줄 정의

> **Amazon EKS Hybrid Nodes**는 AWS 리전에서 관리하는 EKS 컨트롤 플레인에 **고객의 온프레미스·엣지 서버(물리/가상)를 워커 노드로 조인**시키는 기능입니다.

- 컨트롤 플레인(API Server, etcd, Scheduler, Controller Manager)은 **AWS가 관리** (가용성, 패치, 확장, 백업)
- 데이터 플레인(워커 노드)은 **고객 데이터센터의 서버** (하드웨어, OS, 네트워크는 고객이 관리)
- 2024년 12월(re:Invent 2024) GA. Kubernetes 버전 지원은 **Amazon EKS 지원 버전과 동일**(표준·확장 지원 포함)

```mermaid
flowchart LR
    subgraph AWS["AWS 리전 (AWS 관리)"]
        CP["EKS 컨트롤 플레인<br/>API Server / etcd / Scheduler"]
        CN["(선택) 클라우드 노드<br/>EC2 / MNG / Auto Mode / Fargate"]
    end
    subgraph DC["온프레미스 / 엣지 (고객 관리)"]
        H1["Hybrid Node 1<br/>물리 서버"]
        H2["Hybrid Node 2<br/>VMware VM"]
        H3["Hybrid Node N<br/>엣지 서버"]
    end
    CP <-- "VPN / Direct Connect<br/>(프라이빗 연결)" --> H1
    CP <--> H2
    CP <--> H3
    CP --- CN
```

## 1.2 왜 필요한가? (해결하는 문제)

| 고객 고민 | Hybrid Nodes 로 해결 |
|---|---|
| 온프레미스에 Kubernetes를 직접 운영(etcd 백업, 컨트롤 플레인 업그레이드, HA)하는 부담 | 컨트롤 플레인을 EKS가 관리 → 운영 부담 감소 |
| 데이터 주권·규제 때문에 데이터/워크로드가 사내에 있어야 함 | 워크로드와 데이터는 온프레미스에 두고, 관리 계층만 AWS 사용 |
| 저지연 처리 필요 (공장, 매장, 병원 등) | 현장 서버에서 Pod 실행 |
| 이미 투자한 서버/GPU 자산 활용 | 기존 하드웨어를 그대로 노드로 사용 |
| 클라우드/온프레미스 클러스터 도구 분리 | **하나의 EKS 클러스터·하나의 API**로 클라우드+온프레미스 통합 운영 |
| 점진적 클라우드 마이그레이션 | 같은 클러스터 안에서 워크로드를 온프레미스 → 클라우드로 이동 |

## 1.3 대표 사용 사례

1. **모던화(Modernization)**: 레거시 VM 워크로드를 컨테이너로 바꾸되, 당장은 데이터센터에 둬야 하는 경우
2. **규제·데이터 레지던시**: 금융, 공공, 의료 – 데이터는 국내 DC, 관리 계층은 AWS
3. **엣지/제조**: 공장 라인의 비전 검사, MES 연동, 매장 POS 등 저지연 처리
4. **GPU/AI 추론**: 사내 GPU 서버를 EKS 노드로 편입해 추론 워크로드 실행
5. **버스트/하이브리드 확장**: 평시 온프레미스, 피크 시 클라우드 노드로 확장 (같은 클러스터)

## 1.4 AWS 하이브리드 컨테이너 옵션 비교

| 구분 | **EKS Hybrid Nodes** | EKS on Outposts | EKS Anywhere | EKS (리전) |
|---|---|---|---|---|
| 컨트롤 플레인 위치 | AWS 리전 | 리전(확장 클러스터) 또는 Outposts(로컬 클러스터) | 고객 DC | AWS 리전 |
| 컨트롤 플레인 관리 | AWS | AWS | **고객** | AWS |
| 워커 하드웨어 | **고객 보유 서버** | AWS Outposts 랙 | 고객 보유 서버 | EC2 |
| 리전 연결 필요 | **상시 필요** | 확장: 필요 / 로컬: 단절 허용 | 불필요(에어갭 가능) | - |
| 과금 | 하이브리드 노드 vCPU-시간 + 클러스터 요금 | Outposts + 클러스터 | 구독(선택) | 클러스터 + EC2 |
| 적합한 경우 | 기존 서버 활용 + 관리형 컨트롤 플레인 | AWS 하드웨어를 온프레미스에 두고 싶을 때 | 완전 단절/에어갭 | 클라우드 네이티브 |

> ⚠️ **핵심 판단 기준: "리전과의 안정적인 상시 연결이 가능한가?"**
> 컨트롤 플레인이 리전에 있으므로 연결이 끊기면 **새 스케줄링, 상태 갱신, kubectl 조작이 불가**합니다.
> 이미 실행 중인 Pod은 계속 동작하지만 장시간 단절이 일상적이라면 EKS Anywhere를 고려하세요. (자세한 내용은 [06-operations.md](06-operations.md#64-네트워크-단절-시-동작))

## 1.5 핵심 구성요소 한눈에 보기

| 구성요소 | 역할 |
|---|---|
| **EKS 클러스터 (Remote Network 설정)** | `remoteNodeNetworks` / `remotePodNetworks` CIDR 로 온프레미스 노드·Pod 대역을 선언 |
| **하이브리드 연결 (VPN/DX)** | 온프레미스 ↔ EKS VPC 간 프라이빗 IP 통신 |
| **Hybrid Nodes IAM Role** | 온프레미스 노드가 사용할 AWS 자격증명 (EC2 인스턴스 프로파일 대체) |
| **자격증명 공급자** | **SSM 하이브리드 활성화** 또는 **IAM Roles Anywhere** (X.509 인증서) |
| **Access Entry (HYBRID_LINUX)** | 위 IAM Role 을 클러스터에 노드로 인가 |
| **nodeadm** | 온프레미스 서버에 kubelet/containerd 등을 설치하고 클러스터 조인하는 CLI |
| **CNI (Cilium 권장)** | 하이브리드 노드 Pod 네트워킹 (VPC CNI 는 하이브리드 노드 미지원) |

## 1.6 과금 모델 (개요)

- **EKS 클러스터 요금** (클러스터당 시간 요금, 일반/확장 지원에 따라 다름)
- **Hybrid Nodes 요금**: 클러스터에 조인된 하이브리드 노드의 **vCPU-시간** 기준, 사용량이 많을수록 단가가 내려가는 구간(tier) 요금
- 그 외: VPN/Direct Connect, 데이터 전송, (사용 시) SSM 고급 인스턴스 티어, CloudWatch 등

> 정확한 단가는 [Amazon EKS 요금 페이지](https://aws.amazon.com/eks/pricing/)를 확인하세요.

## 1.7 지원 범위 요약 (작성 시점 기준 – 반드시 최신 문서 확인)

| 항목 | 내용 |
|---|---|
| Kubernetes 버전 | Amazon EKS 지원 버전과 동일 (표준·확장 지원 포함) |
| OS | Amazon Linux 2023(온프레미스 VM), Ubuntu 20.04/22.04/24.04, RHEL 8/9, Bottlerocket(VMware 환경) 등 |
| 아키텍처 | x86_64, ARM64 |
| 자격증명 | AWS SSM 하이브리드 활성화, AWS IAM Roles Anywhere |
| CNI | **Cilium (AWS 지원, AWS 빌드 차트 v1.17.x/v1.18.x)**. Calico 는 사용 가능하나 AWS 지원 대상 아님 (예제는 aws-samples/eks-hybrid-examples) |
| 클러스터 인증 모드 | `API` 또는 `API_AND_CONFIG_MAP` (Access Entry 필수) |
| 클러스터 엔드포인트 | Public 또는 Private |
| 미지원/제약 | VPC CNI, EBS CSI 등 EC2 전용 기능, Security Groups for Pods, Windows 노드, 프로덕션에서 클라우드(EC2 등) 인프라를 하이브리드 노드로 사용 |

공식 문서: <https://docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-overview.html>

---
다음: [02. 아키텍처](02-architecture.md)
