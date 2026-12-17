# A2. BGP 운영 – 피어링 설계부터 장애 시 수렴까지

Direct Routing 방식에서 BGP 는 **두 군데**에 있습니다. 둘을 구분하는 것이 출발점입니다.

```
[하이브리드 노드 – Cilium] ──① BGP (Pod CIDR 광고)──▶ [온프렘 ToR/코어 라우터] ──② BGP (DX VIF / VPN)──▶ [AWS VGW·TGW·DXGW]
```

- **① 노드 ↔ 온프렘 라우터:** Cilium BGP Control Plane 이 노드별 PodCIDR(예: /25)을 광고
- **② 온프렘 라우터 ↔ AWS:** 라우터가 ①로 배운 경로를 AWS 로 다시 광고 (재분배)

## A2.1 피어링 설계

### ASN 계획

| 방식 | 구성 | 장단점 |
|---|---|---|
| **모든 노드 같은 ASN + 라우터와 eBGP** | 노드 ASN 65010, 라우터 ASN 65000 | 단순. 라우터 설정은 피어 그룹 하나 |
| **랙(ToR)별 노드 ASN** | 랙 A 노드 65011, 랙 B 65012 … | 경로에 랙 정보가 남아 추적 쉬움, 설정은 늘어남 |

- Private ASN 범위(64512–65534)를 사내 ASN 계획과 충돌 없이 배정합니다.
- 노드가 자주 추가·교체되므로 라우터 쪽은 **피어 그룹 + 동적 이웃(listen range)** 을 지원하는지 확인합니다. 지원하면 노드 서브넷 전체를 허용 범위로 두고 노드별 설정이 필요 없습니다.

### Cilium 쪽 리소스 (v2 CRD, Cilium 1.18 기준)

| 리소스 | 역할 |
|---|---|
| `CiliumBGPClusterConfig` | 어떤 노드(nodeSelector)가 어떤 ASN 으로 누구와 피어링할지 |
| `CiliumBGPPeerConfig` | 피어 공통 설정 – 타이머, Graceful Restart, 주소 패밀리, 어떤 광고를 쓸지 |
| `CiliumBGPAdvertisement` | 무엇을 광고할지 – `PodCIDR`, `Service`(LoadBalancerIP 등) |
| `CiliumBGPNodeConfigOverride` | 특정 노드만 router-id·로컬 주소 등 덮어쓰기 |

> 멀티 사이트라면 `CiliumBGPClusterConfig` 를 **사이트별 nodeSelector** 로 나눠 각 사이트 노드가 자기 사이트 라우터와만 피어링하게 합니다.

## A2.2 경로 필터 – 라우터에서 반드시 거는 것

노드는 사람이 직접 관리하지 않는 BGP 스피커입니다. 설정 실수나 버그로 이상한 경로를 광고해도 망 전체가 영향받지 않게 **라우터 쪽에서 막아야** 합니다.

| 필터 | 예시 | 목적 |
|---|---|---|
| **수신 prefix 제한** | `10.85.0.0/16` 범위의 `/24~/26` 만 수신 (Pod CIDR 범위 + 블록 크기) | 엉뚱한 대역 광고 차단 |
| **기본 경로 수신 거부** | `0.0.0.0/0` 거부 | 노드가 기본 경로를 가로채는 사고 방지 |
| **max-prefix** | 노드당 수십 개 이하 | 폭주 광고 시 세션 차단 |
| **노드로 보내는 경로 최소화** | 노드에는 기본 경로 또는 필요한 대역만 | 노드 라우팅 테이블 단순화 |

## A2.3 AWS 로 넘길 때 – 경로 개수 한도 (자주 놓치는 부분)

노드별 /25 를 그대로 AWS 로 재광고하면 **노드 수만큼 경로가 늘어납니다.** AWS 쪽에는 받을 수 있는 경로 수 한도가 있습니다.

| 연결 | 온프렘 → AWS 경로 한도 (작성 시점) | 초과 시 |
|---|---|---|
| DX Private / Transit VIF (BGP 세션당) | IPv4 기본 **100** (prefix controls 로 최대 1,000 까지 증설 요청 가능) | **BGP 세션이 DOWN** 됨 |
| Site-to-Site VPN on VGW | 동적 경로 **100** (증설 불가) | 초과분 미반영 |
| Site-to-Site VPN on TGW | 동적 경로 **1,000** (증설 불가) | 초과분 미반영 |

