# 11. Cilium 심화 – EKS Hybrid Nodes 관점

[03. 네트워크 설계](03-networking.md)에서는 "Cilium 을 하이브리드 노드에 설치한다"까지만 다뤘습니다. 이 장에서는 Cilium 이 **내부적으로 어떻게 동작하는지**, Hybrid Nodes 에서 **어떤 설정을 왜 골라야 하는지**, 그리고 **성능이 어떻게 달라지는지**를 정리합니다.

> ⚠️ 기능별 AWS 기술지원 범위와 최소 커널 버전은 Cilium·AWS 차트 버전마다 바뀝니다. 아래 내용은 Cilium v1.17/v1.18 기준이므로 도입 전에 [AWS: Configure CNI for hybrid nodes](https://docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-cni.html)와 [Cilium 공식 문서](https://docs.cilium.io/)를 다시 확인하세요.

## 11.1 Cilium 이란 – 왜 eBPF 인가

기존 CNI(Flannel, Calico iptables 모드 등)와 kube-proxy 는 **iptables/netfilter 규칙 체인**으로 패킷을 처리합니다. Cilium 은 리눅스 커널 안에서 실행되는 작은 프로그램인 **eBPF 프로그램**을 네트워크 훅(TC, XDP, socket, cgroup)에 붙여 같은 일을 처리합니다.

| 관점 | iptables 기반 | eBPF 기반 (Cilium) |
|---|---|---|
| Service 조회 | 규칙 체인을 순서대로 확인 → 서비스 수에 비례 **O(n)** | BPF 해시 맵 조회 → **O(1)** |
| 규칙 갱신 | 전체 테이블을 다시 쓰므로 대규모에서 느림 | 맵 엔트리 단위로 갱신 |
| 정책 식별 기준 | IP 주소 | **Identity** (라벨 기반 숫자 ID) |
| 관측성 | 별도 도구 필요 (conntrack, tcpdump) | **Hubble** 에서 흐름 단위로 확인 |
| L7 정책 | 불가 | Envoy 연동으로 HTTP/gRPC/Kafka/DNS 단위 정책 가능 |

### 컴포넌트 구성

```mermaid
flowchart TB
    subgraph CP["EKS 컨트롤 플레인 (AWS)"]
        API["kube-apiserver"]
    end
    subgraph HN["Hybrid Node"]
        AG["cilium-agent (DaemonSet)<br/>- eBPF 프로그램/맵 로드<br/>- Endpoint·Identity 관리<br/>- BGP 스피커"]
        ENV["cilium-envoy (선택)<br/>L7 정책 / Ingress"]
        HUB["Hubble 서버 (agent 내장)<br/>:4244"]
        subgraph K["Linux Kernel"]
            BPF["eBPF 프로그램<br/>(tc / XDP / socket)"]
            MAP[("BPF Maps<br/>ct, lb, policy, ipcache")]
        end
        P1["Pod"] --- BPF
        AG --> BPF & MAP
        AG --- ENV
    end
    OP["cilium-operator (Deployment)<br/>- IPAM (노드별 PodCIDR 할당)<br/>- CRD 정리 / GC"]
    RELAY["hubble-relay / UI (선택)"]
    AG <--> API
    OP <--> API
    RELAY --> HUB
```

| 컴포넌트 | 역할 | Hybrid Nodes 배치 |
|---|---|---|
| `cilium-agent` | 노드마다 1개. eBPF 로드, Pod 네트워크 설정, 정책 적용, BGP | 하이브리드 노드에만 (nodeAffinity) |
| `cilium-operator` | 클러스터 단위. IPAM 블록 할당, 가비지 컬렉션 | 하이브리드 노드 (워크샵 values) 또는 클라우드 노드 |
| `cilium-envoy` | L7 정책, Ingress/Gateway API | 필요할 때만 켬 (`envoy.enabled`) |
| Hubble / Relay / UI | 흐름 관측 | 선택 |

> 💡 **Operator 위치**: Operator 는 API 서버와만 통신하므로 클라우드 노드에 둬도 됩니다. 하이브리드 노드 쪽에 두면 회선이 끊겼을 때 Operator 도 API 서버에 닿지 못하므로, 실질적인 차이는 **어느 쪽 노드 장애에 같이 영향을 받는가**입니다.

### 핵심 개념 4가지

| 개념 | 설명 | 확인 명령 |
|---|---|---|
| **Endpoint** | Cilium 이 관리하는 네트워크 단위 (보통 Pod 1개) | `cilium-dbg endpoint list` |
| **Identity** | 같은 보안 라벨을 가진 Endpoint 묶음에 붙는 숫자 ID. 정책은 IP 가 아니라 Identity 로 평가 | `cilium-dbg identity list` |
| **ipcache** | IP → Identity 매핑 맵. 클러스터 밖 IP 는 `world`/CIDR Identity 로 분류 | `cilium-dbg bpf ipcache list` |
| **CiliumNode** | 노드별 PodCIDR, 주소, 헬스 정보를 담는 CRD | `kubectl get ciliumnodes` |

> 실행 위치: `kubectl -n kube-system exec ds/cilium -- cilium-dbg ...` (구버전은 `cilium ...`)

## 11.2 IPAM – Pod IP 는 어떻게 할당되나

Hybrid Nodes 에서는 **Cluster Scope(`cluster-pool`) IPAM** 을 사용합니다.

```mermaid
sequenceDiagram
    participant N as 신규 Hybrid Node
    participant A as cilium-agent
    participant O as cilium-operator
    participant K as API (CiliumNode CRD)
    A->>K: CiliumNode 생성 (노드 IP 등록)
    O->>K: Watch 하다가 미할당 노드 발견
    O->>K: spec.ipam.podCIDRs = [10.85.0.128/25] 기록
    A->>K: 할당 결과 수신
    A->>A: 로컬 IP 풀 구성, Pod 생성 시 이 블록에서 IP 할당
```

| 설정 | 의미 | 설계 팁 |
|---|---|---|
| `ipam.mode: cluster-pool` | Operator 가 노드별 블록 할당 | AWS 지원 모드 |
| `clusterPoolIPv4PodCIDRList` | 전체 풀 | **`remotePodNetworks` 와 정확히 일치** 시킬 것 |
| `clusterPoolIPv4MaskSize` | 노드당 블록 크기 | /25 = 128 IP. 노드당 Pod 수(`maxPods`)보다 넉넉히 |

**주의사항**
- 풀이 소진되면 새 노드가 PodCIDR 을 받지 못하고 `NotReady` 로 남습니다. 필요한 풀 크기는 `노드 수 × 블록 크기`로 계산합니다.
- 실행 중에 블록 크기를 바꾸는 것은 지원되지 않습니다. Cilium 자체는 풀을 **추가**해서 확장할 수 있지만, **AWS 는 배포 후 `clusterPoolIPv4PodCIDRList` 와 마스크 크기를 변경하지 말라고 안내**하므로 처음부터 여유 있게 잡으세요. 부득이 추가한다면 새 대역을 `remotePodNetworks` 와 라우팅에도 같이 추가해야 합니다.
- 노드를 삭제해도 CiliumNode 가 남으면 블록이 반환되지 않습니다. 노드를 교체할 때는 `kubectl delete node` 까지 수행합니다 ([05. nodeadm](05-nodeadm-lifecycle.md)).

## 11.3 라우팅 모드 – README 의 3가지 방식과 Cilium 설정 매핑

README 에 정리한 3가지 통신 방식은 Cilium 설정 조합으로 결정됩니다.

| README 방식 | Cilium 핵심 설정 | 노드 간 패킷 | 외부(클라우드/사내망)에서 Pod IP 보임 |
|---|---|---|---|
| **1. Direct Routing** | `routingMode: native` + `ipv4NativeRoutingCIDR` + BGP(또는 정적 라우트) | 원본 Pod IP 그대로 | ✅ |
| **2. Overlay (VXLAN)** | `routingMode: tunnel`, `tunnelProtocol: vxlan` (**기본값**) | 노드 IP 로 감싸서 UDP 8472 로 전달 | 노드 간은 캡슐화, 클러스터 밖은 설정에 따라 다름 |
| **3. Node-level Masquerade** | `enableIPv4Masquerade: true` (+ `bpf.masquerade`) | 클러스터 밖으로 나갈 때 노드 IP 로 SNAT | ❌ (노드 IP 만 보임) |

> ⚠️ AWS 의 Hybrid Nodes Cilium 지원 기능 표에 올라 있는 네트워킹 모드는 **VXLAN(tunnel) 뿐**입니다. `routingMode: native` 는 Cilium 자체 기능으로는 동작하지만 **AWS 지원 범위 밖**입니다.
>
> 워크샵의 `cilium-values.yaml` 은 `routingMode` 를 지정하지 않았으므로 **하이브리드 노드 간 통신은 VXLAN 터널**을 사용합니다. 대신 Pod CIDR 을 정적 라우트로 등록해 클라우드 → 하이브리드 Pod 직접 통신을 가능하게 했습니다(Lab 04).
>
> README 의 **2. Overlay Gateway** 는 노드 간 VXLAN 과 별개로, VPC 안의 **EKS Hybrid Nodes gateway** 와 하이브리드 노드 사이에 VXLAN 터널을 만드는 방식입니다. Cilium 쪽에는 `vtep.enabled: true`, `l7Proxy: false` 가 필요합니다. 네 가지 방식(BGP / Static / VXLAN gateway / 라우팅 안 함)은 [워크샵 Lab 09](../workshop/labs/09-routing-modes.md) 에서 같은 테스트로 비교할 수 있습니다.

### 패킷 흐름 비교 (하이브리드 Pod A → 다른 하이브리드 노드의 Pod B)

```mermaid
flowchart LR
    subgraph T["Tunnel (VXLAN)"]
        direction LR
        A1["Pod A<br/>10.85.0.5"] --> E1["eBPF (노드1)<br/>VXLAN 캡슐화<br/>outer: 10.80.1.10 → 10.80.1.20<br/>UDP 8472"] --> E2["eBPF (노드2)<br/>디캡슐화"] --> B1["Pod B<br/>10.85.0.133"]
    end
    subgraph NR["Native Routing"]
        direction LR
        A2["Pod A<br/>10.85.0.5"] --> R1["노드1 라우팅 테이블"] --> RTR["ToR 라우터<br/>10.85.0.128/25 → 노드2<br/>(BGP 학습)"] --> B2["Pod B<br/>10.85.0.133"]
    end
```

| 비교 | Tunnel (VXLAN) | Native Routing |
|---|---|---|
| 네트워크 팀 협의 | 노드 간 UDP 8472 만 열면 됨 | Pod CIDR 라우팅(BGP/정적) 필요 |
| MTU | 50바이트 감소 (Pod MTU = 노드 MTU − 50) | 노드 MTU 그대로 |
| CPU 비용 | 캡슐화/디캡슐화 + 체크섬 (NIC 오프로드 지원 여부에 따라 다름) | 없음 |
| 방화벽/로그 | 노드 IP 만 보임 (내부 흐름은 Hubble 로 확인) | Pod IP 가 그대로 보임 |
| 장애 분석 | 터널 내부를 보려면 디캡슐화 필요 | 일반 라우팅 도구로 분석 가능 |

### Native Routing 설정 예시

```yaml
# cilium-values.yaml 에 추가 (BGP 로 PodCIDR 광고하는 경우)
routingMode: native
ipv4NativeRoutingCIDR: 10.85.0.0/16   # 이 대역은 SNAT 없이 그대로 라우팅
autoDirectNodeRoutes: false           # 노드들이 같은 L2 에 있을 때만 true
bgpControlPlane:
  enabled: true
```
- `ipv4NativeRoutingCIDR` 밖으로 나가는 트래픽은 Masquerade 대상입니다. **VPC CIDR(클라우드 Pod 포함)까지 SNAT 없이 보내야 한다면** 범위를 넓히거나 `ip-masq-agent` 의 `nonMasqueradeCIDRs` 에 추가합니다.
- `autoDirectNodeRoutes: true` 는 노드끼리 L2 로 직접 닿을 때만 씁니다. 랙이 L3 로 분리되어 있으면 BGP 를 사용합니다.

## 11.4 BGP Control Plane 심화

[03장 3.4](03-networking.md) 의 예제가 무엇을 하는지 리소스별로 정리합니다.

```mermaid
flowchart LR
    CC["CiliumBGPClusterConfig<br/>어떤 노드가, 어떤 ASN 으로,<br/>어느 피어와 붙을지"] --> PC["CiliumBGPPeerConfig<br/>타이머, Graceful Restart,<br/>AFI/SAFI, 광고 선택"]
    PC --> ADV["CiliumBGPAdvertisement<br/>무엇을 광고할지<br/>PodCIDR / Service VIP"]
    CC -. "노드별 오버라이드" .- NO["CiliumBGPNodeConfigOverride<br/>router-id, 로컬 주소"]
```

| 광고 대상 (`advertisementType`) | 용도 | 관련 장 |
|---|---|---|
| `PodCIDR` | 노드별 PodCIDR 광고 → Direct Routing | 03장, 이 장 11.3 |
| `Service` (`LoadBalancerIP`) | LB IPAM VIP 광고 → 온프레미스 인그레스 | [10장](10-onprem-ingress.md) |
| `Service` (`ClusterIP`/`ExternalIP`) | 특수 용도 | - |

### 운영에서 꼭 설정할 것

```yaml
apiVersion: cilium.io/v2alpha1   # v1.17 기준. v1.18 부터는 cilium.io/v2 (v2alpha1 은 deprecated)
kind: CiliumBGPPeerConfig
metadata:
  name: cilium-peer
spec:
  timers:
    holdTimeSeconds: 9          # 기본 90s → 장애 감지 단축
    keepAliveTimeSeconds: 3
  gracefulRestart:
    enabled: true               # agent 재시작/업그레이드 중 경로 유지
    restartTimeSeconds: 120
  families:
    - afi: ipv4
      safi: unicast
      advertisements:
        matchLabels:
          advertise: bgp
```

| 항목 | 이유 |
|---|---|
| **Graceful Restart** | Cilium 업그레이드로 agent 가 재시작되면 BGP 세션이 끊깁니다. GR 이 없으면 라우터가 즉시 경로를 빼서 해당 노드의 Pod 트래픽이 끊깁니다 |
| **타이머 / BFD** | 기본 hold time 90초는 노드 장애 감지에 너무 깁니다. 라우터 측 BFD 와 함께 조정합니다 |
| **라우터 측 prefix 필터** | 노드가 잘못된 대역(예: 0.0.0.0/0)을 광고하지 못하도록 `remotePodNetworks`/LB 풀 대역만 허용합니다 |
| **ECMP (maximum-paths)** | 같은 VIP 를 여러 노드가 광고할 때 분산하려면 라우터에서 활성화해야 합니다 |

확인 명령:
```bash
cilium bgp peers                 # cilium CLI (로컬 PC)
cilium bgp routes advertised ipv4 unicast
kubectl get ciliumbgpnodeconfigs -o yaml
```

## 11.5 kube-proxy 대체 (KPR) 와 eBPF 서비스 로드밸런싱

워크샵에서는 `kubeProxyReplacement: "false"` 로 EKS kube-proxy 애드온을 그대로 씁니다. KPR 을 켜면 Service 처리를 Cilium eBPF 가 담당합니다.

| 구분 | kube-proxy (iptables) | Cilium KPR |
|---|---|---|
| ClusterIP 변환 위치 | 패킷마다 netfilter NAT | **소켓 레벨 LB**: `connect()` 시점에 백엔드 IP 로 바꿔 패킷 단위 NAT 없음 |
| 서비스 수 증가 시 | 규칙 체인 증가 → 지연·갱신 시간 증가 | 맵 조회 O(1) |
| NodePort/LB | iptables DNAT + SNAT | eBPF, **DSR**(Direct Server Return) 선택 가능 |
| 원본 IP 보존 | `externalTrafficPolicy: Local` 필요 | DSR 사용 시 보존 가능 |
| eBPF Host Routing | 사용 불가 | 사용 가능 (11.7 성능 참고) |

### Hybrid Nodes 에서 KPR 을 켤 때 체크리스트
- [ ] Cilium 이 API 서버를 직접 찾아야 합니다 → `k8sServiceHost` 에 **EKS API 엔드포인트 호스트명**, `k8sServicePort: 443` 지정
- [ ] kube-proxy 애드온 DaemonSet 이 **하이브리드 노드에 뜨지 않도록** nodeAffinity 를 조정합니다. 두 개가 동시에 동작하면 규칙이 충돌합니다
- [ ] 클라우드 노드(VPC CNI + kube-proxy)는 그대로 유지합니다 → 클러스터 안에 두 가지 Service 구현이 공존하게 됩니다
- [ ] 커널 버전 확인 (11.8)

```yaml
kubeProxyReplacement: "true"
k8sServiceHost: XXXXXXXX.gr7.ap-northeast-2.eks.amazonaws.com
k8sServicePort: 443
bpf:
  masquerade: true
```

## 11.6 NetworkPolicy 와 관측성 (Hubble)

### 정책 레이어

| 정책 | 레벨 | 예 | AWS 지원 |
|---|---|---|---|
| Kubernetes `NetworkPolicy` | L3/L4 | namespace/라벨/CIDR, 포트 | ✅ |
| `CiliumNetworkPolicy` (L3/L4) | L3/L4 + Entity(`kube-apiserver`, `world`, `remote-node`) | "API 서버로만 egress 허용" | 차트 버전 문서 확인 |
| `CiliumNetworkPolicy` (L7) | HTTP 메서드·경로, DNS FQDN | `toFQDNs: *.s3.amazonaws.com` | Envoy 필요, 지원 범위 확인 |

Hybrid Nodes 에서 자주 쓰는 패턴:
```yaml
apiVersion: cilium.io/v2
kind: CiliumNetworkPolicy
metadata:
  name: gpu-inference-ingress
  namespace: ml
spec:
  endpointSelector:
    matchLabels:
      app: inference
  ingress:
    - fromCIDR:
        - 10.0.0.0/16            # 클라우드 VPC (API/전처리 Pod)만 허용
      toPorts:
        - ports: [{ port: "8080", protocol: TCP }]
    - fromEntities:
        - kube-apiserver          # 프로브/웹훅 등
```
> ⚠️ 클라우드 Pod(VPC CNI)는 Cilium Identity 를 가지지 않습니다. Cilium 입장에서는 **클러스터 밖 IP(`world`)** 로 보이므로 라벨 셀렉터가 아니라 **CIDR 로 허용**해야 합니다.

### Hubble

```bash
helm upgrade cilium oci://public.ecr.aws/eks/cilium/cilium --version $CILIUM_VERSION -n kube-system --reuse-values \
  --set hubble.enabled=true --set hubble.relay.enabled=true

cilium hubble port-forward &
hubble observe --namespace ml --verdict DROPPED      # 정책으로 차단된 흐름
hubble observe --to-ip 10.0.0.0/16 --protocol tcp    # 하이브리드 → 클라우드 흐름
```
Hubble 은 "VPN 문제인가, 정책 문제인가"를 구분하는 데 가장 빠른 도구입니다. 차단(`DROPPED`)이 보이면 정책 문제이고, `SYN` 만 보이고 응답이 없으면 경로(라우팅/방화벽) 문제입니다.

## 11.7 성능

### 11.7.1 성능에 영향을 주는 요소

```mermaid
flowchart LR
    P["Pod"] --> V["veth / netkit<br/>(Pod ↔ 호스트)"] --> H["Host Routing<br/>legacy(iptables) vs eBPF"] --> E["캡슐화<br/>VXLAN vs native"] --> N["NIC / MTU / 오프로드"] --> L["회선<br/>VPN · DX"]
```

Hybrid Nodes 에서는 **"노드 안 → 노드 간 → 회선"** 세 구간을 나눠서 봐야 합니다. 하이브리드 ↔ 클라우드 트래픽은 대부분 **VPN/DX 회선이 병목**이고, CNI 튜닝 효과는 **온프레미스 노드 간 트래픽**(예: GPU 노드 간 데이터 이동)에서 주로 나타납니다.

### 11.7.2 공개 벤치마크 요약

아래는 Cilium/Isovalent 가 공개한 측정 결과를 요약한 것입니다. 수치는 하드웨어·커널·NIC 에 따라 크게 달라지므로 **경향을 파악하는 용도**로만 사용하고, 실제 값은 11.7.4 방법으로 직접 측정하세요.

| 항목 | 측정 결과 경향 | 출처 |
|---|---|---|
| **eBPF Host Routing vs Legacy** | Legacy(iptables 경유)는 노드 간 직접 통신(베이스라인)보다 처리량이 낮고 지연이 큼. eBPF Host Routing 은 **베이스라인에 근접** (최신 커널에서는 베이스라인을 넘기도 함) | [Cilium Docs – CNI Performance Benchmark](https://docs.cilium.io/en/stable/operations/performance/benchmark/), [Tuning Guide](https://docs.cilium.io/en/stable/operations/performance/tuning/) |
| **VXLAN vs Native Routing** | 터널 모드는 캡슐화 비용으로 처리량이 낮고 CPU 사용률이 높음. 차이는 NIC 오프로드 지원 여부에 따라 달라짐 | 출처 확인 필요 (CNI Performance Benchmark 페이지에는 터널 모드 결과 없음) |
| **정책 계산 확장성** | ingress/egress 규칙 1,000개 + identity 3,000개에서도 L3 정책 계산이 약 2ms (컨트롤 플레인 계산 기준, 패킷 단위 조회 비용 측정 아님) | [Cilium 1.6 릴리스 블로그](https://cilium.io/blog/2019/08/20/cilium-16/) |
| **kube-proxy(iptables) vs eBPF 서비스 LB** | 서비스 수가 늘면 iptables 는 지연·규칙 갱신 시간이 증가(서비스 2만 개 규칙 설치 총 5시간 사례), eBPF 는 서비스 수와 무관. 서비스 1만 개에서 CPU 증가: iptables ≈ 코어의 35%, IPVS ≈ 8% (keepalive 없는 최악 조건) | [Cilium 1.6 릴리스 블로그](https://cilium.io/blog/2019/08/20/cilium-16/), [Cilium 블로그 – Why is the kernel community replacing iptables](https://cilium.io/blog/2018/04/17/why-is-the-kernel-community-replacing-iptables), [Tigera – Comparing kube-proxy modes](https://www.tigera.io/blog/comparing-kube-proxy-modes-iptables-or-ipvs/) |
| **netkit** (veth 대체) | Pod 네트워크가 **호스트 네트워크 수준의 처리량/지연**에 도달 (veth 대비 약 35% 성능 저하 해소) | [Isovalent 블로그 – Cilium netkit (Cilium 1.16)](https://isovalent.com/blog/post/cilium-netkit-a-new-container-networking-paradigm-for-the-ai-era/) |
| **BIG TCP** | 큰 GSO/GRO 패킷으로 패킷당 처리 비용을 줄여 **100G 급 NIC 에서 처리량 향상, 지연 감소**. Isovalent 랩 측정: TPS +42%, Pod 간 p99 지연 2.2배 감소, 샘플 앱 처리량 +15% | [Cilium Tuning Guide – BIG TCP](https://docs.cilium.io/en/stable/operations/performance/tuning/), [Isovalent 블로그 – BIG TCP on Cilium](https://isovalent.com/blog/post/big-tcp-on-cilium/) |

참고 링크:
- Cilium CNI Performance Benchmark: https://docs.cilium.io/en/stable/operations/performance/benchmark/
- Cilium Tuning Guide: https://docs.cilium.io/en/stable/operations/performance/tuning/

### 11.7.3 구성별 기대 성능 비교 (상대 평가)

| 구성 | 노드 간 처리량 | 지연 | CPU 효율 | 요구사항 | Hybrid Nodes 적합 |
|---|---|---|---|---|---|
| ① VXLAN + kube-proxy (워크샵 기본) | ★★☆ | ★★☆ | ★★☆ | 없음 | PoC, 일반 웹 서비스 |
| ② Native + kube-proxy | ★★★ | ★★☆ | ★★☆ | Pod CIDR 라우팅(BGP) | 성능 우선 프로덕션 (native 는 AWS 지원 범위 밖) |
| ③ Native + KPR + eBPF Host Routing | ★★★★ | ★★★★ | ★★★★ | ② + KPR + `bpf.masquerade` + 커널 ≥ 5.10 | 고성능 / 대규모 서비스 |
| ④ ③ + netkit + BIG TCP | ★★★★★ | ★★★★★ | ★★★★★ | ③ + 최신 커널(6.x) + NIC 지원 | GPU·AI 데이터 파이프라인 (지원 범위 확인 필요) |

### MTU 오버헤드 계산

| 노드 MTU | VXLAN Pod MTU | 페이로드 손실 | 비고 |
|---|---|---|---|
| 1500 | 1450 | 약 3.3% | 일반 온프레미스 |
| 9000 (점보) | 8950 | 약 0.6% | 노드 간 점보 프레임을 쓰면 오버헤드가 사실상 무의미 |
| VPN 구간 | 더 작아짐 | IPsec 헤더 추가 | 하이브리드 ↔ 클라우드는 **회선 MTU 기준으로 MSS clamping** 필요 → [09장](09-connectivity-vpn-vs-dx.md) |

> ⚠️ 점보 프레임을 쓰더라도 하이브리드 ↔ 클라우드 경로(VPN/DX/TGW)의 MTU 는 더 작습니다. PMTUD 가 방화벽에서 막히면 **작은 요청은 되는데 큰 응답만 멈추는** 증상이 생깁니다. 회선 구간에서 TCP MSS clamping 을 설정하세요.

### 11.7.4 직접 측정하기 (워크샵 환경에서 실행 가능)

```yaml
# perf.yaml – 하이브리드 노드 2대에 서버/클라이언트를 분산 배치
apiVersion: apps/v1
kind: Deployment
metadata: { name: iperf-server }
spec:
  replicas: 1
  selector: { matchLabels: { app: iperf-server } }
  template:
    metadata: { labels: { app: iperf-server } }
    spec:
      nodeSelector: { eks.amazonaws.com/compute-type: hybrid }
      containers:
        - name: iperf
          image: public.ecr.aws/docker/library/alpine:3.20
          command: ["sh", "-c", "apk add --no-cache iperf3 && iperf3 -s"]
---
apiVersion: v1
kind: Pod
metadata: { name: iperf-client }
spec:
  nodeSelector: { eks.amazonaws.com/compute-type: hybrid }
  affinity:
    podAntiAffinity:            # 서버와 다른 노드에 배치 → 노드 간 경로 측정
      requiredDuringSchedulingIgnoredDuringExecution:
        - labelSelector: { matchLabels: { app: iperf-server } }
          topologyKey: kubernetes.io/hostname
  containers:
    - name: iperf
      image: public.ecr.aws/docker/library/alpine:3.20
      command: ["sh", "-c", "apk add --no-cache iperf3 && sleep infinity"]
```

```bash
kubectl apply -f perf.yaml
SERVER_IP=$(kubectl get pod -l app=iperf-server -o jsonpath='{.items[0].status.podIP}')

# 처리량 (TCP, 4 스트림, 30초)
kubectl exec iperf-client -- iperf3 -c $SERVER_IP -P 4 -t 30
# 역방향
kubectl exec iperf-client -- iperf3 -c $SERVER_IP -P 4 -t 30 -R
# 지연 (ping RTT) – 요청/응답 지연은 netperf TCP_RR 권장
kubectl exec iperf-client -- ping -c 20 $SERVER_IP

# 측정 중 CPU 사용률 (노드에서)
kubectl -n kube-system exec ds/cilium -- top -b -n 1 | head -15
```

측정 시나리오와 결과 기록 템플릿:

| # | 경로 | 구성 | 처리량 (Gbps) | RTT p50 (ms) | 노드 CPU (%) |
|---|---|---|---|---|---|
| 1 | 노드 ↔ 노드 (호스트 네트워크, 베이스라인) | `hostNetwork: true` | | | |
| 2 | 하이브리드 Pod ↔ 하이브리드 Pod (노드 간) | VXLAN | | | |
| 3 | 하이브리드 Pod ↔ 하이브리드 Pod (노드 간) | Native routing | | | |
| 4 | 하이브리드 Pod ↔ 하이브리드 Pod (노드 간) | Native + KPR + eBPF Host Routing | | | |
| 5 | 하이브리드 Pod → 클라우드 Pod (TGW 경유) | - | | | |
| 6 | 하이브리드 Pod → ClusterIP Service | kube-proxy vs KPR | | | |

> 💡 워크샵의 "온프레미스"는 실제로 EC2 이므로 측정 결과는 **EC2 인스턴스 타입의 네트워크 성능**에 좌우되고, 실제 온프레미스 서버와는 다릅니다. 구성 간 **상대 비교** 용도로만 쓰세요. 베이스라인(#1) 대비 비율로 보는 것이 가장 정확합니다.

### 11.7.5 튜닝 체크리스트

| 순서 | 항목 | 설정 | 효과 |
|---|---|---|---|
| 1 | 라우팅 모드 | `routingMode: native` + BGP (AWS 지원 범위 밖) | 캡슐화 제거, MTU 회복 |
| 2 | kube-proxy 대체 | `kubeProxyReplacement: "true"` | 소켓 LB, 서비스 조회 O(1) |
| 3 | eBPF Host Routing | `bpf.masquerade: true` (KPR 필요, 조건이 맞으면 자동 활성화) | iptables 우회 |
| 4 | Bandwidth Manager | `bandwidthManager.enabled: true`, `bandwidthManager.bbr: true` | EDT 기반 Pod egress 제한, BBR 혼잡 제어 (회선 지연이 큰 하이브리드 구간에서 유리) |
| 5 | MTU | 노드 점보 프레임 + 회선 구간 MSS clamping | 노드 간 처리량 향상 |
| 6 | BIG TCP | `enableIPv4BIGTCP: true` | 100G 급 NIC 에서 처리량 향상 |
| 7 | netkit | `bpf.datapathMode: netkit` | veth 오버헤드 제거 |
| 8 | 호스트 | CPU 거버너 `performance`, IRQ 어피니티, NIC 큐 수 | 측정 편차 감소 |

> 4~7번은 AWS 지원 범위와 커널 요구사항을 반드시 확인하세요. 한 번에 하나씩 바꾸고 11.7.4 측정을 반복해야 어느 설정이 효과가 있었는지 알 수 있습니다.

```bash
# 현재 활성화된 데이터패스 기능 확인
kubectl -n kube-system exec ds/cilium -- cilium-dbg status --verbose | \
  grep -E "KubeProxyReplacement|Host Routing|Masquerading|Routing|BandwidthManager|BIG TCP|Device Mode|MTU"
```
```
KubeProxyReplacement:   True
Routing:                Network: Native   Host: BPF
Masquerading:           BPF   [eth0]   10.85.0.0/16 [IPv4: Enabled]
BandwidthManager:       EDT with BPF [BBR] [eth0]
Device Mode:            veth
```
`Host: Legacy` 로 나오면 eBPF Host Routing 이 켜지지 않은 것입니다. 보통 KPR 이나 BPF masquerade 가 꺼져 있거나 커널 버전이 낮은 경우입니다.

## 11.8 노드 OS / 커널 요구사항

| 기능 | 최소 커널 (참고) |
|---|---|
| Cilium 기본 동작 (v1.18) | 5.10 이상 필수 (RHEL 8.10 은 4.18 백포트 커널을 동등 취급. Cilium 버전별 System Requirements 확인) |
| eBPF Host Routing | 5.10 |
| Bandwidth Manager / BBR | 5.1 / 5.18 |
| BIG TCP (IPv4) | 6.3 |
| netkit | 6.8 |

Hybrid Nodes 지원 OS(Ubuntu 20.04/22.04/24.04, RHEL 8/9, Amazon Linux 2023, Bottlerocket VMware 변형)는 대부분 기본 기능 요건을 충족하지만, AWS 는 **Ubuntu 20.04 와 RHEL 8** 에서 Cilium v1.18.3 을 지원하지 않습니다(커널 ≥ 5.10 요구). **RHEL 8(4.18 계열 + 백포트)** 은 v1.17 을 쓰더라도 일부 고급 기능을 쓸 수 없을 수 있습니다. 고성능 구성이 목표라면 커널 6.x 계열 OS 를 선택하세요.

## 11.9 트러블슈팅 치트시트

| 증상 | 확인 | 흔한 원인 |
|---|---|---|
| 노드 `NotReady`, Cilium Pod `Running` | `kubectl get ciliumnode <n> -o yaml` 의 `podCIDRs` | IPAM 풀 소진, Operator 미동작 |
| 하이브리드 Pod 끼리는 되는데 클라우드 → 하이브리드 Pod 가 안 됨 | `cilium bgp routes advertised`, 라우터 RIB, TGW 라우트 | PodCIDR 미광고, 라우터 prefix 필터 |
| 같은 노드 Pod 만 통신됨 (VXLAN) | `cilium-health status`, 노드 간 `UDP 8472` | 방화벽에서 8472 차단 |
| 큰 응답만 멈춤 (curl 은 hang, ping 은 됨) | `ping -M do -s 1400 <ip>` | MTU / PMTUD 차단 |
| 정책 적용 후 일부만 차단 | `hubble observe --verdict DROPPED` | 클라우드 Pod 를 라벨로 허용 (CIDR 로 허용해야 함) |
| 업그레이드 중 순간 단절 | BGP 세션 로그 | Graceful Restart 미설정 |
| ClusterIP 가 간헐적으로 실패 (KPR) | `cilium-dbg service list`, kube-proxy Pod 위치 | kube-proxy 와 KPR 동시 동작 |

```bash
# 진단 번들 (지원 문의 시 첨부)
cilium sysdump --node-list <hybrid-node-name>
```

---
이전: [10. 온프레미스 인그레스](10-onprem-ingress.md) · 다음: [12. Access Entry / Pod Identity / IRSA](12-access-entry-pod-identity-irsa.md) · 실습: [Lab 04. Cilium 설치](../workshop/labs/04-cni-cilium.md)
