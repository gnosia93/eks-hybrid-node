# 클라우드 네이티브 네트워킹 및 AWS EKS VPC CNI · Cilium 종합 가이드 (v2)

이 문서는 AI 분산 학습 프레임워크(DeepSpeed)와 인터넷 라우팅 프로토콜(BGP)의 기초 개념부터, Kubernetes 및 AWS EKS 환경의 핵심 네트워크 아키텍처(**Amazon VPC CNI**, **Cilium eBPF**, **`kube-proxy` 모드 비교**, **IP 확장 전략**, **AWS Nitro 하드웨어 구현 원리**)까지 실무 관점에서 체계적으로 정리한 기술 가이드입니다.

---

## 1. Microsoft DeepSpeed (AI 분산 훈련 최적화 프레임워크)

**DeepSpeed**는 Microsoft가 개발한 오픈소스 딥러닝 분산 훈련 및 추론 최적화 라이브러리로, 적은 GPU 자원으로 초거대 AI(LLM 등) 모델을 빠르고 효율적으로 학습시키기 위해 설계되었습니다.

* **ZeRO (Zero Redundancy Optimizer):** 모델의 파라미터, 그래디언트, 옵티마이저 상태를 여러 GPU에 분할 저장하여 메모리 중복을 제거합니다. (Stage 1: 옵티마이저 상태 분할 / Stage 2: 그래디언트 추가 분할 / Stage 3: 모델 파라미터까지 완전 분할)
* **3D 병렬화 (3D Parallelism):** 데이터 병렬화(Data), 파이프라인 병렬화(Pipeline), 텐서 병렬화(Tensor)를 결합하여 수천 개 GPU 환경에서도 확장성을 극대화합니다.
* **ZeRO-Offload & ZeRO-Infinity:** GPU 메모리가 부족할 때 CPU 메모리나 NVMe SSD로 데이터를 오프로드하여 초대형 모델 학습을 지원합니다.
* **DeepSpeed-Inference:** 모델 배포 및 추론 시 커널 퓨전과 양자화를 통해 지연 시간을 줄이고 처리량(Throughput)을 높입니다.

---

## 2. BGP (Border Gateway Protocol) 핵심 개념

**BGP**는 서로 다른 자율 시스템(**AS**, Autonomous System) 간에 최적의 패킷 이동 경로를 교환하는 인터넷의 핵심 외부 라우팅 프로토콜(EGP)입니다.

* **동작 원리:** 인접 라우터(BGP Speaker) 간 **TCP 179번 포트**로 피어링(Peering)을 맺고, IP 대역(Prefix)과 경로 속성(AS-Path, Local Preference, MED 등)을 기반으로 정책(Policy) 중심 라우팅을 수행합니다.
* **eBGP vs iBGP:**
  * **eBGP (External BGP):** 서로 다른 AS 간의 외부 경로 교환 (전달 시 자신의 ASN을 AS-Path에 추가하여 루프 방지)
  * **iBGP (Internal BGP):** 동일 AS 내부 라우터 간 외부 경로 전파 (루프 방지를 위해 iBGP 이웃에게 받은 경로는 다른 iBGP 이웃에게 재전달하지 않음)
* **보안 이슈 및 보완:** 경로 검증 부재로 인한 **BGP 하이재킹(Hijacking)**을 막기 위해 암호화 서명 기반 검증 기술인 **RPKI**가 표준으로 도입되고 있습니다.

---

## 3. Cilium (eBPF 기반 차세대 클라우드 네이티브 CNI)

**Cilium**은 리눅스 커널 기술인 **eBPF(Extended Berkeley Packet Filter)**를 활용하여 쿠버네티스 환경의 네트워킹, 보안, 관측성을 통합 제공하는 CNCF 졸업 프로젝트입니다.

