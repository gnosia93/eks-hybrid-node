# 13. CNI 의 역할과 종류

[11장](11-cilium-deep-dive.md)에서 Cilium 을 깊게 다뤘다면, 이 장은 한 걸음 물러나 **CNI 가 무엇이고, 어떤 일을 하며, 어떤 종류가 있는지**를 정리합니다. 마지막에 Hybrid Nodes 관점에서 어떤 CNI 를 골라야 하는지 다룹니다.

## 13.1 CNI 란?

**CNI(Container Network Interface)** 는 CNCF 가 정의한 **"컨테이너에 네트워크를 붙이고 떼는 방법"에 대한 표준 규격**과, 그 규격을 구현한 플러그인들을 말합니다.

- Kubernetes 는 네트워크를 직접 구현하지 않습니다. **Pod 네트워크는 CNI 플러그인에 위임**합니다.
- 그래서 CNI 를 설치하기 전까지 노드는 `NotReady` 입니다. 하이브리드 노드가 `nodeadm init` 직후 `NotReady` 인 이유가 이것입니다 ([02장 2.3](02-architecture.md)).

### Kubernetes 네트워크 모델 (CNI 가 지켜야 하는 약속)

| 요구사항 | 의미 |
|---|---|
| 모든 Pod 는 고유한 IP 를 가진다 | Pod 단위 IP (포트 충돌 관리 불필요) |
| Pod ↔ Pod 는 **NAT 없이** 통신한다 | 어느 노드에 있든 Pod IP 로 직접 도달 |
| 노드 에이전트(kubelet 등) ↔ 그 노드의 Pod 통신 가능 | 헬스체크, 프로브 |

> Service(ClusterIP) 처리는 원래 CNI 가 아니라 **kube-proxy** 의 역할입니다. Cilium 처럼 kube-proxy 를 대체(KPR)하는 CNI 도 있습니다.

## 13.2 CNI 는 언제, 어떻게 호출되나

```mermaid
sequenceDiagram
    participant S as kube-scheduler
    participant K as kubelet
    participant R as containerd (CRI)
    participant P as CNI 플러그인<br/>/opt/cni/bin/*
    participant I as IPAM
    S->>K: Pod 를 이 노드에 배치
    K->>R: RunPodSandbox
    R->>R: 네트워크 네임스페이스(netns) 생성
    R->>P: CNI ADD (설정: /etc/cni/net.d/*.conflist)
    P->>I: IP 할당 요청
    I-->>P: 10.85.0.23/25
    P->>P: veth 쌍 생성 (Pod eth0 ↔ 호스트)<br/>IP·라우트 설정, (정책/eBPF 연결)
    P-->>R: 결과 (IP, 게이트웨이, DNS)
    R-->>K: Sandbox Ready
    K->>R: 앱 컨테이너 시작
    Note over K,P: Pod 삭제 시 CNI DEL → IP 반환, 인터페이스 제거
```

| 항목 | 설명 |
|---|---|
| 설정 위치 | `/etc/cni/net.d/` (가장 앞 순서의 파일 사용) |
| 바이너리 위치 | `/opt/cni/bin/` |
| 호출 주체 | 컨테이너 런타임(containerd/CRI-O). kubelet 은 런타임을 통해 간접 호출 |
| 명령 | `ADD`(연결), `DEL`(해제), `CHECK`(검증), `VERSION` (CNI 1.1 에서 `GC`, `STATUS` 추가) |
| 입력 / 출력 | 환경변수 + stdin JSON 설정 → stdout JSON 결과 |

> 💡 대부분의 "제품형" CNI(Cilium, Calico 등)는 노드에 **DaemonSet 에이전트**를 띄우고, 이 에이전트가 CNI 바이너리와 설정 파일을 노드에 설치합니다. 그래서 CNI 를 Helm 으로 "설치"하면 노드가 `Ready` 로 바뀝니다.

## 13.3 CNI 의 역할

스펙상 CNI 의 필수 역할은 ①~③ 이고, ④ 이후는 대부분의 CNI 제품이 함께 제공하는 확장 기능입니다.

| # | 역할 | 설명 | 예 |
|---|---|---|---|
| ① | **인터페이스 연결** | Pod netns 에 인터페이스 생성, 호스트와 연결 | veth, ipvlan, macvlan, netkit |
| ② | **IPAM** | Pod IP 할당·회수 | host-local, cluster-pool, VPC ENI IP, Calico IPPool |
| ③ | **노드 간 라우팅** | 다른 노드의 Pod 로 가는 경로 | 오버레이(VXLAN/Geneve/IPIP), 네이티브 라우팅(BGP), 클라우드 라우팅(VPC) |
| ④ | NetworkPolicy | K8s NetworkPolicy 적용 (스펙 밖이지만 사실상 필수) | iptables, eBPF, OVS flow |
| ⑤ | Service 로드밸런싱 | kube-proxy 대체 | Cilium KPR, Calico eBPF |
| ⑥ | 외부 연동 | BGP 광고, LB IP 할당, Egress Gateway | Cilium BGP/LB IPAM, Calico BGP |
| ⑦ | 암호화 | 노드 간 트래픽 암호화 | WireGuard, IPsec |
| ⑧ | 관측성 | 흐름 로그, 메트릭 | Hubble, Calico flow logs |

