# 클라우드 네이티브 네트워킹 및 AWS EKS VPC CNI · Cilium 종합 가이드

BGP 기초부터 Kubernetes·AWS EKS 의 핵심 네트워크 아키텍처(**Amazon VPC CNI**, **Cilium eBPF**, **IP 확장 전략**, **AWS Nitro 하드웨어 구현 원리**, **`kube-proxy` 모드 비교**)까지 실무 관점에서 정리한 가이드입니다. 그림은 [readme.md](readme.md) 를 참고하세요.

---

## 1. BGP (Border Gateway Protocol)

**BGP**는 서로 다른 네트워크(자율 시스템, AS) 간에 데이터 패킷이 이동할 최적의 경로를 찾아주는 **인터넷의 핵심 라우팅 프로토콜**입니다.

### 1.1 역할과 핵심 개념
* **AS (Autonomous System, 자율 시스템):** 하나의 관리자(기관이나 기업) 아래에서 동일한 라우팅 정책으로 운영되는 네트워크 집단입니다. 각 AS는 고유한 번호(**ASN**)를 부여받습니다.
* **BGP의 역할:** OSPF나 RIP 같은 내부 라우팅 프로토콜(IGP)이 '한 건물 내부의 길 안내'를 담당한다면, BGP(EGP, 외부 게이트웨이 프로토콜)는 **'도시와 도시를 연결하는 고속도로 안내'** 역할을 합니다.

### 1.2 작동 원리
1. **피어링 (Peering):** 인접한 AS의 라우터(BGP Speaker)끼리 TCP(포트 179) 연결을 맺고 이웃(Neighbor)이 됩니다.
2. **경로 정보 교환:** 자신이 도달할 수 있는 IP 주소 대역(Prefix)과 그곳까지 가는 경로 정보를 이웃에게 알립니다.
3. **최적 경로 선택:** 여러 경로 중 라우팅 정책, AS 통과 횟수(AS-Path), 비용 등을 종합적으로 계산해 가장 좋은 경로를 라우팅 테이블에 등록합니다.
4. **상태 유지:** 연결이 끊어지지 않았는지 주기적으로 `Keepalive` 메시지를 주고받으며 확인합니다.

### 1.3 eBGP vs iBGP 비교

| 구분 | eBGP (External BGP) | iBGP (Internal BGP) |
| :--- | :--- | :--- |
| **연결 대상** | **서로 다른 AS** 간의 라우터 연결 | **동일한 AS** 내부의 라우터 간 연결 |
| **주요 목적** | 외부 네트워크로 나가는 경로 교환 | 외부에서 받은 경로 정보를 내부 전체에 전파 |
| **특징** | 경로를 넘길 때 자신의 AS 번호를 추가함 | 루프(무한 반복) 방지를 위해 받은 경로를 다른 iBGP 이웃에게 재전달하지 않음 |

### 1.4 주요 특징 및 보안 이슈
* **경로 벡터(Path Vector) 방식:** 목적지까지 거쳐가야 할 AS 번호들의 목록(AS-Path)을 기록하여 라우팅 루프를 원천 차단합니다.
* **정책 기반 라우팅:** 통신사 간의 계약 관계, 트래픽 비용, 보안 정책 등에 따라 관리자가 의도적으로 특정 경로를 우선하거나 차단할 수 있습니다.
* **BGP 하이재킹과 RPKI:** 상호 신뢰 기반 설계로 인해 잘못된 경로 전파 시 트래픽 탈취나 대규모 장애가 발생할 수 있으며, 이를 막기 위해 암호화 서명 검증 기술인 **RPKI**가 도입되고 있습니다.

---

## 2. Cilium (eBPF 기반 쿠버네티스 네트워킹 및 보안)

**Cilium(실리움)**은 리눅스 커널 기술인 **eBPF**를 기반으로 쿠버네티스와 클라우드 네이티브 환경의 **네트워킹, 보안, 관측성(Observability)을 통합 제공하는 오픈소스 플랫폼**이며, CNCF 졸업(Graduated) 프로젝트입니다.

