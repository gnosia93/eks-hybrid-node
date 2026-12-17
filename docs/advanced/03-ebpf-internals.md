# A3. eBPF / Cilium 내부 구조 – 패킷이 커널 안에서 지나는 길

[11장](../11-cilium-deep-dive.md)이 "무엇을 설정하는가"였다면, 이 문서는 **"설정하면 커널 안에서 무슨 일이 일어나는가"** 를 다룹니다. 장애 분석([A1](01-troubleshooting.md))에서 `cilium-dbg` 출력을 읽으려면 이 구조를 알아야 합니다.

## A3.1 eBPF 를 한 문장으로

**커널 안의 특정 지점(훅)에 작은 프로그램을 붙여, 패킷이 지날 때마다 실행하게 하는 기술**입니다. 프로그램은 커널이 검증(verifier)한 뒤 JIT 컴파일되어 실행되고, 상태는 **BPF 맵**(커널 안의 키-값 저장소)에 보관합니다.

iptables 가 "규칙 목록을 순서대로 확인"하는 방식이라면, eBPF 는 "프로그램이 해시 맵을 조회"하는 방식입니다. 그래서 규칙(서비스·정책)이 늘어도 조회 비용이 크게 늘지 않습니다.

## A3.2 Cilium 이 프로그램을 붙이는 위치 (훅)

```
            ┌────────────── Pod ──────────────┐
            │  앱 → connect()  ← ⓐ 소켓 훅      │
            │        eth0                     │
            └─────────┬───────────────────────┘
                      │ veth (호스트 쪽: lxcXXXX)  ← ⓑ TC 훅 (Pod 에서 나가는 패킷)
            ┌─────────▼──────── 호스트 ────────┐
            │  cilium_host / cilium_vxlan      ← ⓒ TC 훅 (터널·호스트 장치)
            │  물리 NIC (eth0)                 ← ⓓ TC 훅 + (선택) XDP 훅
            └─────────────────────────────────┘
```

| 훅 | 위치 | Cilium 이 하는 일 |
|---|---|---|
| ⓐ **소켓 (cgroup) 훅** | 앱이 `connect()`/`sendmsg()` 할 때 | **소켓 LB**: ClusterIP 를 그 순간 백엔드 Pod IP 로 바꿈 (KPR 사용 시). 패킷 단위 DNAT 이 필요 없음 |
| ⓑ **TC (lxc 장치)** | Pod 가 보낸 패킷이 호스트로 들어올 때 | Egress 정책, (소켓 LB 가 없으면) Service DNAT, 목적지 판단(로컬/원격/외부), 터널 캡슐화 결정 |
| ⓒ **TC (cilium_vxlan 등)** | 터널 송수신 | VXLAN 캡슐화·해제 |
| ⓓ **TC / XDP (물리 NIC)** | 노드로 들어오는 외부 패킷 | NodePort·LB 처리, Masquerade(SNAT). XDP 는 드라이버 단에서 가장 먼저 처리(가속) |

**실측(워크샵 하이브리드 노드, `bpftool net show`)** – 실제로 붙어 있는 프로그램입니다.

```
tc:
ens5(2)            tcx/ingress cil_from_netdev      ← ⓓ 물리 NIC
cilium_host(4)     tcx/ingress cil_to_host          ← 호스트 장치
cilium_host(4)     tcx/egress  cil_from_host
cilium_vxlan(5)    tcx/ingress cil_from_overlay     ← ⓒ 터널 수신
cilium_vxlan(5)    tcx/egress  cil_to_overlay       ← ⓒ 터널 송신
lxcd3b7e974290f(9) tcx/ingress cil_from_container   ← ⓑ Pod 가 보낸 패킷
xdp:               (없음 – XDP 가속은 기본 비활성)
```

워크샵 기본값(`kubeProxyReplacement: "false"`)에서는 `cilium-dbg status --verbose` 에 `Socket LB: Disabled` 로 나오고 cgroup 소켓 훅도 붙지 않습니다. 이 경우 하이브리드 Pod 의 ClusterIP 변환은 ⓐ가 아니라 **ⓑ(lxc TC)** 에서 일어납니다.

> **14장과 연결:** ClusterIP 변환이 **호출한 쪽 노드**(ⓐ 또는 ⓑ)에서 일어나기 때문에, 변환 결과인 Pod IP 로 가는 경로가 없으면 실패합니다. EC2 노드(VPC CNI)에서는 Cilium 대신 kube-proxy(iptables) 가 같은 역할을 합니다.

## A3.3 주요 BPF 맵

