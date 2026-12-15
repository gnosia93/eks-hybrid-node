# 02. EKS Hybrid Nodes 아키텍처

## 2.1 전체 아키텍처

```mermaid
flowchart TB
    subgraph REGION["AWS 리전"]
        subgraph EKSACC["EKS 서비스 계정 (AWS 관리)"]
            CP["EKS 컨트롤 플레인<br/>kube-apiserver · etcd<br/>scheduler · controller-manager"]
        end
        subgraph VPC["고객 VPC (예: 10.0.0.0/16)"]
            ENI["클러스터 ENI<br/>(컨트롤 플레인 ↔ VPC 통로)"]
            MNG["클라우드 노드 (선택)<br/>VPC CNI · CoreDNS · 웹훅"]
            ALB["ALB / NLB (선택)"]
            TGW["Transit Gateway / VGW"]
        end
        AWSSVC["AWS 서비스<br/>SSM · STS · ECR · S3 · CloudWatch<br/>IAM Roles Anywhere"]
    end

    subgraph ONPREM["온프레미스 데이터센터 / 엣지"]
        RTR["코어 라우터 / 방화벽"]
        subgraph NODENET["Remote Node Network (예: 10.80.0.0/16)"]
            subgraph HN1["Hybrid Node 1"]
                K1["kubelet · containerd<br/>kube-proxy · Cilium"]
                P1["Pods<br/>(Remote Pod Network 10.85.0.0/25)"]
            end
            subgraph HN2["Hybrid Node 2"]
                K2["kubelet · containerd<br/>kube-proxy · Cilium"]
                P2["Pods<br/>(10.85.0.128/25)"]
            end
        end
    end

    CP --- ENI
    ENI --- TGW
    MNG --- TGW
    ALB --- TGW
    TGW <== "Site-to-Site VPN / Direct Connect" ==> RTR
    RTR --- HN1
    RTR --- HN2
    HN1 -. "HTTPS 443 (인터넷 또는 프라이빗)" .-> AWSSVC
    HN2 -.-> AWSSVC
```

### 핵심 포인트
1. **컨트롤 플레인은 AWS 관리 계정**에 있고, 고객 VPC에 생성된 **클러스터 ENI**(Cross-account ENI)를 통해 고객 네트워크와 통신합니다.
2. 하이브리드 노드는 **VPC 밖**에 있으므로, 클러스터 ENI까지 가는 **라우팅 경로(VPN/DX → TGW/VGW → VPC)**가 필요합니다.
3. EKS는 클러스터 생성 시 지정한 **Remote Node/Pod Network CIDR**을 보고 해당 대역으로 가는 트래픽을 클러스터 ENI에서 VPC 라우팅으로 보냅니다.
4. 노드는 SSM/Roles Anywhere로 받은 **임시 IAM 자격증명**으로 API 서버에 인증합니다.

## 2.2 계층별 책임 분담 (Shared Responsibility)

```mermaid
flowchart LR
    subgraph AWS_R["AWS 책임"]
        a1["컨트롤 플레인 가용성/확장"]
        a2["etcd 백업·암호화"]
        a3["K8s 컨트롤 플레인 패치·업그레이드"]
        a4["nodeadm · EKS 빌드 바이너리 제공"]
        a5["EKS 애드온 빌드/검증"]
    end
    subgraph CUST["고객 책임"]
        c1["서버 하드웨어 · 펌웨어"]
        c2["OS 설치 · 패치 · 하드닝"]
        c3["하이브리드 네트워크(VPN/DX) · 방화벽 · 라우팅"]
        c4["노드 K8s 버전 업그레이드 (nodeadm upgrade)"]
        c5["CNI 설치/운영 (Cilium/Calico)"]
        c6["스토리지(CSI) · 로드밸런서(MetalLB 등)"]
        c7["노드 용량 관리 (오토스케일링 없음)"]
    end
```

> 💡 하이브리드 노드에는 **Managed Node Group, Karpenter, Cluster Autoscaler 같은 자동 노드 프로비저닝이 없습니다.** 서버 추가/제거는 고객 프로세스(PXE, Ansible, VMware 템플릿 등)로 자동화해야 합니다.

## 2.3 노드 조인(부트스트랩) 흐름