### 2.1 핵심 원리: eBPF
* **커널 레벨 직접 실행:** 운영체제 커널 소스 코드를 수정하거나 재부팅하지 않고도, 커널 내부에서 안전하게 샌드박스 프로그램을 실행할 수 있게 해주는 기술입니다.
* **병목 현상 제거:** 기존 `iptables`의 순차 탐색 대신 eBPF 해시 맵으로 서비스를 O(1) 조회합니다. 소켓 LB 는 `connect()` 시점에 서비스 주소를 변환하고, XDP 는 NodePort/LB 트래픽을 드라이버 단에서 가속합니다. (커널 TCP/IP 스택 전체를 건너뛰는 것은 아닙니다.)

### 2.2 3대 핵심 기능
1. **고성능 네트워킹 (Networking):**
   * `kube-proxy`를 완전히 대체하여 eBPF 해시 테이블로 트래픽을 분산합니다.
   * **클러스터 메시(Cluster Mesh)**로 다중 클러스터를 단일 망처럼 연결하며, **BGP** 기능을 내장해 온프레미스 라우터와 직접 연동됩니다.
2. **ID 기반 보안 (Security):**
   * IP 주소가 아닌 파드의 레이블(Label) 기반 **신원(Identity)**으로 보안 정책을 적용합니다.
   * L3/L4뿐만 아니라 **L7(HTTP 경로, gRPC 메서드, Kafka 토픽, DNS 도메인)** 단위로 트래픽을 정밀 제어하며, **WireGuard / IPsec** 기반 투명한 암호화를 지원합니다.
3. **강력한 관측성 (Observability - Hubble):**
   * 커널 레벨에서 패킷 흐름을 추적해 실시간 서비스 맵을 그려주고, 패킷 유실(Drop) 원인을 즉시 파악할 수 있습니다.
* **사이드카 없는 서비스 메시 (Sidecarless Service Mesh):** 파드마다 프록시(Envoy)를 붙이지 않고 eBPF 커널과 노드 단위 프록시를 활용해 리소스 비용을 획기적으로 절감합니다.

### 2.3 기존 CNI와 비교

| 비교 항목 | 기존 방식 (iptables 기반) | Cilium (eBPF 기반) |
| :--- | :--- | :--- |
| **패킷 처리 경로** | 리눅스 네트워크 스택 전체 통과 (`iptables` 순차 탐색) | `iptables` 체인 없이 eBPF 맵 조회 (소켓 LB 는 `connect()` 시점 주소 변환, XDP 는 NodePort 가속) |
| **확장성** | 서비스/파드 증가 시 규칙 탐색 시간 급증 | 해시 테이블 기반으로 규모가 커져도 일정한 속도 유지 |
| **보안 정책 기준** | 주로 IP 주소 및 포트 기반 (L3/L4) | 파드 신원(Identity) 및 HTTP/DNS/gRPC 기반 (L3~L7) |
| **모니터링** | 별도 툴 설치 필요, 패킷 드롭 원인 파악 난해 | **Hubble**을 통한 L3~L7 실시간 트래픽 시각화 내장 |

---

## 3. Amazon VPC CNI 상세 구조 및 핵심 기능

**Amazon VPC CNI**는 Amazon EKS에서 파드(Pod)에 **AWS VPC의 실제 IP 주소를 직접 할당**해 주는 AWS 공식 CNI 플러그인입니다. 오버레이(VXLAN) 캡슐화 없이 파드가 EC2와 동일한 VPC 서브넷의 일원으로 동작합니다.

### 3.1 핵심 구성 요소 (`aws-node` DaemonSet)
* **`ipamd` (IP Address Manager Daemon):** EC2 워커 노드에 탄력적 네트워크 인터페이스(**ENI**)를 연결하고, 미리 여유 IP(**Warm Pool**)를 로컬에 캐싱해 파드 생성 시 AWS API 대기 없이 즉시 IP를 배정합니다.
* **CNI 바이너리 (`aws-cni`):** `kubelet` → 컨테이너 런타임(containerd) 호출 시 파드의 네트워크 네임스페이스, 가상 이더넷 쌍(`veth`), 호스트 라우팅 테이블을 구성합니다.

### 3.2 주요 특징 및 장단점
* **장점:**
  * 오버레이 캡슐화가 없는 네이티브 L3 라우팅으로 **초저지연(Low Latency)** 제공
  * **파드 단위 AWS 보안 그룹(Security Groups for Pods)**, VPC Flow Logs, ALB/NLB IP 타겟 모드와 100% 네이티브 연동
  * AWS 관리형 애드온으로 설치·업그레이드 및 공식 기술 지원 보장