* **`iptables` 우회 (Fast Path):** 무거운 `iptables` 순차 탐색 대신 eBPF 해시 맵으로 **O(1)** 서비스 조회를 합니다. 소켓 LB 는 `connect()` 시점에 서비스 IP 를 백엔드 파드 IP 로 바꾸고, XDP 는 NodePort/LB 트래픽을 드라이버 단에서 가속합니다. (커널 TCP/IP 스택 전체를 건너뛰는 것은 아닙니다.)
* **핵심 3대 기능:**
  1. **고성능 네트워킹:** `kube-proxy` 완전 대체(`kube-proxy-free`), 다중 클러스터 통합(Cluster Mesh), 내장 BGP 지원
  2. **신원(Identity) 기반 L3~L7 보안:** 바뀌기 쉬운 IP가 아닌 파드 레이블 기반 ID로 정책을 적용하며, HTTP 경로, gRPC, Kafka 토픽, DNS 도메인 단위 제어 및 투명 암호화(WireGuard/IPsec) 지원
  3. **실시간 관측성 (Hubble):** 별도 사이드카 에이전트 없이 커널 이벤트를 수집해 실시간 서비스 맵과 패킷 드롭(Drop) 원인을 시각화

---

## 4. Amazon VPC CNI 상세 구조 및 핵심 기능

**Amazon VPC CNI**는 Amazon EKS에서 파드(Pod)에 **AWS VPC의 실제 IP 주소를 직접 할당**해 주는 AWS 공식 CNI 플러그인입니다. 오버레이(VXLAN) 캡슐화 없이 파드가 EC2와 동일한 VPC 서브넷의 일원으로 동작합니다.

### 4.1 핵심 구성 요소 (`aws-node` DaemonSet)
* **`ipamd` (IP Address Manager Daemon):** EC2 워커 노드에 탄력적 네트워크 인터페이스(**ENI**)를 연결하고, 미리 여유 IP(**Warm Pool**)를 로컬에 캐싱해 파드 생성 시 AWS API 대기 없이 즉시 IP를 배정합니다.
* **CNI 바이너리 (`aws-cni`):** `kubelet` 호출 시 파드의 네트워크 네임스페이스, 가상 이더넷 쌍(`veth`), 호스트 라우팅 테이블을 구성합니다.

### 4.2 주요 특징 및 장단점
* **장점:**
  * 오버레이 캡슐화가 없는 네이티브 L3 라우팅으로 **초저지연(Low Latency)** 제공
  * **파드 단위 AWS 보안 그룹(Security Groups for Pods)**, VPC Flow Logs, ALB/NLB IP 타겟 모드와 100% 네이티브 연동
  * AWS 관리형 애드온으로 설치·업그레이드 및 공식 기술 지원 보장
* **한계:**
  * EC2 인스턴스 타입별 최대 ENI 및 IP 슬롯 개수 제한에 영향을 받음
  * 서브넷 설계 미흡 시 대규모 오토스케일링 과정에서 VPC IP 고갈 위험 존재

---

## 5. Amazon VPC CNI 내장 eBPF 기반 Network Policy

최신 Amazon VPC CNI(v1.14.0+)는 별도의 서드파티 CNI(Calico 등) 없이도 쿠버네티스 표준 `NetworkPolicy`를 처리하는 **AWS 자체 개발 eBPF 보안 엔진**을 내장하고 있습니다.

* **동작 원리:** 애드온 설정에서 `enableNetworkPolicy: "true"`를 활성화하면, `aws-node` 내 **Network Policy Agent**가 파드의 가상 인터페이스(`veth`) 송수신 지점(**TC Ingress/Egress Hook**)에 eBPF 바이트코드 필터를 자동 부착하고 허용 규칙을 커널 **eBPF 맵(Map)**에 O(1) 조회 구조로 동기화합니다.
* **운영 편의성:** 최초 1회 애드온 활성화 이후에는 사용자가 표준 `NetworkPolicy` YAML만 배포하면 eBPF 로딩, 맵 갱신, 파드 IP 변경 추적이 100% 자동 처리됩니다. (단, 화이트리스트 방식이므로 `kube-dns` 53번 포트 Egress 허용 누락에 주의)
* **범위 비교:**
  * **AWS 내장 eBPF Policy:** 표준 `NetworkPolicy` 기반 **L3/L4(IP, CIDR, 포트)** 제어에 최적화 (가볍고 별도 설치 불필요)
  * **Cilium Policy:** **L3~L7(HTTP 경로, DNS 도메인, gRPC)** 정밀 제어 및 Hubble 실시간 드롭 시각화 필요 시 적합

---

## 6. IP 확장 및 고갈 방지: Prefix Delegation vs Custom Networking