```mermaid
sequenceDiagram
    autonumber
    actor Admin as 관리자
    participant AWS as AWS (IAM/SSM/EKS API)
    participant Node as 온프레미스 서버
    participant CP as EKS 컨트롤 플레인

    Admin->>AWS: ① EKS 클러스터 생성 (remoteNode/PodNetworks 지정)
    Admin->>AWS: ② Hybrid Nodes IAM Role 생성
    Admin->>AWS: ③ Access Entry (type=HYBRID_LINUX) 생성
    Admin->>AWS: ④ SSM 하이브리드 활성화 생성 (ActivationId/Code)
    Admin->>Node: ⑤ nodeadm install <k8s버전> --credential-provider ssm
    Note over Node: containerd, kubelet, kubectl,<br/>SSM agent, aws-iam-authenticator,<br/>ecr-credential-provider 설치
    Admin->>Node: ⑥ nodeadm init -c nodeConfig.yaml
    Node->>AWS: ⑦ SSM 등록 (mi-xxxx) → Role 임시 자격증명 획득
    Node->>AWS: ⑧ eks:DescribeCluster (엔드포인트, CA, Service CIDR)<br/>+ eks:ListAccessEntries (사전 검증)
    Node->>CP: ⑨ kubelet 이 IAM 토큰으로 인증 → Node 객체 등록
    CP-->>Node: Node 등록 (상태: NotReady)
    Admin->>CP: ⑩ CNI(Cilium) 설치
    CP-->>Node: Node Ready ✅
```

- 노드 이름: SSM 사용 시 **관리형 인스턴스 ID(`mi-xxxxxxxx`)**, Roles Anywhere 사용 시 NodeConfig 에 지정한 `nodeName`
- 노드 레이블: `eks.amazonaws.com/compute-type=hybrid` 자동 부여 → 스케줄링/어피니티에 활용
- 자격증명은 **주기적으로 자동 갱신**됩니다 (SSM 에이전트 / Roles Anywhere signing helper)

## 2.4 데이터 플레인 구성요소 (노드 내부)

```mermaid
flowchart TB
    subgraph NODE["Hybrid Node (Ubuntu/RHEL/AL2023)"]
        NA["nodeadm<br/>(설치·초기화·업그레이드)"]
        SSM["SSM Agent 또는<br/>Roles Anywhere signing helper"]
        AWSCFG["~/.aws credentials<br/>(임시 자격증명)"]
        KL["kubelet"]
        CT["containerd"]
        AUTH["aws-iam-authenticator<br/>(API 서버 인증 토큰)"]
        ECR["ecr-credential-provider<br/>(ECR 이미지 Pull)"]
        KP["kube-proxy (DaemonSet)"]
        CNI["Cilium agent (DaemonSet)"]
        PODS["Application Pods"]
    end
    SSM --> AWSCFG
    AWSCFG --> AUTH --> KL
    AWSCFG --> ECR --> KL
    KL --> CT --> PODS
    CNI --> PODS
    KP --> PODS
    NA -. 구성 .-> KL
```

## 2.5 트래픽 흐름

### (1) 노드 → 컨트롤 플레인 (kubelet, kube-proxy, Cilium → API Server)
```
Hybrid Node ──443/TCP──▶ [Public 엔드포인트: 인터넷]  또는  [Private 엔드포인트: VPN/DX → TGW → 클러스터 ENI]
```

### (2) 컨트롤 플레인 → 노드 (kubectl logs/exec/port-forward, 메트릭)
```
API Server ─▶ 클러스터 ENI ─▶ VPC 라우팅 ─▶ TGW/VGW ─▶ VPN/DX ─▶ Hybrid Node:10250 (kubelet)
```
➡ **이 경로는 엔드포인트 설정과 관계없이 항상 프라이빗 경로(VPC 라우팅)**입니다. 원격 노드 CIDR 라우팅이 빠지면 `kubectl logs/exec` 가 타임아웃 됩니다.

### (3) 컨트롤 플레인 → 웹훅 Pod (Admission Webhook, Aggregated API)
```
API Server ─▶ 클러스터 ENI ─▶ ... ─▶ 하이브리드 노드 Pod IP (Remote Pod Network)
```
➡ Pod CIDR이 온프레미스 네트워크에서 **라우팅 가능(routable)** 해야 합니다. 불가능하다면 웹훅은 **클라우드 노드에서 실행**하세요 (혼합 모드).