* **한계:**
  * EC2 인스턴스 타입별 최대 ENI 및 IP 슬롯 개수 제한에 영향을 받음
  * 서브넷 설계 미흡 시 대규모 오토스케일링 과정에서 VPC IP 고갈 위험 존재

---

## 4. Amazon VPC CNI 내장 eBPF 기반 Network Policy

최신 Amazon VPC CNI(v1.14.0+)는 별도의 서드파티 CNI(Calico 등) 없이도 쿠버네티스 표준 `NetworkPolicy`를 처리하는 **AWS 자체 개발 eBPF 보안 엔진**을 내장하고 있습니다.

* **동작 원리:** 애드온 설정에서 `enableNetworkPolicy: "true"`를 활성화하면, `aws-node` 내 **Network Policy Agent**가 파드의 가상 인터페이스(`veth`) 송수신 지점(**TC Ingress/Egress Hook**)에 eBPF 바이트코드 필터를 자동 부착하고 허용 규칙을 커널 **eBPF 맵(Map)**에 O(1) 조회 구조로 동기화합니다.
* **운영 편의성:** 최초 1회 애드온 활성화 이후에는 사용자가 표준 `NetworkPolicy` YAML만 배포하면 eBPF 로딩, 맵 갱신, 파드 IP 변경 추적이 100% 자동 처리됩니다. (단, 화이트리스트 방식이므로 `kube-dns` 53번 포트 Egress 허용 누락에 주의)
* **범위 비교:**
  * **AWS 내장 eBPF Policy:** 표준 `NetworkPolicy` 기반 **L3/L4(IP, CIDR, 포트)** 제어에 최적화 (가볍고 별도 설치 불필요)
  * **Cilium Policy:** **L3~L7(HTTP 경로, DNS 도메인, gRPC)** 정밀 제어 및 Hubble 실시간 드롭 시각화 필요 시 적합

---

## 5. IP 확장 및 고갈 방지: Prefix Delegation vs Custom Networking

EC2 인스턴스의 ENI/IP 제한과 VPC 서브넷 IP 고갈 문제를 해결하기 위한 두 가지 핵심 전략입니다.

### 5.1 기능 비교표

| 비교 항목 | Prefix Delegation (접두사 위임) | Custom Networking (커스텀 네트워킹) |
| :--- | :--- | :--- |
| **해결하는 병목** | **단일 EC2 노드의 ENI/IP 슬롯 부족**<br>(인스턴스당 최대 파드 수 극대화) | **VPC 서브넷 전체의 IP 고갈**<br>(기존 회사 VPC 서브넷 대역이 좁은 경우) |
| **작동 방식** | ENI 슬롯 1개당 개별 IP 대신 **`/28` 블록(연속 IP 16개)**을 통째로 할당 | 노드는 기존 서브넷(`eth0`), 파드는 **보조 CIDR(Secondary CIDR) 서브넷(`eth1`)** 사용 |
| **IP 대역** | 노드와 **동일한 서브넷** IP 사용 | 노드와 **분리된 별도 서브넷** IP 사용 (주로 `100.64.0.0/16` 등 RFC 6598 대역) |
| **활성화 설정** | `ENABLE_PREFIX_DELEGATION=true` | `AWS_VPC_K8S_CNI_CUSTOM_NETWORK_CFG=true` + 가용영역(AZ)별 `ENIConfig` CRD |
| **주요 주의사항** | `/28`(16개) 단위로 할당하므로 서브넷 크기가 최소 `/24` 이상이어야 파편화 방지 | Primary ENI(`eth0`)를 파드가 못 쓰므로 **Prefix Delegation과 함께 켜야** 파드 수용량 유지 |

### 5.2 EC2 인스턴스별 ENI 제한 및 최대 파드 수 (`max-pods`) 변화
파드 1개당 ENI 1개가 붙는 것이 아니라, **1개의 ENI(가상 랜카드) 안에 여러 개의 IP 슬롯**이 들어갑니다. (단, 파드별 AWS 보안 그룹 기능 사용 시에만 Trunk/Branch ENI가 1:1 매핑됨)