EC2 인스턴스의 ENI/IP 제한과 VPC 서브넷 IP 고갈 문제를 해결하기 위한 두 가지 핵심 전략입니다.

### 6.1 기능 비교표

| 비교 항목 | Prefix Delegation (접두사 위임) | Custom Networking (커스텀 네트워킹) |
| :--- | :--- | :--- |
| **해결하는 병목** | **단일 EC2 노드의 ENI/IP 슬롯 부족**<br>(인스턴스당 최대 파드 수 극대화) | **VPC 서브넷 전체의 IP 고갈**<br>(기존 회사 VPC 서브넷 대역이 좁은 경우) |
| **작동 방식** | ENI 슬롯 1개당 개별 IP 대신 **`/28` 블록(연속 IP 16개)**을 통째로 할당 | 노드는 기존 서브넷(`eth0`), 파드는 **보조 CIDR(Secondary CIDR) 서브넷(`eth1`)** 사용 |
| **IP 대역** | 노드와 **동일한 서브넷** IP 사용 | 노드와 **분리된 별도 서브넷** IP 사용 (주로 `100.64.0.0/16` 등 RFC 6598 대역) |
| **활성화 설정** | `ENABLE_PREFIX_DELEGATION=true` | `AWS_VPC_K8S_CNI_CUSTOM_NETWORK_CFG=true` + 가용영역(AZ)별 `ENIConfig` CRD |
| **주요 주의사항** | `/28`(16개) 단위로 할당하므로 서브넷 크기가 최소 `/24` 이상이어야 파편화 방지 | Primary ENI(`eth0`)를 파드가 못 쓰므로 **Prefix Delegation과 함께 켜야** 파드 수용량 유지 |

### 6.2 EC2 인스턴스별 ENI 제한 및 최대 파드 수 (`max-pods`) 변화
파드 1개당 ENI 1개가 붙는 것이 아니라, **1개의 ENI(가상 랜카드) 안에 여러 개의 IP 슬롯**이 들어갑니다. (단, 파드별 AWS 보안 그룹 기능 사용 시에만 Trunk/Branch ENI가 1:1 매핑됨)

| 인스턴스 타입 | 최대 ENI 수 | ENI당 IP 슬롯 수 | 기본 모드 최대 파드 수 | Prefix Delegation 최대 파드 수 |
| :--- | :---: | :---: | :---: | :---: |
| **`t3.medium`** (2 vCPU, 4GB) | 3개 | 6개 | **17개** (`3 × 5 + 2`) | **110개** (이론상 242개, 상한 적용) |
| **`m5.large`** (2 vCPU, 8GB) | 3개 | 10개 | **29개** (`3 × 9 + 2`) | **110개** (이론상 434개, 상한 적용) |
| **`c6i.xlarge`** (4 vCPU, 8GB) | 4개 | 15개 | **58개** (`4 × 14 + 2`) | **110개** (이론상 898개, 상한 적용) |
| **`m6i.2xlarge`** (8 vCPU, 32GB) | 4개 | 15개 | **58개** (`4 × 14 + 2`) | **110개** (이론상 898개, 상한 적용) |

* 기본 모드: `ENI 수 × (ENI당 IP − 1) + 2` / Prefix 모드 이론값: `ENI 수 × (ENI당 IP − 1) × 16 + 2` (`+2` 는 노드 IP 를 쓰는 hostNetwork 파드 몫 — `aws-node`, `kube-proxy`)
* EKS 권장 상한: **vCPU 30개 미만 인스턴스는 110, 30개 이상은 250** (예: `m6i.8xlarge` 32 vCPU → 250)

### 6.3 기존 운영 클러스터의 Custom Networking 무중단 마이그레이션 절차
1. **VPC 보조 CIDR 및 파드 전용 서브넷 생성:** 기존 VPC에 `100.64.0.0/16` 등을 추가하고 가용영역(AZ)별 프라이빗 서브넷 및 NAT Gateway 라우팅을 구성합니다. (서비스 영향 없음)
2. **`ENIConfig` 배포 및 옵션 활성화:** AZ별 `ENIConfig` YAML 적용 후 `AWS_VPC_K8S_CNI_CUSTOM_NETWORK_CFG=true`를 켭니다. (기존 노드는 기존 IP를 유지하며 정상 동작)
3. **방화벽/보안 그룹 사전 허용:** 같은 VPC 내 RDS/ElastiCache 보안 그룹 인바운드에 새 파드 대역(`100.64.0.0/16`)을 미리 허용합니다. (외부 통신은 노드 IP로 SNAT 됨)
4. **신규 노드 그룹 추가 및 롤링 교체:** Prefix Delegation이 적용된 신규 노드 그룹을 생성한 뒤, 구형 노드를 순차적으로 `Cordon` 및 `Drain`하여 파드를 무중단 이관 후 구형 노드 그룹을 삭제합니다.