출처: [Direct Connect quotas](https://docs.aws.amazon.com/directconnect/latest/UserGuide/limits.html), [Site-to-Site VPN quotas](https://docs.aws.amazon.com/vpn/latest/s2svpn/vpn-limits.html)

**대응: AWS 방향은 요약(aggregate) 경로로 광고합니다.**

```
노드 → 라우터:   10.85.0.0/25, 10.85.0.128/25, 10.85.1.0/25 … (노드 수만큼)
라우터 → AWS:    10.85.0.0/16 하나 (요약)
```

- 요약하면 AWS 쪽 경로는 1개로 고정되고, 노드가 늘어도 한도에 걸리지 않습니다.
- 대신 **요약 경로 안의 특정 노드가 죽어도 AWS 는 모릅니다.** 해당 /25 로 가는 트래픽은 라우터까지 와서 라우터가 처리(드롭)합니다. 라우터에 null route(블랙홀) 를 함께 두어 루프를 막습니다.
- 멀티 사이트라면 **사이트별로 연속된 대역**을 배정해야 사이트 단위 요약이 가능합니다. 다만 AWS 지원 IPAM 은 클러스터 단위 풀(cluster-pool)이라 사이트별 대역 분리가 어렵습니다 → [A4](04-large-scale-operations.md) 의 클러스터 분할 전략 참고.

## A2.4 수렴 시간 – 노드가 죽으면 경로는 언제 빠지나

| 상황 | 경로 철회 시점 | 조정 방법 |
|---|---|---|
| 노드가 **갑자기 죽음** (전원·커널 패닉) | 라우터의 **Hold Timer 만료 후** (Cilium 기본 Hold 90초 / Keepalive 30초) | 타이머 단축 (예: Hold 9 / Keepalive 3), 또는 라우터 쪽 BFD (Cilium 지원 여부는 버전 확인) |
| 노드를 **정상 종료**(drain 후 shutdown) | 세션이 정상 종료되며 즉시 철회 | – |
| **Cilium 에이전트 재시작** (업그레이드 등) | Graceful Restart 가 없으면 세션이 끊겨 경로가 잠시 빠짐 | `CiliumBGPPeerConfig` 에 **Graceful Restart** 활성화 **+ 라우터에서 노드별 고정 neighbor** – 재시작 동안 라우터가 경로 유지 |

```yaml
apiVersion: cilium.io/v2
kind: CiliumBGPPeerConfig
metadata: { name: onprem-tor }
spec:
  timers:
    holdTimeSeconds: 9
    keepAliveTimeSeconds: 3
  gracefulRestart:
    enabled: true
    restartTimeSeconds: 120
  families:
  - afi: ipv4
    safi: unicast
    advertisements:
      matchLabels: { advertise: bgp }
```

> ⚠️ **실측(2026-12-17, 워크샵 FRR + Cilium 1.18.5-0):**
> - 노드에서 TCP 179 를 차단하자 **약 8초**(Hold 9초) 만에 그 노드의 /25 가 라우터에서 빠졌고, 다른 노드 경로는 영향이 없었습니다.
> - Graceful Restart 를 켠 상태에서 Cilium 에이전트 Pod 를 재시작하자 **경로가 약 10초 동안 빠졌다가** 다시 들어왔습니다. 라우터가 `bgp listen range`(동적 이웃)로 피어링하면 세션이 끊길 때 피어 자체를 지우기 때문에 Graceful Restart 가 경로를 붙잡지 못합니다. **무중단 재시작이 중요하면 라우터에 노드별 고정 neighbor 를 설정**하세요(노드 추가 시 라우터 설정 변경이 필요해지는 트레이드오프).

> 타이머를 너무 짧게 하면 일시적인 지연에도 세션이 흔들립니다(flapping). 라우터와 같은 값으로 맞추고, 운영 중 세션 리셋 횟수를 모니터링하세요.

## A2.5 Service(LB IP) 광고

LB IPAM 으로 할당한 Service VIP 를 BGP 로 광고하면 온프렘에서 VIP 로 바로 접근할 수 있습니다([10장](../10-onprem-ingress.md)).

| 설정 | 동작 |
|---|---|
| `externalTrafficPolicy: Cluster` | 모든 노드가 VIP 를 광고 → 라우터가 ECMP 로 분산, 노드 간 한 번 더 전달·원본 IP SNAT |
| `externalTrafficPolicy: Local` | **해당 Pod 가 있는 노드만** 광고 → 원본 IP 유지, 불필요한 홉 없음 |

> 라우터의 ECMP 경로 수 한도와 해시 방식(5-tuple)을 확인하세요. 노드 추가·삭제 시 해시가 바뀌어 일부 연결이 재설정될 수 있습니다.

## A2.6 검증 명령

```bash
# Cilium 쪽 (cilium CLI)
cilium bgp peers                                   # 세션 상태 (Established 여부), 수신/광고 경로 수
cilium bgp routes advertised ipv4 unicast          # 광고 중인 경로
cilium bgp routes available ipv4 unicast           # 로컬 RIB

# Kubernetes 리소스 상태
kubectl get ciliumbgpnodeconfig <node> -o jsonpath='{.status}'   # peeringState, 실제 적용된 타이머(appliedHoldTimeSeconds) 등

# 에이전트 안에서 (cilium CLI 가 없을 때)
kubectl -n kube-system exec ds/cilium -c cilium-agent -- cilium-dbg bgp peers
kubectl get ciliumnode <node> -o jsonpath='{.spec.ipam.podCIDRs}'   # 이 노드가 광고해야 할 PodCIDR
```

라우터 쪽에서는 (벤더별 명령) **이웃 상태**, **수신 경로가 필터를 통과했는지**, **AWS 로 요약 경로가 나가는지**를 확인합니다. AWS 쪽은 TGW 라우트 테이블의 propagated 경로와 DX/VPN BGP 상태를 봅니다.

> 위 명령은 워크샵 환경(BGP 모드)에서 모두 동작을 확인했습니다 (2026-12-17).

## A2.7 운영 체크리스트

- [ ] 라우터 수신 prefix 필터 / 기본 경로 거부 / max-prefix
- [ ] AWS 방향 요약 경로 + 라우터 null route
- [ ] DX·VPN 경로 한도 대비 광고 경로 수 확인
- [ ] 타이머 값 라우터와 일치, Graceful Restart 활성화 (동적 이웃이면 효과 없음 – 고정 neighbor 검토)
- [ ] BGP 세션 상태·리셋 횟수 모니터링 알람
- [ ] 노드 교체 시 새 PodCIDR 이 광고되는지 확인 절차