| 인스턴스 타입 | 최대 ENI 수 | ENI당 IP 슬롯 수 | 기본 모드 최대 파드 수 | Prefix Delegation 최대 파드 수 |
| :--- | :---: | :---: | :---: | :---: |
| **`t3.medium`** (2 vCPU, 4GB) | 3개 | 6개 | **17개** (`3 × 5 + 2`) | **110개** (이론상 242개, 상한 적용) |
| **`m5.large`** (2 vCPU, 8GB) | 3개 | 10개 | **29개** (`3 × 9 + 2`) | **110개** (이론상 434개, 상한 적용) |
| **`c6i.xlarge`** (4 vCPU, 8GB) | 4개 | 15개 | **58개** (`4 × 14 + 2`) | **110개** (이론상 898개, 상한 적용) |
| **`m6i.2xlarge`** (8 vCPU, 32GB) | 4개 | 15개 | **58개** (`4 × 14 + 2`) | **110개** (이론상 898개, 상한 적용) |

* 기본 모드: `ENI 수 × (ENI당 IP − 1) + 2` / Prefix 모드 이론값: `ENI 수 × (ENI당 IP − 1) × 16 + 2` (`+2` 는 노드 IP 를 쓰는 hostNetwork 파드 몫 — `aws-node`, `kube-proxy`)
* EKS 권장 상한: **vCPU 30개 미만 인스턴스는 110, 30개 이상은 250** (예: `m6i.8xlarge` 32 vCPU → 250)

### 5.3 기존 운영 클러스터의 Custom Networking 무중단 마이그레이션 절차
1. **VPC 보조 CIDR 및 파드 전용 서브넷 생성:** 기존 VPC에 `100.64.0.0/16` 등을 추가하고 가용영역(AZ)별 프라이빗 서브넷 및 NAT Gateway 라우팅을 구성합니다. (서비스 영향 없음)
2. **`ENIConfig` 배포 및 옵션 활성화:** AZ별 `ENIConfig` YAML 적용 후 `AWS_VPC_K8S_CNI_CUSTOM_NETWORK_CFG=true`를 켭니다. (기존 노드는 기존 IP를 유지하며 정상 동작)
3. **방화벽/보안 그룹 사전 허용:** 같은 VPC 내 RDS/ElastiCache 보안 그룹 인바운드에 새 파드 대역(`100.64.0.0/16`)을 미리 허용합니다. (외부 통신은 노드 IP로 SNAT 됨)
4. **신규 노드 그룹 추가 및 롤링 교체:** Prefix Delegation이 적용된 신규 노드 그룹을 생성한 뒤, 구형 노드를 순차적으로 `Cordon` 및 `Drain`하여 파드를 무중단 이관 후 구형 노드 그룹을 삭제합니다.

---

## 6. ENI 하드웨어 구현 원리 (AWS Nitro) 및 아키텍처 해석

* **ENI의 정체:** ENI는 VM이 아니라 EC2 본체(VM)의 PCIe 슬롯에 탈부착되는 **가상 랜카드(NIC)**입니다.
* **하드웨어 구현 원리 (AWS Nitro Card for VPC):**
  * 물리 호스트 메인보드에 장착된 전용 ASIC 칩(**Nitro VPC 카드**)이 **SR-IOV** 기술을 통해 물리 네트워크 인터페이스를 가상 기능(VF)으로 쪼개어 하이퍼바이저를 우회(Zero-Copy)해 EC2(ENA 드라이버)에 직접 연결합니다.
  * 보안 그룹 검사, VPC 오버레이 캡슐화(AWS 내부 매핑 서비스 기반), 인스턴스 간 암호화가 소프트웨어 CPU가 아닌 **Nitro 전용 하드웨어 칩**에서 처리됩니다.
* **아키텍처 다이어그램 해석 (논리적 뷰 vs 물리적 뷰):**
  * AWS 다이어그램에서 EC2는 '노드 서브넷'에, 파드는 '파드 서브넷'에 따로 그려진 것은 **논리적 IP 소속 및 라우팅 기준**으로 표현했기 때문입니다.
  * **실제 물리적 배치**에서는 단일 EC2 워커 노드 안에 노드 서브넷용 메인 랜카드(`eth0`)와 파드 서브넷용 보조 랜카드(`eth1`)가 동시에 꽂혀 있으며, 모든 파드 컨테이너는 그 EC2 노드의 CPU/메모리 위에서 실행됩니다.

---

## 7. AWS VPC CNI vs Cilium 비교 및 규모별 추천 전략

**AWS VPC CNI**는 파드에 AWS VPC 실제 IP를 부여해 AWS 인프라와의 네이티브 통합과 단순성에 집중한 플러그인이며, **Cilium**은 고성능 라우팅, L7 보안, 관측성을 제공하는 범용 클라우드 네이티브 CNI입니다.