---

## 7. ENI 하드웨어 구현 원리 (AWS Nitro) 및 아키텍처 해석

* **ENI의 정체:** ENI는 VM이 아니라 EC2 본체(VM)의 PCIe 슬롯에 탈부착되는 **가상 랜카드(NIC)**입니다.
* **하드웨어 구현 원리 (AWS Nitro Card for VPC):**
  * 물리 호스트 메인보드에 장착된 전용 ASIC 칩(**Nitro VPC 카드**)이 **SR-IOV** 기술을 통해 물리 네트워크 인터페이스를 가상 기능(VF)으로 쪼개어 하이퍼바이저를 우회(Zero-Copy)해 EC2(ENA 드라이버)에 직접 연결합니다.
  * 보안 그룹 검사, VPC 오버레이 캡슐화(AWS 내부 매핑 서비스 기반), 인스턴스 간 암호화가 소프트웨어 CPU가 아닌 **Nitro 전용 하드웨어 칩**에서 처리됩니다.
* **아키텍처 다이어그램 해석 (논리적 뷰 vs 물리적 뷰):**
  * AWS 다이어그램에서 EC2는 '노드 서브넷'에, 파드는 '파드 서브넷'에 따로 그려진 것은 **논리적 IP 소속 및 라우팅 기준**으로 표현했기 때문입니다.
  * **실제 물리적 배치**에서는 단일 EC2 워커 노드 안에 노드 서브넷용 메인 랜카드(`eth0`)와 파드 서브넷용 보조 랜카드(`eth1`)가 동시에 꽂혀 있으며, 모든 파드 컨테이너는 그 EC2 노드의 CPU/메모리 위에서 실행됩니다.

---

## 8. `kube-proxy` 모드 비교 (`iptables` vs `IPVS` vs `nftables` vs `Cilium`)

파드 IP끼리 직접 통신할 때는 `iptables`를 거치지 않아 병목이 없으나, **서비스(`ClusterIP`) 호출 시 신규 연결의 첫 패킷(SYN)**은 라우팅 규칙을 탐색해 목적지 파드를 결정(DNAT)해야 합니다. (후속 패킷은 Conntrack 캐시 통과)

### 8.1 주요 모드별 아키텍처 및 성능 비교

| 비교 항목 | `kube-proxy` (`iptables`, 기본값) | `kube-proxy` (`IPVS`, 폐기 예정) | `kube-proxy` (`nftables`, 차세대 표준) | Cilium (`kube-proxy` 대체) |
| :--- | :--- | :--- | :--- | :--- |
| **데이터 구조 / 탐색** | 순차 리스트 / **O(N)** | 해시 테이블 / **O(1)** | 해시 Set/Map / **O(1)** | eBPF 해시 맵 / **O(1)** |
| **규칙 갱신 방식** | `iptables-restore` 일괄 반영 (1.28+ 는 변경분만 부분 동기화, 규칙이 수만 줄이면 여전히 수 초) | 개별 시스템 콜 (일괄 갱신 불가) | **원자적 일괄(Batch) 업데이트** | 원자적 eBPF 맵 즉시 갱신 |
| **커뮤니티 동향** | 하위 호환용 기본값 유지 | **K8s v1.35 공식 폐기(Deprecated)** | **EKS 1.33+ 정식(GA) 지원** (수동 활성) | 대규모 고성능 환경의 표준 |
| **패킷 처리 경로** | 커널 네트워크 스택 전체 통과 | 커널 스택 전체 통과 (`iptables` 혼용) | 커널 넷필터 스택 통과 (단일 엔진) | **소켓 LB: `connect()` 시점에 서비스 주소 변환** (패킷별 DNAT·`iptables` 체인 없음, TCP/IP 스택 자체는 통과) |