### 플러그인의 분류 (CNI 표준 플러그인 기준)

| 분류 | 역할 | 예 |
|---|---|---|
| **Main (인터페이스)** | 인터페이스 생성 | `bridge`, `ptp`, `macvlan`, `ipvlan`, `host-device`, `vlan` |
| **IPAM** | IP 할당 | `host-local`, `dhcp`, `static` |
| **Meta / Chained** | 앞 플러그인 결과에 기능 추가 | `portmap`(hostPort), `bandwidth`, `tuning`(sysctl), `firewall` |
| **Meta (멀티 네트워크)** | 여러 CNI 를 묶어 Pod 에 인터페이스 여러 개 | **Multus** |

> **CNI 체이닝(chaining)**: 하나의 conflist 에 플러그인을 여러 개 나열해 순서대로 실행합니다. 예를 들어 VPC CNI 가 IP 를 할당하고 Cilium 이 정책만 맡는 "chaining 모드"가 있습니다.

## 13.4 노드 간 라우팅 방식 3가지

```mermaid
flowchart LR
    subgraph O["① 오버레이 (VXLAN / Geneve / IPIP)"]
        O1["Pod 패킷"] --> O2["노드 IP 로 캡슐화"] --> O3["underlay 는 노드 IP 만 알면 됨"]
    end
    subgraph N["② 네이티브 라우팅 (BGP / 정적)"]
        N1["Pod 패킷 그대로"] --> N2["라우터가 PodCIDR → 노드 경로 보유"]
    end
    subgraph V["③ 클라우드 네이티브 (VPC CNI)"]
        V1["Pod IP = VPC IP"] --> V2["VPC 가 직접 라우팅"]
    end
```

| 방식 | 장점 | 단점 | 대표 |
|---|---|---|---|
| 오버레이 | 네트워크 장비 변경 불필요 | 캡슐화 오버헤드, MTU 감소, Pod IP 가 밖에서 안 보임 | Flannel, Cilium(기본), Calico VXLAN |
| 네이티브 라우팅 | 성능, Pod IP 그대로 보임 | 라우터 BGP/정적 라우트 협의 필요 | Calico BGP, Cilium native |
| 클라우드 네이티브 | 오버레이 없음, SG·VPC 기능과 통합 | 해당 클라우드 전용, IP 소모 큼 | Amazon VPC CNI, Azure CNI |

→ Hybrid Nodes 에서 이 선택이 [README 의 3가지 Pod 네트워크 방식](../README.md)과 [11장 11.3](11-cilium-deep-dive.md)으로 이어집니다.

## 13.5 주요 CNI 비교

| CNI | 데이터패스 | 라우팅 | NetworkPolicy | 특징 | 상태 |
|---|---|---|---|---|---|
| **Amazon VPC CNI** | Linux 라우팅 + iptables | VPC 네이티브 (ENI 보조 IP / Prefix) | ✅ (eBPF 기반 Network Policy Agent) | Pod IP = VPC IP, Security Groups for Pods | EKS 기본. **하이브리드 노드 미지원** |
| **Cilium** | **eBPF** | VXLAN/Geneve, native, BGP | ✅ + L7, FQDN | KPR, Hubble, LB IPAM, Gateway API, WireGuard | CNCF Graduated. **Hybrid Nodes AWS 지원** |
| **Calico** | iptables / eBPF / VPP / nftables | BGP(BIRD), VXLAN, IPIP | ✅ + GlobalNetworkPolicy | BGP 생태계 강함, 정책 전용 모드 가능 | 널리 사용. Hybrid Nodes 동작하지만 AWS 지원 대상 아님 |
| **Flannel** | Linux 라우팅 | VXLAN, host-gw | ❌ | 가장 단순, 경량 | k3s 기본. 정책이 필요하면 Calico 와 결합(Canal) |
| **Antrea** | Open vSwitch (OVS) | Geneve, VXLAN, native | ✅ + Antrea 정책 | VMware 생태계, Windows 지원 | CNCF Sandbox |
| **OVN-Kubernetes** | OVS / OVN | Geneve | ✅ | OpenShift 기본, 멀티 네트워크 | 활발 |
| **Kube-OVN** | OVS / OVN | Geneve, VLAN | ✅ | 서브넷·VPC 개념, 고정 IP | CNCF Sandbox |
| **Weave Net** | 커널 / 사용자 공간 | 메시 오버레이 | ✅ | 설정 간단 | **개발 중단** (Weaveworks 폐업) – 신규 사용 비권장 |
| **Multus** (메타) | 다른 CNI 위임 | - | 위임 대상에 따름 | Pod 에 인터페이스 여러 개 | 고성능 네트워크(SR-IOV, RDMA)와 함께 사용 |
| **SR-IOV CNI** | NIC VF 직접 할당 | 물리 네트워크 | ❌ | 커널 우회 수준 성능 | 통신·HPC·GPU(RDMA) |