### 7.1 핵심 차이점 비교

| 비교 항목 | AWS VPC CNI | Cilium |
| :--- | :--- | :--- |
| **네트워크 방식** | **네이티브 VPC 라우팅** (파드가 VPC 서브넷 IP 직접 사용) | **오버레이(VXLAN/Geneve)** 또는 **AWS ENI 모드** 선택 가능 |
| **IP 소비 및 한계** | 파드마다 VPC IP 소모 (대규모 클러스터에서 IP 고갈 위험) | 오버레이 모드 사용 시 독립적인 대역(CIDR)으로 IP 고갈 해결 |
| **AWS 네이티브 연동** | **매우 뛰어남** (파드별 AWS 보안 그룹, VPC Flow Logs 직접 적용) | 기본 오버레이 모드에서는 파드 단위 AWS 보안 그룹 적용 불가 |
| **보안 정책 (Policy)** | L3/L4(IP, 포트) 중심 (최신 버전은 내장 eBPF 엔진 사용) | **L3~L7 정밀 제어** (HTTP 경로, DNS, gRPC 단위 통제 가능) |
| **관측성 (모니터링)** | 기본적인 VPC Flow Logs 수준 | **Hubble**을 통한 실시간 L3~L7 서비스 맵 및 패킷 드롭 원인 추적 |
| **환경 지원 및 종속성** | AWS EKS 전용 (AWS 공식 기술 지원 보장) | 멀티 클라우드, 온프레미스 등 모든 쿠버네티스 환경 지원 |

### 7.2 클러스터 규모별 추천 CNI 구성 가이드

| 클러스터 규모 | 추천 구성 방식 | 선정 이유 및 핵심 포인트 | 주요 주의사항 (트레이드오프) |
| :--- | :--- | :--- | :--- |
| **소규모**<br>(노드 1~20대,<br>파드 500개 미만) | **AWS VPC CNI 단독**<br>(기본 설정) | • EKS 기본 애드온이라 별도 운영 부담 없음<br>• 파드별 AWS 보안 그룹 적용 용이<br>• AWS 공식 기술 지원 보장 | • 작은 EC2 인스턴스 사용 시 파드 밀도 제한<br>• 세밀한 네트워크 가시성(Hubble) 부족 |
| **중규모**<br>(노드 20~100대,<br>파드 500~3,000개) | **AWS VPC CNI**<br>(Prefix Delegation / Custom Networking)<br>**+ `nftables` 또는 Cilium Chaining** | • Prefix 모드(/28 단위 할당)로 IP 부족 1차 해소<br>• 기존 VPC 네트워크 구조와 낮은 지연 시간 유지<br>• `kube-proxy` `nftables` 모드로 서비스 병목 예방, 또는 **Cilium(Hubble)**으로 트래픽 시각화 및 보안 강화 | • Chaining 모드에서는 Cilium의 일부 고급 기능(투명 암호화, 일부 L7 제어 등) 제한 |
| **대규모**<br>(노드 100~500대,<br>파드 3,000~15,000개) | **Cilium 단독**<br>(AWS ENI 모드 또는<br>Overlay 모드 선택) | • **kube-proxy 완전 대체**로 대규모 서비스 라우팅 병목 제거<br>• L7 정밀 보안 정책 및 WireGuard 노드 간 암호화<br>• Multi-AZ 트래픽 최적화 가능 | • AWS 관리형 애드온이 아니므로 CNI 업그레이드 및 장애 대응을 직접 운영해야 함 |
| **초대규모 / 멀티클라우드**<br>(노드 500대 이상,<br>파드 15,000개 이상) | **Cilium 단독**<br>(Overlay 모드 +<br>Cluster Mesh) | • VPC IP 대역 고갈 문제 **원천 차단** (독립 CIDR 사용)<br>• 초당 수백만 패킷 처리 시에도 일정한 eBPF 성능 유지<br>• 여러 EKS 클러스터 및 온프레미스(BGP) 단일 망 통합 | • 오버레이 캡슐화(VXLAN/Geneve)로 인한 미세한 네트워크 오버헤드(MTU 튜닝 필요)<br>• 파드 단위 AWS 보안 그룹 사용 불가 |