| 맵 (이름은 버전에 따라 다름) | 키 → 값 | 용도 |
|---|---|---|
| **LB 서비스/백엔드 맵** | Service IP:포트 → 백엔드 목록 | Service 로드밸런싱 (`cilium-dbg bpf lb list`) |
| **Conntrack (CT) 맵** | 5-tuple → 연결 상태 | 응답 패킷을 같은 백엔드·같은 변환으로 처리 (`bpf ct list global`) |
| **NAT 맵** | 원래 주소 ↔ 변환 주소 | Masquerade(SNAT) 상태 (`bpf nat list`) |
| **ipcache** | IP/CIDR → Security Identity (+ 터널 목적지 노드) | 어떤 IP 가 어떤 워크로드인지, 어느 노드로 보낼지 (`bpf ipcache list`) |
| **정책 맵 (endpoint 별)** | (Identity, 포트, 방향) → 허용/거부 | NetworkPolicy 판정 |

전체 목록은 `cilium-dbg map list` 로 볼 수 있습니다.

## A3.4 Identity 기반 정책 – IP 가 아니라 "레이블"로 판단

1. Cilium 은 Pod 레이블 조합마다 **숫자 Security Identity** 를 부여합니다. (예: `app=api,ns=prod` → 12345)
2. 같은 레이블을 가진 Pod 는 몇 개든 **같은 Identity** 입니다.
3. 각 노드는 ipcache 로 "이 IP 는 Identity 12345" 를 알고 있습니다.
4. 정책 판정은 **IP 가 아니라 Identity** 로 합니다 → Pod 가 재시작돼 IP 가 바뀌어도 정책 맵을 다시 쓸 필요가 없습니다.

```
패킷 도착 → ipcache: 출발 IP 10.244.2.8 → Identity 12345
          → 정책 맵: (12345, TCP 8080, ingress) → 허용 ✅
```

> 하이브리드 노드에서 클라우드 Pod(VPC CNI) IP 는 Cilium 이 관리하지 않으므로 **`world` 또는 CIDR 기반 Identity** 로 취급됩니다. 실측에서도 `cilium-dbg bpf ipcache list` 에 VPC 쪽 IP 가 `identity=16777217`(로컬 CIDR Identity 범위)로 보였습니다. 클라우드 Pod 를 레이블로 허용하는 정책은 하이브리드 쪽에서 기대대로 동작하지 않을 수 있으니, 이 구간은 CIDR 기반 규칙으로 설계합니다.

## A3.5 패킷 경로 따라가기 – 하이브리드 Pod A → 다른 노드의 Pod B (VXLAN)

```
[노드1] Pod A (10.244.1.5) ── 목적지 svc ClusterIP
  ⓐ 소켓 LB: ClusterIP → Pod B 10.244.2.8 로 변환 (connect 시점, KPR 사용 시. 아니면 ⓑ에서 변환)
  ⓑ lxc TC: Egress 정책 확인 → ipcache 조회: 10.244.2.8 은 노드2(192.168.10.22) 소속
  ⓒ cilium_vxlan: 바깥 헤더 [192.168.10.21 → 192.168.10.22, UDP 8472] 로 캡슐화
  ⓓ 물리 NIC → 사내망
[노드2] 물리 NIC → cilium_vxlan: 캡슐 해제
  → ipcache: 출발지 Identity 확인 → Pod B 의 Ingress 정책 판정 → lxc → Pod B
```

**Pod A → 클러스터 밖(예: S3, VPC)** 이라면 ⓑ에서 "외부"로 판단되고, ⓓ에서 **노드 IP 로 Masquerade** 된 뒤 나갑니다. 이 동작이 SNAT 방식의 기본값입니다.

## A3.6 Host Routing – Legacy vs eBPF

| | Legacy Host Routing | eBPF Host Routing |
|---|---|---|
| 경로 | 패킷이 호스트 커널 스택(iptables·라우팅)을 거침 | BPF 프로그램이 목적지 장치로 바로 전달 (`bpf_redirect_*`) |
| 성능 | iptables·netfilter 비용 발생 | 노드 간 직접 통신 수준에 근접 |
| 조건 | – | KPR + BPF Masquerade + 커널 5.10 이상 |
| 확인 | `cilium-dbg status` 의 `Host Routing: Legacy` | `Host Routing: BPF` |

## A3.7 더 깊이 보기

- `cilium-dbg monitor -v` : 패킷이 어떤 BPF 프로그램 단계를 지나는지 추적 이벤트
- `bpftool prog show` / `bpftool net show` / `bpftool cgroup tree /run/cilium/cgroupv2` : 붙어 있는 BPF 프로그램과 훅 위치. 노드(Ubuntu)에는 없으므로 **Cilium 에이전트 컨테이너 안의 `bpftool`** 을 씁니다 (`kubectl -n kube-system exec <cilium-pod> -c cilium-agent -- bpftool net show`)
- Cilium Docs – eBPF Datapath: https://docs.cilium.io/en/stable/network/ebpf/
- Cilium Docs – Life of a Packet: https://docs.cilium.io/en/stable/network/ebpf/lifeofapacket/
