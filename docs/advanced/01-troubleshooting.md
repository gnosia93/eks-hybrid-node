# A1. 장애 분석 실전 – 패킷을 따라가며 원인 찾기

하이브리드 노드 장애의 대부분은 **"어느 구간에서 패킷이 사라지는가"** 문제입니다. 이 문서는 증상별 점검 순서와, 패킷을 구간별로 따라가는 도구 사용법을 정리합니다.

## A1.1 기본 원칙 – 구간을 나눠서 본다

```
[클라우드 Pod] → [EC2 노드] → [VPC 라우트] → [TGW] → [VPN/DX] → [온프렘 라우터] → [하이브리드 노드] → [Pod]
```

1. **출발점과 도착점을 정한다** – 누가(IP) 누구에게(IP:포트) 보내는가
2. **양 끝에서 동시에 캡처한다** – 출발 노드에서 나갔는데 도착 노드에 안 왔다면 그 사이(라우팅·방화벽) 문제
3. **응답 방향도 본다** – 요청은 도착했는데 응답이 안 오면 비대칭 라우팅이나 상태 기반 방화벽 문제
4. **한 번에 하나만 바꾼다**

## A1.2 증상별 점검 순서

| 증상 | 의심 구간 | 점검 순서 |
|---|---|---|
| 조인 후 노드 `NotReady` | CNI | ① CNI 설치 전이면 정상 단계 ② `kubectl -n kube-system get pod -l k8s-app=cilium -o wide` ③ `cilium-dbg status` ④ IPAM 풀 소진 여부 (`kubectl get ciliumnodes`) |
| `kubectl logs/exec` 타임아웃 (노드는 Ready) | 컨트롤 플레인 → 노드:10250 | ① VPC 라우트 테이블에 Remote Node CIDR → TGW ② 온프렘 방화벽에서 클러스터 ENI 서브넷 → 10250 허용 ③ 노드에서 `tcpdump -ni any tcp port 10250` 으로 SYN 도착 확인 |
| `failed calling webhook` | 컨트롤 플레인 → 웹훅 Pod IP | ① 웹훅 Pod 가 어느 노드에 있나 ② 하이브리드라면 Pod CIDR 라우팅 여부 ③ 불가하면 웹훅을 EC2 노드로 ([14장](../14-snat-masquerade-guide.md)) |
| 서비스 호출이 **가끔** 실패 | ClusterIP 백엔드 혼합 | ① `kubectl get endpointslice -l kubernetes.io/service-name=<svc> -o wide` 로 백엔드 위치 확인 ② 온프렘 백엔드로 갈 때만 실패하는지 ③ Hubble 로 드롭 확인 |
| DNS 가 **가끔** 안 풀림 | CoreDNS 위치 | ① CoreDNS Pod 위치 ② 클라우드 Pod 의 질의가 온프렘 CoreDNS 로 가는지 ③ 양쪽 배치 + `trafficDistribution` |
| 작은 요청은 되는데 **큰 응답만 멈춤** | MTU | ① DF 비트 ping 테스트(A1.5) ② 회선 구간 MSS clamping ③ Pod MTU 확인 |
| ALB 타깃 `unhealthy` | ALB → Pod IP | ① 타깃이 Pod IP 인지 노드 IP 인지 ② Pod CIDR 경로 ③ 헬스체크 포트 방화벽(ALB 서브넷 출발) |
| 노드 교체 후 일부 Pod 통신 불가 | 정적 라우트 / BGP | ① 새 노드의 PodCIDR (`kubectl get ciliumnode <node> -o jsonpath='{.spec.ipam.podCIDRs}'`) ② 라우터에 그 경로가 있나 |

## A1.3 도구 ① – tcpdump (구간 확인의 기본)

```bash
# 하이브리드 노드에서: 특정 Pod IP 관련 패킷
sudo tcpdump -ni any host 10.244.1.5

# 노드 간 VXLAN 터널 트래픽 (Cilium 기본 UDP 8472)
sudo tcpdump -ni any udp port 8472

# 컨트롤 플레인 → kubelet
sudo tcpdump -ni any tcp port 10250 and 'tcp[tcpflags] & tcp-syn != 0'

# BGP 세션 (TCP 179)
sudo tcpdump -ni any tcp port 179
```

**특정 Pod 의 트래픽만 캡처하기 – 호스트 쪽 veth(lxc) 인터페이스에서**

nodeadm 은 `crictl`·`jq` 를 설치하지 않으므로, Cilium 에게 Pod 의 호스트 쪽 인터페이스 이름을 물어보는 방법이 가장 간단합니다.