> ⚠️ **EKS 에서 Cilium Overlay 모드 주의:** Overlay Pod CIDR 은 VPC 에서 라우팅되지 않으므로 EKS 컨트롤 플레인이 Pod IP 에 닿지 못합니다. 웹훅·APIService(metrics-server 등)처럼 컨트롤 플레인 → Pod 경로가 실패하므로, 웹훅 Pod 를 `hostNetwork` 로 띄우거나 Pod CIDR 을 라우팅해야 합니다 (하이브리드 노드의 Pod CIDR 라우팅 문제와 같은 원리, [Lab 09](../workshop/labs/09-routing-modes.md)).

---

## 8. `kube-proxy` 동작 모드 (`iptables` vs `IPVS` vs `nftables` vs `Cilium`)

EKS 클러스터의 기본 네트워크 구성은 **`AWS VPC CNI` (파드 IP 할당 및 L3 네이티브 라우팅 + eBPF 보안 정책)** 위에 **`kube-proxy` (`iptables` 기본 모드)**가 올라간 형태입니다.

파드 IP끼리 직접 통신할 때는 `iptables`를 거치지 않아 병목이 없으나, **서비스(`ClusterIP`) 호출 시 신규 연결의 첫 패킷(SYN)**은 라우팅 규칙을 탐색해 목적지 파드를 결정(DNAT)해야 합니다. (후속 패킷은 Conntrack 캐시 통과)

### 8.1 주요 모드별 아키텍처 및 성능 비교

| 비교 항목 | `kube-proxy` (`iptables`, 기본값) | `kube-proxy` (`IPVS`, 폐기 예정) | `kube-proxy` (`nftables`, 차세대 표준) | Cilium (`kube-proxy` 대체) |
| :--- | :--- | :--- | :--- | :--- |
| **데이터 구조 / 탐색** | 순차 리스트 / **O(N)** | 해시 테이블 / **O(1)** | 해시 Set/Map / **O(1)** | eBPF 해시 맵 / **O(1)** |
| **규칙 갱신 방식** | `iptables-restore` 일괄 반영 (1.28+ 는 변경분만 부분 동기화, 규칙이 수만 줄이면 여전히 수 초) | 개별 시스템 콜 (일괄 갱신 불가) | **원자적 일괄(Batch) 업데이트** | 원자적 eBPF 맵 즉시 갱신 |
| **커뮤니티 동향** | 하위 호환용 기본값 유지 | **K8s v1.35 공식 폐기(Deprecated)** | **EKS 1.33+ 정식(GA) 지원** (수동 활성) | 대규모 고성능 환경의 표준 |
| **패킷 처리 경로** | 커널 네트워크 스택 전체 통과 | 커널 스택 전체 통과 (`iptables` 혼용) | 커널 넷필터 스택 통과 (단일 엔진) | **소켓 LB: `connect()` 시점에 서비스 주소 변환** (패킷별 DNAT·`iptables` 체인 없음, TCP/IP 스택 자체는 통과) |

### 8.2 IPVS 모드가 폐기(Deprecated)되는 이유
쿠버네티스 공식 커뮤니티(SIG Network)는 v1.35부터 `kube-proxy`의 IPVS 모드를 공식 폐기 수순으로 밟고 있습니다.
1. **여전히 `iptables`에 의존:** SNAT, 마스커레이딩 등 나머지 기능을 위해 뒤단에서 `iptables`와 `ipset`을 함께 써야 하는 반쪽짜리 구조입니다.
2. **일괄 업데이트 불가 및 기술 부채:** 커널 IPVS API는 원자적 일괄 업데이트(Batch Update)가 불가능하고 코드 구조가 달라 유지보수 비용이 큽니다.
3. **로드밸런싱 알고리즘 실효성 부족:** 노드마다 분산 실행되는 `kube-proxy` 특성상 최소 연결(`lc`) 등의 정교한 알고리즘이 단순 랜덤 분배 대비 실질적인 이점이 거의 없습니다.
4. **완벽한 대안(`nftables`) 등장:** 차세대 리눅스 패킷 처리 엔진인 `nftables` 모드가 O(1) 해시 맵 조회와 원자적 일괄 업데이트를 단일 엔진으로 깔끔하게 지원합니다.

### 8.3 서비스 규모별 성능 수치 (참고치)

