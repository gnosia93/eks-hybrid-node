# Amazon EKS Hybrid Nodes

온프레미스·엣지 서버를 **AWS 관리형 EKS 컨트롤 플레인**에 워커 노드로 붙이는 **EKS Hybrid Nodes**의 아키텍처 설명자료와 실습 워크샵입니다.

![](https://github.com/gnosia93/eks-hybrid-node/blob/main/images/hybrid-network-2.jpg)

* 온프레미스 (On-Premises) 대역
  * 노드(Node) 대역 (192.168.1.0/24): 하이브리드 노드의 호스트 IP (예: 192.168.1.50).
  * 파드(Pod) 대역 (10.244.1.0/24): 온프레미스 하이브리드 노드 내부에서 실행되는 파드의 IP (예: 10.244.1.10).
* AWS 클라우드 (VPC) 대역
  * VPC 및 파드(Pod) 대역 (10.0.1.0/24 등 10.0.0.0/16): AWS VPC 내 클라우드 EC2 노드와 VPC 파드가 사용하는 IP (예: 10.0.1.20).
  * EKS 파드는 VPC 네트워크 대역을 파드 IP로 사용.


### 1. Direct Routing (직접 라우팅): ###
중간 라우터와 AWS TGW가 파드 대역(10.244.1.0/24)을 직접 알고 있으므로, 캡슐화나 게이트웨이 파드 없이 파드 IP 로 클라우드와 양방향 직통 통신합니다. 클라우드(EC2) 노드 없이 온프레미스 단독 클러스터로도 완벽하게 구성할 수 있고, BGP 광고나 정적 라우팅이 가능한 CNI 라면 동작하며(AWS 지원 대상은 Cilium, Calico 는 동작하지만 AWS 지원 대상 아님), 물리 회선 대역폭만큼 성능이 그대로 나오고, 클라우드 → 온프레미스 파드 방향은 원본 IP 가 유지되어 장애 추적이 쉽다는 장점이 있습니다. 단, 온프레미스 파드 → VPC·사내망 방향은 Cilium 기본 설정에서 **노드 IP 로 SNAT** 되므로, 이 방향도 파드 IP 를 유지하려면 `ipv4NativeRoutingCIDR` 확장 또는 `ip-masq-agent` 의 `nonMasqueradeCIDRs` 에 VPC·사내 대역을 추가해야 합니다 ([11장 11.3](docs/11-cilium-deep-dive.md)). 특히 대용량 AI 데이터 전송 및 클라우드 API 파드와 온프레미스 GPU 파드 간 직접 추론 호출이 빈번한 GPU 클러스터 환경에서 병목 없이 제 성능을 낼 수 있는 가장 이상적인 방식입니다. 다만 사내 네트워크·보안 팀과 협의하여 라우팅 테이블(BGP/Static)에 파드 대역을 등록하고 방화벽 정책까지 파드 CIDR 단위로 오픈해야 하는 초기 인프라 작업이 필요하며, Static 방식은 노드 추가·교체로 노드별 파드 CIDR 이 바뀔 때마다 라우트를 다시 등록해야 합니다 ([Lab 07](workshop/labs/07-day2-operations.md)).

### 2. Overlay Gateway (오버레이 게이트웨이): ###
중간 라우터에는 노드 IP만 등록하고, 온프레미스 CNI와 AWS VPC 내 Gateway 파드 간 VXLAN(UDP 8472) 터널로 파드 패킷을 감싸서 전달해 양방향 통신을 구현합니다. 사내 라우터 설정을 전혀 건드리지 않고 **온프레미스 노드 ↔ 게이트웨이 EC2 노드 간 UDP 8472** 만 열면 양방향 파드 통신이 가능하므로 네트워크 팀 협조가 어려운 환경에서 매우 유용합니다. (AWS 쪽은 게이트웨이가 EKS VPC 라우트 테이블에 `Pod CIDR → 게이트웨이 ENI` 경로를 자동으로 쓰므로 라우트 테이블 수정 IAM 권한이 필요합니다.) 대신 클라우드에 Gateway 파드를 Active/Standby(HA)로 띄울 EC2 노드 2대(source/dest check 비활성화)가 필요하고 리더 교체 시 요청 일부가 끊기며(실측 1~2건), AWS 가 지원하는 Cilium(1.17.13-1 / 1.18.8-1 / 1.19.2-1 이상, `vtep.enabled=true`, `l7Proxy=false` → L7 정책 사용 불가)만 사용해야 합니다. 또한 클라우드 ↔ 온프레미스 파드 간 트래픽이 모두 Active Gateway 1대를 거쳐가므로 해당 EC2의 네트워크 성능이 전체 대역폭의 상한선이 되어 대용량 AI 학습 데이터나 모델 가중치를 주고받는 GPU 워크로드에서는 심각한 병목이 발생할 수 있으며, VXLAN 헤더(50바이트) 추가로 인한 MTU 조정과 터널 구간의 트러블슈팅 복잡도까지 고려해야 합니다.

### 3. Node-level Masquerade (노드 레벨 마스커레이드): ###
중간 라우터와 AWS TGW에는 기존 노드 IP 대역만 등록해 두고, 온프레미스 파드가 외부로 나갈 때 노드의 IP로 출발지 주소를 변환(SNAT)하여 통신하는 방식입니다. 사내 라우팅 테이블 변경이나 별도의 클라우드 EC2 게이트웨이 구축 없이 CNI의 기본 설정만으로 가장 빠르고 단순하게 구성할 수 있으며, 여러 클러스터 간 파드 IP 대역이 중복되어도 충돌 없이 외부(AWS S3, RDS, 사내망 등)에서 대용량 학습 데이터를 다운로드할 수 있다는 장점이 있습니다. 다만 외부에서 온프레미스 파드 IP로 먼저 접근하는 인바운드(Inbound) 직접 통신이 불가능해 클라우드 내 API/전처리 파드에서 온프레미스 GPU 추론 파드로 직접 요청을 쏘는 양방향 연동이나 ALB/NLB IP 타겟 등록이 불가능하며(대안: NodePort + 노드 IP 를 IP 타깃으로 등록 — 인스턴스 타깃은 EC2 전용이라 불가, 노드 IP 경로인 `kubectl exec/logs` 는 동작), 특히 **EKS 컨트롤 플레인도 하이브리드 파드에 닿지 못해 하이브리드 노드의 웹훅·APIService(ALB Controller, cert-manager, metrics-server 등)가 실패**하므로 이들을 띄울 클라우드(EC2) 노드가 사실상 필요하고, 외부 서버 로그에 개별 파드 IP가 아닌 호스트 노드 IP만 기록되어 파드 단위의 접근 제어 및 트래픽 추적이 어렵다는 단점을 고려해야 합니다.


> 🧪 세 방식을 워크샵에서 직접 비교할 수 있습니다 → [Lab 09](workshop/labs/09-routing-modes.md): Direct Routing(① BGP · ② Static), Overlay Gateway(③ VXLAN gateway), Node-level Masquerade(④ 라우팅 안 함)

## 📚 설명자료 (`docs/`)

| # | 문서 | 내용 |
|---|---|---|
| 01 | [개요](docs/01-overview.md) | 정의, 필요성, 사용 사례, Outposts/EKS Anywhere 비교, 과금, 지원 범위 |
| 02 | [아키텍처](docs/02-architecture.md) | 전체 구조, 책임 분담, 조인 시퀀스, 노드 내부 구성, 트래픽 흐름, 배포 패턴 |
| 03 | [네트워크 설계](docs/03-networking.md) | CIDR, 연결(VPN/DX), 라우팅, Pod 라우팅(BGP), CNI, 방화벽 포트, 엔드포인트, LB, DNS |
| 04 | [보안 / IAM](docs/04-security-iam.md) | SSM vs IAM Roles Anywhere, Hybrid Role, Access Entry, 보안 통제, Pod Identity |
| 05 | [nodeadm 과 노드 수명주기](docs/05-nodeadm-lifecycle.md) | install/init/upgrade/uninstall/debug, NodeConfig, 업그레이드 전략 |
| 06 | [운영](docs/06-operations.md) | 애드온 호환성, 관측성, 스토리지, 단절 시 동작, 트러블슈팅, Best Practices |
| 07 | [**온프레미스 설치 체크리스트**](docs/07-onprem-checklist.md) | **네트워크·보안·서버** 단 고려사항/주의사항/체크리스트, Go-Live 테스트, 흔한 실수 TOP 10 |
| 08 | [Transit Gateway](docs/08-transit-gateway.md) | TGW 개념(첨부/연관/전파), Hybrid Nodes 라우팅, TGW vs VGW vs Peering, 설계 패턴, **워크샵에서 테스트 불가한 부분** |
| 09 | [VPN vs Direct Connect](docs/09-connectivity-vpn-vs-dx.md) | 두 방식 비교, Hybrid Nodes 관점 차이, **추천 연결 아키텍처 A~D**, 선택 가이드 |
| 10 | [온프레미스 인터넷 직접 수신](docs/10-onprem-ingress.md) | AWS/ELB 미경유 인그레스, Cilium LB IPAM + BGP, DMZ 아키텍처, ELB 대체 체크리스트, 페일오버 패턴 |
| 11 | [Cilium 심화](docs/11-cilium-deep-dive.md) | eBPF 구조, IPAM, 라우팅 모드(VXLAN/Native), BGP 운영, KPR, NetworkPolicy/Hubble, **성능 벤치마크·튜닝** |
| 12 | [Access Entry / Pod Identity / IRSA](docs/12-access-entry-pod-identity-irsa.md) | 클러스터 인증·인가, 노드 조인 권한, Pod → AWS 자격증명, 하이브리드 노드 고려사항 |
| 13 | [CNI 의 역할과 종류](docs/13-cni-overview.md) | CNI 스펙·호출 흐름, CNI 의 역할, 라우팅 방식, 주요 CNI 비교, Hybrid Nodes 에서의 선택 |
| 14 | (비권장·참고) [SNAT(Node-level Masquerade) 가이드](docs/14-snat-masquerade-guide.md) | SNAT 방식에서 되는 것/안 되는 것(웹훅, ClusterIP/DNS, Prometheus scrape), **우회 방법**(hostNetwork·EndpointSlice·NLB), SNAT vs BGP 판단 기준 |
| 15 | (비권장·참고) [온프렘 hostNetwork Ingress](docs/15-onprem-hostnetwork-ingress.md) | Ingress 컨트롤러가 Pod IP 로 보내는 이유, 프록시형 Ingress 를 온프렘에 hostNetwork 로 배치하는 **아키텍처**, 구성·방화벽·주의사항 |

📊 **발표자료**: [pptx/EKS-Hybrid-Nodes.pptx](pptx/EKS-Hybrid-Nodes.pptx) (생성: `cd pptx/build && npm install && npm run build`, 디자인·QA 가이드: `.claude/skills/pptx`)

## 🎓 Advanced (`docs/advanced/`)

설계를 넘어 **구축·장애 분석·대규모 운영** 단계를 다룹니다. → [Advanced 소개](docs/advanced/README.md)

| # | 문서 | 내용 |
|---|---|---|
| A1 | [장애 분석 실전](docs/advanced/01-troubleshooting.md) | 증상별 점검 순서, tcpdump · Hubble · `cilium-dbg` 로 패킷 따라가기, MTU 테스트 |
| A2 | [BGP 운영](docs/advanced/02-bgp-operations.md) | 피어링 설계, prefix 필터, AWS 경로 한도·요약, 수렴 시간·Graceful Restart |
| A3 | [eBPF / Cilium 내부 구조](docs/advanced/03-ebpf-internals.md) | 훅 위치, BPF 맵, Identity 기반 정책, 패킷 경로 |
| A4 | [대규모 · 멀티 사이트 운영](docs/advanced/04-large-scale-operations.md) | 클러스터 분할 전략, 업그레이드 웨이브, 용량 계획, 단절 전제 설계 |

## 🛠 워크샵 (`workshop/`)

AWS 계정 하나로 **가상 온프레미스(VPC) + Transit Gateway** 를 만들어 전체 과정을 실습합니다. → [워크샵 시작하기](workshop/README.md)

| Lab | 내용 |
|---|---|
| 00 | 사전 준비 |
| 01 | Terraform 으로 EKS(Remote Network) + 가상 온프레미스 + TGW 배포 |
| 02 | Hybrid Role · Access Entry · SSM 하이브리드 활성화 |
| 03 | nodeadm 으로 노드 조인 |
| 04 | Cilium 설치 + Pod CIDR 라우팅 |
| 05 | 하이브리드/클라우드 워크로드 배치, 크로스 환경 통신 |
| 06 | AWS Load Balancer Controller + ALB → 온프레미스 Pod |
| 07 | Day-2: 진단, 라우트 누락·회선 단절 실험, 노드 교체/업그레이드 |
| 09 | (선택) Pod 네트워크 라우팅 4가지 방식 비교: BGP(FRRouting) · Static · VXLAN gateway · 라우팅 안 함 |
| 08 | 정리 |

## ⚠️ 참고

- 내용은 작성 시점 기준이며, 지원 OS·K8s 버전·Cilium 버전·애드온 호환성은 변경될 수 있습니다. 실제 도입 전에는 [공식 문서](https://docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-overview.html)를 확인하세요.
- 워크샵은 EC2 를 하이브리드 노드로 사용합니다. 이것은 **학습용**이며 프로덕션 지원 구성이 아닙니다.

## 🔗 참고 자료

- [Use your on-premises infrastructure in Amazon EKS clusters with Amazon EKS Hybrid Nodes (AWS Blog)](https://aws.amazon.com/ko/blogs/aws/use-your-on-premises-infrastructure-in-amazon-eks-clusters-with-amazon-eks-hybrid-nodes)
- https://docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-gateway-overview.html