```bash
# (로컬) Pod IP 로 Cilium endpoint 를 찾고 인터페이스 이름 확인
cdbg endpoint list | grep 10.85.0.215          # 첫 번째 열이 endpoint ID
cdbg endpoint get <ID> -o jsonpath='{[0].status.networking.interface-name}'
# → lxc67404027f327

# (노드) 그 인터페이스에서 캡처
sudo tcpdump -ni lxc67404027f327
```

> Pod netns 안에서 직접 캡처하려면 `sudo ctr -n k8s.io task ls` 로 PID 를 찾은 뒤 `sudo nsenter -t <PID> -n tcpdump -ni eth0` 를 씁니다 (`ctr` 은 containerd 와 함께 설치됨).

> **읽는 법:** SYN 은 보이는데 SYN-ACK 가 없으면 → 도착 쪽까지 못 갔거나 응답 경로 문제. 양쪽 노드에서 동시에 캡처해 어느 쪽에서 사라지는지 비교합니다.

## A1.4 도구 ② – Hubble (Cilium 의 흐름 관측)

Hubble 은 Cilium 데이터패스를 지나는 흐름을 **Pod 이름·정책 판정과 함께** 보여 줍니다. tcpdump 보다 "왜 드롭됐는지"를 바로 알 수 있습니다.

> ⚠️ **실측(2026-12-17, EKS Cilium 1.18.5-0)에서 확인한 주의점**
> - 워크샵 `cilium-values.yaml` 은 Hubble Relay 를 켜지 않습니다. `--set hubble.relay.enabled=true` 와 `hubble.relay.nodeSelector`(하이브리드 노드)가 필요합니다.
> - AWS 빌드 차트는 **`hubble-relay` 이미지를 ECR Public 에 제공하지 않습니다**(`public.ecr.aws/eks/cilium/hubble-relay:v1.18.5-0` → NotFound). 업스트림 이미지(`quay.io/cilium/hubble-relay:v1.18.5`, `useDigest=false`)로 바꾸면 동작하지만 AWS 지원 범위 밖입니다.
> - 로컬 `hubble` CLI 버전이 클러스터보다 높으면 `invalid fieldmask` 에러가 납니다(CLI 1.20 ↔ Cilium 1.18). **CLI 버전을 Cilium 과 맞추거나**, Relay 없이 에이전트 안의 CLI 를 씁니다(그 노드의 흐름만 보임):
>   `kubectl -n kube-system exec $CILIUM_POD -c cilium-agent -- hubble observe --verdict DROPPED`

```bash
# Hubble Relay 에 접속 (cilium CLI)
cilium hubble port-forward &

# 드롭된 흐름만 보기 – 가장 먼저 볼 것
hubble observe --verdict DROPPED

# 특정 Pod 관련 흐름
hubble observe --pod default/inference-7d9f --follow

# 특정 목적지 IP / 포트
hubble observe --to-ip 10.244.1.5 --port 8080

# DNS 질의 확인 – DNS 가시성(L7 DNS 정책)이 설정된 Pod 만 보임. 기본 설치에서는 결과 없음
hubble observe --protocol dns --pod default/api-xxx
```

| 드롭 사유 (예) | 의미 |
|---|---|
| `Policy denied` | NetworkPolicy 에 막힘 → 정책 확인 |
| `Stale or unroutable IP` | 목적지 Pod 가 없어졌거나 경로 없음 |
| `No mapping for NAT masquerade` | SNAT 상태 문제 |
| `Unsupported L3 protocol` | 데이터패스가 처리 못 하는 패킷. IPv4 전용 클러스터에서 Pod 의 IPv6 Router Solicitation(ICMPv6)이 늘 이렇게 보이며 **무시해도 됨** |

> Hubble 은 **Cilium 이 있는 노드(하이브리드 노드)** 의 흐름만 봅니다. EC2 노드(VPC CNI) 구간은 VPC Flow Logs 로 봅니다.

## A1.5 도구 ③ – `cilium-dbg` (데이터패스 상태 직접 확인)

Cilium 에이전트 Pod 안에서 실행합니다.