* **IPVS 폐기 사유:** 여전히 NAT 처리를 위해 구형 `iptables`/`ipset`에 의존해야 하는 반쪽짜리 구조, 일괄 업데이트 불가로 인한 유지보수 부채, 분산 노드 환경에서 스케줄링 알고리즘 실효성 부족, 그리고 상위 호환인 **`nftables` 모드**의 등장 때문입니다.
* **AWS EKS(Nitro) 벤치마크 특이사항:** 베어메탈에서는 Cilium이 압도적이나, EKS Nitro 환경에서는 **일반 L3/L4 트래픽 시 AWS VPC CNI가 하드웨어 오프로드 덕분에 매우 낮은 지연 시간**을 보입니다. (Cilium을 오버레이 모드로 쓰면 이중 캡슐화로 지연이 늘어나므로, EKS에서는 **Cilium AWS ENI 모드 + `kube-proxy` 제거** 구성이 가장 이상적입니다.)

---

## 9. 클러스터 규모별 추천 CNI 구성 및 실무 진단 가이드

### 9.1 규모별 추천 아키텍처

| 클러스터 규모 | 추천 구성 방식 | 핵심 선정 이유 |
| :--- | :--- | :--- |
| **소규모** (노드 1~20대, 파드 < 500) | **AWS VPC CNI 단독** (기본) | 관리 부담 제로, AWS 공식 지원 및 파드별 보안 그룹 용이 |
| **중규모** (노드 20~100대, 파드 500~3,000) | **AWS VPC CNI (Prefix/Custom)**<br>**+ `nftables` 또는 Cilium Chaining** | IP 고갈 해소 + `nftables`로 서비스 병목 예방 또는 Hubble 관측성 확보 |
| **대규모** (노드 100~500대, 파드 3,000~15,000) | **Cilium 단독 (AWS ENI 모드)** | `kube-proxy` 완전 제거로 대규모 서비스 라우팅 병목 해결 및 L7 보안 |
| **초대규모 / 멀티클라우드** (파드 15,000+) | **Cilium 단독 (Overlay + Cluster Mesh)** | VPC IP 고갈 원천 차단 및 다중 클러스터·온프레미스(BGP) 단일 망 통합 |

> ⚠️ **EKS 에서 Cilium Overlay 모드 주의:** Overlay Pod CIDR 은 VPC 에서 라우팅되지 않으므로 EKS 컨트롤 플레인이 Pod IP 에 닿지 못합니다. 웹훅·APIService(metrics-server 등)처럼 컨트롤 플레인 → Pod 경로가 실패하므로, 웹훅 Pod 를 `hostNetwork` 로 띄우거나 Pod CIDR 을 라우팅해야 합니다 (하이브리드 노드의 Pod CIDR 라우팅 문제와 같은 원리, [Lab 09](../workshop/labs/09-routing-modes.md)).

### 9.2 EKS 실무 점검 및 진단 명령어

```bash
# 1. 현재 kube-proxy 동작 모드 확인 (iptables / ipvs / nftables)
kubectl get cm kube-proxy-config -n kube-system -o yaml | grep mode:
kubectl logs -n kube-system -l k8s-app=kube-proxy | grep -i "Using"

# 2. EKS 1.33+ 환경에서 nftables 모드 활성화 (AL2023 이상 커널 5.13+ 필수, 점검 시간 작업 권장)
aws eks update-addon   --cluster-name <내-클러스터-이름>   --addon-name kube-proxy   --configuration-values '{"mode": "nftables"}'   --resolve-conflicts OVERWRITE

# 3. 워커 노드 내 iptables 규칙 줄 수 확인 (20,000~30,000줄 이상 시 병목 의심)
sudo iptables-save -t nat | wc -l

# 4. kube-proxy CPU 사용량 및 동기화 지연 로그 확인
kubectl top pods -n kube-system -l k8s-app=kube-proxy
kubectl logs -n kube-system -l k8s-app=kube-proxy --tail=200 | grep -iE "sync|slow|error|failed"
```

* **Prometheus 핵심 병목 지표:** `kubeproxy_sync_proxy_rules_duration_seconds` (P99 **1초 이상** 경고, **3~5초 이상** 심각), `kubeproxy_sync_proxy_rules_iptables_total` (**30,000개 이상** 전환 권장).