### 정책 전용 / 보조 조합

| 조합 | 설명 |
|---|---|
| VPC CNI + Calico (policy only) | IP·라우팅은 VPC CNI, 정책만 Calico |
| VPC CNI + Cilium (chaining) | IP 는 VPC CNI, 정책·관측은 Cilium |
| Flannel + Calico = **Canal** | 라우팅은 Flannel, 정책은 Calico |
| 기본 CNI + **Multus** + SR-IOV | 기본 Pod 네트워크 + GPU/스토리지용 고속 보조 인터페이스 |

## 13.6 Hybrid Nodes 관점에서의 CNI 선택

```mermaid
flowchart LR
    subgraph Cloud["클라우드 노드 (EC2)"]
        VPCCNI["Amazon VPC CNI<br/>(aws-node DaemonSet)<br/>Pod IP = VPC IP"]
    end
    subgraph Hybrid["하이브리드 노드 (온프레미스)"]
        CIL["Cilium<br/>(nodeAffinity: compute-type=hybrid)<br/>Pod IP = remotePodNetworks"]
    end
    VPCCNI <-- "VPN / DX + 라우팅" --> CIL
```

| 항목 | 내용 |
|---|---|
| **AWS 지원 CNI** | **Cilium** (AWS 빌드 차트, v1.17.x / v1.18.x) |
| Calico | 동작하지만 AWS 기술지원 대상 아님 (예제: `aws-samples/eks-hybrid-examples`) |
| VPC CNI | 하이브리드 노드에서 동작하지 않음 – EKS 애드온 DaemonSet 이 하이브리드 노드를 자동 제외 |
| 혼합 클러스터 | **한 클러스터에 CNI 두 개가 공존** (클라우드 = VPC CNI, 하이브리드 = Cilium). nodeAffinity 로 반드시 분리 |
| IPAM 정합성 | Cilium IP 풀 = `remotePodNetworks`. 다르면 라우팅·웹훅·ALB 가 깨짐 |
| 정책 주의 | 클라우드 Pod 는 Cilium Identity 가 없으므로 Cilium 정책에서는 **CIDR 로 지정** ([11장 11.6](11-cilium-deep-dive.md)) |
| GPU / 고속 네트워크 | Multus + SR-IOV/RDMA 는 기술적으로 가능하지만 AWS 지원 범위 밖 → 벤더(NVIDIA Network Operator 등) 지원 체계로 운영 |

### 선택 가이드

| 상황 | 권장 |
|---|---|
| AWS 기술지원이 필요한 프로덕션 | **Cilium** (AWS 빌드 차트) |
| 사내 표준이 Calico 이고 자체 지원 역량이 있음 | Calico (지원 범위 밖임을 인지) |
| GPU 노드 간 RDMA / 고대역 스토리지 네트워크 | Cilium(기본 Pod 네트워크) + Multus/SR-IOV(보조 인터페이스) – 자체 검증 |
| 정책이 필요 없는 단순 PoC | 그래도 Cilium (Flannel 은 AWS 지원·정책 모두 없음) |

## 13.7 CNI 확인 명령

```bash
# 노드에 설치된 CNI 설정 / 바이너리
ls /etc/cni/net.d/ /opt/cni/bin/
cat /etc/cni/net.d/05-cilium.conflist

# Pod 네트워크 인터페이스 확인
kubectl exec <pod> -- ip addr
kubectl exec <pod> -- ip route

# 노드 쪽 veth / 라우팅
ip link | grep lxc        # Cilium 은 lxc* 이름의 veth
ip route

# 노드 NotReady 원인이 CNI 인지
kubectl describe node <node> | grep -i -A3 "NetworkReady\|network plugin"
```

---
이전: [12. Access Entry / Pod Identity / IRSA](12-access-entry-pod-identity-irsa.md) · 관련: [03. 네트워크](03-networking.md), [11. Cilium 심화](11-cilium-deep-dive.md)