```bash
CILIUM_POD=$(kubectl -n kube-system get pod -l k8s-app=cilium \
  --field-selector spec.nodeName=<node> -o name)
alias cdbg="kubectl -n kube-system exec $CILIUM_POD -c cilium-agent -- cilium-dbg"

cdbg status --verbose          # 전체 상태. 예: "Routing: Network: Tunnel [vxlan]   Host: Legacy", "Masquerading: IPTables" 
cdbg endpoint list             # 이 노드의 Pod(endpoint) 와 Identity, 정책 적용 상태
cdbg service list              # Service → 백엔드 매핑 (KPR=false 여도 하이브리드 Pod 의 ClusterIP 처리용으로 채워짐)
cdbg bpf lb list               # BPF LB 맵의 실제 내용
cdbg bpf ct list global | grep 10.244.1.5   # conntrack 항목
cdbg bpf nat list | grep 10.244.1.5         # SNAT 항목 – bpf.masquerade=true 일 때만. 기본(iptables masquerade)은 맵이 없어 에러 → 노드에서 conntrack/iptables -t nat 확인
cdbg bpf ipcache list          # IP → Identity 매핑 (원격 노드 Pod 포함)
cdbg monitor --type drop       # 실시간 드롭 이벤트 (Hubble 이 없을 때)
```

**MTU 테스트 (DF 비트로 경로 MTU 확인)**

```bash
# 1400 바이트 패킷 = 1372(payload) + 28(IP/ICMP 헤더), 단편화 금지
ping -M do -s 1372 <대상 IP>
# "Message too long" 또는 응답 없음 → 경로 중 MTU 가 더 작음. 크기를 줄여 가며 한계 찾기
```

> Site-to-Site VPN 은 PMTUD 를 지원하지 않으므로, 한계를 찾았으면 라우터에서 **TCP MSS clamping** 을 적용하거나 Pod MTU 를 그 이하로 고정합니다.

## A1.6 클라우드 쪽 확인

| 확인 | 방법 |
|---|---|
| VPC 라우트 | `aws ec2 describe-route-tables --filters Name=vpc-id,Values=<vpc>` 에서 Remote Node/Pod CIDR → TGW |
| TGW 라우트 | `aws ec2 search-transit-gateway-routes --transit-gateway-route-table-id <id> --filters Name=type,Values=static,propagated` |
| VPN 터널 / BGP | 콘솔 또는 CloudWatch `TunnelState`, BGP 상태 |
| 패킷 도달 여부 | VPC Flow Logs (클러스터 ENI, EC2 노드 ENI) – `REJECT` 면 보안 그룹/NACL |
| 컨트롤 플레인 쪽 | 컨트롤 플레인 로그 (`api`, `authenticator`) – 노드 인증 실패, 웹훅 호출 에러 |

## A1.7 실측 결과 (2026-12-17, 워크샵 환경 · EKS 1.35 · Cilium 1.18.5-0 · static/BGP 모드)

| 테스트 | 결과 |
|---|---|
| CNI 설치 전 노드 상태 | `NotReady` → Cilium 설치 후 `Ready` (표 첫 행과 일치) |
| `cilium-dbg status/endpoint/service/bpf lb/bpf ct/bpf ipcache/map list/monitor` | 모두 동작. `bpf nat list` 만 iptables masquerade 환경에서 에러 (위 주석) |
| tcpdump (Pod IP, UDP 8472, lxc 인터페이스) | 동작. `crictl`·`jq` 는 노드에 없음 |
| Hubble | Relay 이미지·CLI 버전 이슈 해결 후 동작 (A1.4 주의점) |
| DF ping (`-M do -s 1372`) | 동작. 워크샵은 TGW(MTU 8500) 구간이라 1500 도 통과 – 실제 VPN 에서는 더 작게 나옴 |
| Pod CIDR 경로 삭제 | 클라우드 → Service·Pod IP, 컨트롤 플레인 → Pod IP 가 ❌, kubelet(노드 IP)·아웃바운드는 ✅ |
| 노드에서 10250 차단 | `kubectl logs` 타임아웃, 노드는 계속 `Ready` (표 두 번째 행과 일치) |
| AWS 라우트 확인 명령 (A1.6) | 동작 |

## A1.8 실습 제안

워크샵 [Lab 09](../../workshop/labs/09-routing-modes.md) 환경에서 일부러 장애를 만들어 위 순서대로 찾아보세요.

1. TGW 라우트에서 Pod CIDR 경로 삭제 → 웹훅 실패 재현 → Hubble·tcpdump 로 구간 확인
2. 온프렘 쪽 보안 그룹에서 10250 차단 → `kubectl logs` 타임아웃 재현
3. 노드 MTU 를 일부러 낮춤 → 큰 응답만 멈추는 증상 재현 → DF ping 으로 확인