> 아래 비교는 **상대적 경향**이며, 수치는 출처가 확인된 것만 [출처 번호]와 함께 적었습니다. 커널·인스턴스·워크로드에 따라 크게 달라집니다. 실제 판단은 [10.3](#103-현재-클러스터-iptables-병목-진단-지표) 의 지표로 직접 측정하세요.

| 비교 지표 | `kube-proxy` (`iptables` 모드) | `kube-proxy` (`IPVS` 모드) | Cilium (`kube-proxy` 대체 / eBPF) |
| :--- | :--- | :--- | :--- |
| **데이터 구조** | 순차 리스트 (Sequential List) | 해시 테이블 (Hash Table) | eBPF 맵 (Hash Table) |
| **경로 탐색 시간 복잡도** | **O(N)** (서비스가 늘어날수록 선형적으로 느려짐) | **O(1)** (서비스 수와 무관하게 일정) | **O(1)** (커널 eBPF 해시 맵 즉시 조회) |
| **대규모 서비스 규칙 갱신** | 느림 – 규칙 추가 시 전체 목록을 교체하는 구조로, **서비스 2만 개(규칙 16만 개) 설치에 총 5시간** 사례 [1]. 1.28+ 는 변경분만 부분 동기화 [2] | 빠름 (증분 업데이트 가능) | 빠름 – 개별 서비스 변경만 반영 [3] |
| **대규모 서비스 CPU 부하** | 가장 높음 – **서비스 1만 개(백엔드 10만 개)에서 CPU 증가 ≈ 코어의 35%** [4] | 중간 – 같은 조건에서 **≈ 코어의 8%** [4] | 가장 낮음 (`iptables`/netfilter 체인 우회, 출처 수치 없음) |
| **평균 지연 시간 (P99 Latency)** | 가장 높음 (서비스 규모에 비례해 꼬리 지연 급증) | 중간 (넷필터 및 연결 추적 오버헤드 존재) | **가장 낮음** – 서비스 수와 무관하게 일정 [3] |
| **로드밸런싱 및 가속** | 랜덤(확률 기반)만 지원 | 라운드 로빈, 최소 연결 등 다양함 | **XDP(드라이버 레벨) + DSR** 및 소켓 레벨 직결 지원 |

**출처**
1. Cilium 블로그, "Why is the kernel community replacing iptables with BPF?" (2018-04-17) – Huawei KubeCon EU 2017 발표 "Scale Kubernetes to Support 50,000 Services" 인용: https://cilium.io/blog/2018/04/17/why-is-the-kernel-community-replacing-iptables (발표 영상: https://www.youtube.com/watch?v=4-pawkiazEg)
2. KEP-3453 "Minimize iptables-restore input size" (v1.28 GA): https://github.com/kubernetes/enhancements/tree/master/keps/sig-network/3453-minimize-iptables-restore
3. Cilium 1.6 릴리스 블로그 (2019-08-20) – kube-proxy(iptables) 대비 eBPF 서비스 지연 비교, "the eBPF service implementation does not depend on number of services": https://cilium.io/blog/2019/08/20/cilium-16/
4. Tigera 블로그, "Comparing kube-proxy modes: iptables or IPVS?" (2019-04-18) – 조건: 1,000 req/s, 서비스당 파드 10개, keepalive 없음(요청마다 새 연결, 최악 조건): https://www.tigera.io/blog/comparing-kube-proxy-modes-iptables-or-ipvs/

---

## 9. 벤치마크 테스트 조건 및 AWS EKS(Nitro) 실측 인사이트

### 9.1 Cilium 공식 CNI 벤치마크 조건
* **출처:** Cilium Docs – CNI Performance Benchmark (Cilium 1.9.6 / Calico 3.17.3 기준): https://docs.cilium.io/en/stable/operations/performance/benchmark/
* **하드웨어:** 100Gbit/s 로 직결(back-to-back)한 베어메탈 2대 (AMD Ryzen 9 3950X 16C/32T, 128GB RAM, Intel E810-CQDA2 100Gbps NIC, Linux 5.10 LTS 커널)
* **측정 도구 (`netperf`):**
  * `TCP_RR`: 단일 연결에서 작은 패킷 왕복으로 순수 지연 시간(Latency) 및 초당 요청 처리량 측정
  * `TCP_CRR`: 매 요청마다 TCP 연결 수립·해제를 반복하여 새 연결 처리 효율 측정
  * `TCP_STREAM`: 대용량 단방향 스트림으로 100Gbps 대역폭 처리량 및 CPU 사용률 측정
* **주의사항:** 공개된 결과에는 VXLAN 터널 모드 결과가 없습니다(재현 방법에만 터널 옵션 안내). 오버레이 사용 시 캡슐화 오버헤드로 처리량이 낮아질 수 있으므로 직접 측정하세요.

### 9.2 AWS EKS(Nitro 시스템) 환경 벤치마크 특징
* **일반 L3/L4 통신 우위 (AWS VPC CNI):** EKS 환경에서는 파드 ENI가 **AWS Nitro 전용 ASIC 하드웨어 칩**과 직접 바인딩되므로, 중소규모 일반 트래픽에서는 이중 캡슐화가 없는 AWS VPC CNI가 기본 VXLAN 모드의 Cilium보다 오히려 낮은 지연 시간을 보입니다.
* **EKS 최적의 고성능 구성:** 대규모 EKS 환경에서는 **Cilium을 'AWS ENI 모드(Native Routing)'로 설치하고 `kube-proxy`를 제거**함으로써, **AWS Nitro 하드웨어 라우팅 + Cilium eBPF 소켓 로드밸런싱**의 장점을 모두 취할 수 있습니다.

---

## 10. EKS `kube-proxy` 모드 확인, `nftables` 전환 및 병목 진단 가이드

### 10.1 현재 `kube-proxy` 모드 확인 명령어
```bash
# 1. ConfigMap에서 설정된 모드 확인 ("" 또는 "iptables"면 기본 iptables 모드)
kubectl get cm kube-proxy-config -n kube-system -o yaml | grep mode:

# 2. 실제 실행 중인 kube-proxy 파드 로그 확인
kubectl logs -n kube-system -l k8s-app=kube-proxy | grep -i "Using"

# 3. AWS CLI로 EKS 관리형 애드온 설정 확인
aws eks describe-addon   --cluster-name <내-클러스터-이름>   --addon-name kube-proxy   --query "addon.configurationValues"
```

### 10.2 EKS `nftables` 모드 지원 현황 및 전환 체크포인트
EKS 1.33부터 정식(GA) 지원되지만 **기본값은 여전히 `iptables`**이므로 명시적으로 활성화해야 합니다.
* **필수 요구사항:** EKS 1.33 이상, 워커 노드 커널 5.13 이상 (**AL2023**, Bottlerocket 등 필수, 구형 AL2 불가)
* **활성화 명령어:**
```bash
# (적용 전) 사용 중인 애드온 버전의 설정 스키마에 nftables 모드가 있는지 확인
aws eks describe-addon-configuration --addon-name kube-proxy --addon-version <애드온-버전> --query configurationSchema --output text | grep -o '"mode":{[^}]*}'
# 예) "mode":{"enum":["iptables","ipvs","nftables"],"type":"string"}   (v1.35.3-eksbuild.78 에서 확인)

aws eks update-addon   --cluster-name <내-클러스터-이름>   --addon-name kube-proxy   --configuration-values '{"mode": "nftables"}'   --resolve-conflicts OVERWRITE
```
* **주의사항:** 규칙 교체 중 일시적인 패킷 드롭이 발생할 수 있으므로 **신규 클러스터 구축 시 적용하거나 점검 시간(Off-hours)에 작업**해야 하며, 클러스터 내 구형 AL2 노드가 혼재되어 있는지 반드시 사전 확인해야 합니다.

### 10.3 현재 클러스터 `iptables` 병목 진단 지표

#### ① Prometheus 핵심 메트릭 및 경고 임계치
* `kubeproxy_sync_proxy_rules_duration_seconds`: P99 기준 **1초 이상** 주의, **3~5초 이상** 시 심각한 병목
* `kubeproxy_network_programming_duration_seconds`: P99 기준 **2~3초 이상** 지속 시 오토스케일링 반영 지연
* `kubeproxy_sync_proxy_rules_iptables_total`: 노드당 규칙 **10,000개 이상** 시 지연 시작, **30,000개 이상** 시 전환 권장

#### ② 터미널 직접 점검 명령어
```bash
# 1. 워커 노드 내 nat 테이블 iptables 규칙 줄 수 확인 (20,000~30,000줄 이상 시 병목 의심)
sudo iptables-save -t nat | wc -l

# 2. kube-proxy 파드 CPU 사용량 급증 여부 확인
kubectl top pods -n kube-system -l k8s-app=kube-proxy

# 3. 동기화 지연 및 에러 로그 확인
kubectl logs -n kube-system -l k8s-app=kube-proxy --tail=200 | grep -iE "sync|slow|error|failed"
```