### (4) Pod ↔ Pod
| 경로 | 방식 |
|---|---|
| 하이브리드 노드 ↔ 하이브리드 노드 | CNI 오버레이(VXLAN/Geneve) 또는 네이티브 라우팅(BGP) |
| 하이브리드 Pod → 클라우드 Pod/VPC | 기본: 노드 IP로 SNAT(masquerade) 후 VPN/DX |
| 클라우드 Pod/ALB → 하이브리드 Pod | **Pod CIDR 라우팅 필요** (BGP 광고 또는 정적 라우트) |

## 2.6 배포 패턴

### 패턴 A: 하이브리드 전용 (Hybrid-only)
- 모든 워크로드가 온프레미스 노드에서 실행, 클라우드 노드 없음
- CoreDNS, 웹훅 등 시스템 컴포넌트도 하이브리드 노드에서 실행 → **Pod CIDR 라우팅이 사실상 필수**

### 패턴 B: 혼합 모드 (Mixed mode) – **권장 시작점**
- 클라우드 노드(MNG/Auto Mode)에 **시스템 컴포넌트**(CoreDNS 일부, 웹훅, AWS LBC, 모니터링) 배치
- 하이브리드 노드에 **비즈니스 워크로드** 배치
- Pod CIDR 라우팅이 불가능한 환경에서도 운영 가능

### 패턴 C: 엣지 다중 사이트
- 하나의 클러스터에 여러 사이트(공장/매장)의 노드를 조인
- 사이트별 노드 레이블 (`topology.kubernetes.io/zone=site-a`) + 토폴로지 기반 스케줄링/서비스 트래픽 분산
- 사이트별 CIDR 을 모두 `remoteNodeNetworks/remotePodNetworks` 에 등록 (최대 개수 제한 확인)

```mermaid
flowchart LR
    subgraph R["AWS 리전"]
        CP["EKS 컨트롤 플레인"]
        C["클라우드 노드<br/>(웹훅·컨트롤러)"]
    end
    subgraph S1["사이트 A (공장)"]
        A1["노드"] --- A2["노드"]
    end
    subgraph S2["사이트 B (물류센터)"]
        B1["노드"] --- B2["노드"]
    end
    subgraph S3["본사 DC"]
        D1["노드"] --- D2["GPU 노드"]
    end
    CP --- C
    CP <-- DX --> S3
    CP <-- VPN --> S1
    CP <-- VPN --> S2
```

## 2.7 워크샵 실습 아키텍처

실습에서는 실제 온프레미스 대신 **별도 VPC를 "가상 온프레미스 DC"**로 사용하고, **Transit Gateway를 VPN/DX 대용**으로 씁니다.

```mermaid
flowchart LR
    subgraph EKSVPC["EKS VPC 10.0.0.0/16"]
        CP["EKS 컨트롤 플레인<br/>(Public 엔드포인트)"]
        ENI["클러스터 ENI"]
        MNG["클라우드 노드 x2<br/>VPC CNI"]
        ALB["ALB"]
    end
    TGW(("Transit Gateway<br/>= VPN/DX 역할"))
    subgraph ONP["가상 온프레미스 VPC 10.80.0.0/16"]
        N1["onprem-node-1<br/>Ubuntu 22.04<br/>Cilium"]
        N2["onprem-node-2<br/>Ubuntu 22.04<br/>Cilium"]
        EICE["EC2 Instance<br/>Connect Endpoint<br/>(SSH 점프)"]
    end
    ENI --- TGW
    MNG --- TGW
    ALB --- TGW
    TGW --- N1
    TGW --- N2
    TGW -->|"0.0.0.0/0 (중앙 집중 egress)"| NATG["EKS VPC NAT GW"]
    NATG -->|"API 443 · SSM · ECR"| CP
```

| 항목 | 값 |
|---|---|
| EKS VPC | 10.0.0.0/16 |
| Remote Node Network | 10.80.0.0/16 |
| Remote Pod Network | 10.85.0.0/16 (노드당 /25) |
| Service CIDR | 172.16.0.0/16 |

---
이전: [01. 개요](01-overview.md) · 다음: [03. 네트워크](03-networking.md)
