# 09. 하이브리드 연결: Site-to-Site VPN vs Direct Connect, 추천 아키텍처

EKS Hybrid Nodes 는 컨트롤 플레인이 리전에 있으므로 **온프레미스 ↔ AWS 회선이 클러스터의 생명선**입니다.
이 장은 두 연결 방식을 비교하고, 규모와 요건에 따라 추천하는 아키텍처를 정리합니다.

## 9.1 한눈에 비교

| 항목 | **AWS Site-to-Site VPN** | **AWS Direct Connect (DX)** |
|---|---|---|
| 회선 | **인터넷** 위 IPsec 터널 | 고객 DC ↔ DX 로케이션 ↔ AWS **전용선** |
| 구축 기간 | **수분~수시간** (설정만) | **수주~수개월** (회선 개통, 크로스커넥트) |
| 대역폭 | 터널당 최대 약 1.25 Gbps (TGW/Cloud WAN 은 Large Bandwidth Tunnel 옵션 확인). TGW ECMP 로 여러 터널 합산 | 전용(Dedicated) 1/10/100/400 Gbps, 호스팅(Hosted) 50 Mbps~25 Gbps |
| 지연 / 지터 | 인터넷 상황에 따라 **변동** | **일정하고 예측 가능** |
| 암호화 | **IPsec 기본 제공** | **기본 없음** → MACsec(일부 전용 포트) 또는 DX 위 IPsec(Private IP VPN) |
| 가용성 | 연결당 터널 2개 (서로 다른 AWS 엔드포인트). 인터넷 품질에 의존 | 복원력 모델에 따라 최대 99.99% SLA (2 로케이션 × 2 회선) |
| 라우팅 | 정적 또는 **BGP** | **BGP** (Private / Transit / Public VIF) |
| AWS 측 연결 지점 | VGW 또는 **TGW** (또는 Cloud WAN) | DX Gateway → VGW (Private VIF) 또는 **TGW (Transit VIF)** |
| 비용 구조 | VPN 연결 시간당 + 데이터 송신(일반 인터넷 송신 요금) | 포트 시간당 + 데이터 송신(**인터넷보다 저렴한 DX 요금**) + 회선/코로케이션 비용(통신사) |
| 적합 | PoC, 소규모/다수 엣지 사이트, DX 백업 | 프로덕션 DC, 대용량·저지연·일관성 요구 |

> 수치(대역폭, 요금, SLA)는 변경될 수 있으니 [Site-to-Site VPN Quotas](https://docs.aws.amazon.com/vpn/latest/s2svpn/vpn-limits.html), [Direct Connect Resiliency](https://docs.aws.amazon.com/directconnect/latest/UserGuide/resiliency_toolkit.html) 문서를 확인하세요.

## 9.2 Hybrid Nodes 관점에서의 차이

| 관점 | VPN | DX |
|---|---|---|
| **AWS 권장 최소 요건** (≥100 Mbps, RTT ≤200 ms) | 인터넷 품질에 따라 **보장 어려움** | 안정적으로 충족 |
| 컨트롤 플레인 ↔ kubelet (watch, heartbeat, logs/exec) | 트래픽은 작지만 **지연 변동 → 노드 상태 깜빡임(NotReady)** 위험 | 안정적 |
| 이미지 Pull (ECR → 온프레미스) | 대역폭 병목, 인터넷 송신 요금 | 빠르고 저렴 |
| 로그/메트릭 전송 (CloudWatch 등) | 비용·대역폭 부담 | 상대적으로 저렴 |
| 클라우드 ↔ 온프레미스 Pod 통신 (혼합 모드) | 지연 민감 서비스에 부적합 | 적합 |
| **MTU** | IPsec 오버헤드로 **≈1400 이하** → VXLAN(-50) 고려해 Pod MTU 조정 필수 | 1500 (DX 는 점보 9001 지원, TGW 경유 시 8500) |
| 엔드포인트 접근 | Public(인터넷 직접) 또는 Private(VPN 경유) | **Private 엔드포인트가 자연스러움** |
| 장애 영향 | ISP/인터넷 장애에 노출 | 회선·로케이션 장애 (이중화로 대응) |

> 💡 핵심: **Hybrid Nodes 의 데이터 플레인(Pod 실행)은 로컬이지만, 관리 계층은 회선에 의존**합니다. 회선 품질이 나쁘면 노드 상태가 흔들리고, 5분 이상 끊기면 Pod 축출이 시작됩니다 ([06. 운영 6.4](06-operations.md#64-네트워크-단절-시-동작)).

## 9.3 추천 연결 아키텍처

### 아키텍처 A – PoC / 소규모 (VPN + TGW)

```mermaid
flowchart LR
    subgraph DC["온프레미스 (단일 사이트)"]
        CGW["방화벽/라우터<br/>(Customer Gateway)"]
        HN["Hybrid Nodes"]
    end
    subgraph AWS["AWS 리전"]
        TGW{{"Transit Gateway"}}
        VPC["EKS VPC"]
    end
    HN --- CGW
    CGW == "IPsec 터널 1 (BGP)" ==> TGW
    CGW == "IPsec 터널 2 (BGP)" ==> TGW
    TGW --- VPC
```
- **터널 2개 모두 구성**, BGP 로 Node/Pod CIDR 광고
- 가능하면 Customer Gateway 도 2대(서로 다른 ISP) → VPN 연결 2개
- 인터넷 품질이 불안하면 **Accelerated VPN**(AWS Global Accelerator 경유, TGW 첨부에서 사용 가능) 검토
- 용도: PoC, 개발/테스트, 노드 수가 적은 사이트

### 아키텍처 B – 프로덕션 DC (DX 이중화 + VPN 백업) ★ 기본 추천

```mermaid
flowchart LR
    subgraph DC["고객 데이터센터"]
        R1["코어 라우터 1"]
        R2["코어 라우터 2"]
        HN["Hybrid Nodes"]
    end
    subgraph DXL["DX 로케이션"]
        L1["DX 로케이션 A"]
        L2["DX 로케이션 B"]
    end
    subgraph AWS["AWS 리전"]
        DXGW["Direct Connect Gateway"]
        TGW{{"Transit Gateway"}}
        VPC["EKS VPC<br/>(Private 엔드포인트)"]
    end
    HN --- R1 & R2
    R1 == "DX 회선 1" ==> L1
    R2 == "DX 회선 2" ==> L2
    L1 -- "Transit VIF" --> DXGW
    L2 -- "Transit VIF" --> DXGW
    DXGW --> TGW
    R1 -. "백업: Site-to-Site VPN (인터넷)" .-> TGW
    TGW --- VPC
```
- **2개 DX 로케이션**에 회선 분산 (High Resiliency). 미션 크리티컬은 로케이션당 2회선 (Maximum Resiliency, 99.99% SLA)
- **DXGW + Transit VIF → TGW**: 여러 VPC/계정/리전으로 확장 가능
- **VPN 백업**: DX 가 모두 끊겼을 때를 위한 저비용 백업. 경로 우선순위는 DX > VPN (BGP AS-PATH/Local Pref 로 명시)
- EKS **Private 엔드포인트** + Route 53 Resolver 인바운드 엔드포인트(사내 DNS 포워딩)
- 백업 VPN 으로 페일오버되면 대역폭·MTU 가 달라지므로 **Pod MTU 는 VPN 기준(작은 쪽)으로 설정**하는 것이 안전

### 아키텍처 C – 규제 환경 (DX + 암호화)

| 방법 | 설명 | 고려사항 |
|---|---|---|
| **MACsec** | DX 전용 포트(10/100/400G, 지원 로케이션) 에서 L2 암호화 | 고객 라우터 MACsec 지원 필요, 호스팅 연결 불가 |
| **Private IP VPN over DX** | Transit VIF 위에 프라이빗 IP 로 IPsec VPN (TGW 첨부) | 인터넷을 타지 않고 암호화. 터널 대역폭 한도·ECMP 고려 |
| 애플리케이션 계층 TLS | EKS API·kubelet 통신은 이미 TLS | 규제가 "구간 암호화"를 요구하면 위 두 방법 필요 |

### 아키텍처 D – 다수 엣지 사이트 (매장 / 공장 수십~수백 곳)

```mermaid
flowchart LR
    subgraph EDGE["엣지 사이트들"]
        E1["사이트 1<br/>노드 1~3대"]
        E2["사이트 2"]
        E3["사이트 N"]
    end
    SDWAN["SD-WAN 허브<br/>(또는 사이트별 VPN)"]
    subgraph AWS["AWS 리전"]
        TGW{{"TGW<br/>(Connect 첨부: GRE+BGP)"}}
        VPC["EKS VPC<br/>+ 클라우드 노드(웹훅·컨트롤러)"]
    end
    E1 & E2 & E3 --> SDWAN
    SDWAN == "TGW Connect / VPN" ==> TGW
    TGW --- VPC
```
- 사이트마다 DX 는 비현실적 → **SD-WAN + TGW Connect** 또는 **사이트별 VPN**
- 본사 DC 에 DX 가 있다면 엣지 → 본사(사내 WAN) → DX 경유도 가능
- 회선 품질이 낮은 사이트가 많으므로: **혼합 모드**(웹훅·컨트롤러는 클라우드 노드), 사이트별 CoreDNS, 사내 레지스트리 캐시, `tolerationSeconds` 상향
- 사이트별 Node/Pod CIDR 을 요약 가능하게 설계 (Remote Network 등록 개수 한도 확인)
- 대규모·멀티 리전이면 **AWS Cloud WAN** 검토

## 9.4 선택 가이드 (의사결정 흐름)

```mermaid
flowchart TD
    Q1{"프로덕션인가?"} -- 아니오 --> A["아키텍처 A<br/>VPN + TGW"]
    Q1 -- 예 --> Q2{"사이트 수가 많은 엣지인가?"}
    Q2 -- 예 --> D["아키텍처 D<br/>SD-WAN/VPN + TGW Connect"]
    Q2 -- 아니오 --> Q3{"구간 암호화 규제가 있는가?"}
    Q3 -- 예 --> C["아키텍처 C<br/>DX + MACsec 또는 Private IP VPN"]
    Q3 -- 아니오 --> B["아키텍처 B ★<br/>DX 이중화 + VPN 백업"]
```

| 상황 | 추천 |
|---|---|
| 빠르게 PoC 를 시작하고 싶다 | **VPN (A)** – 나중에 DX 추가해도 TGW 구조는 그대로 |
| 프로덕션 데이터센터 | **DX 2 로케이션 + VPN 백업 (B)** |
| 금융·공공 등 구간 암호화 필수 | **DX + MACsec / Private IP VPN (C)** |
| 매장·공장 등 다수 엣지 | **SD-WAN/VPN + TGW Connect (D)** + 혼합 모드 |
| DX 개통 대기 중 | VPN 으로 먼저 운영 → DX 개통 후 DX 주 경로, VPN 은 백업으로 전환 |

## 9.5 공통 설계 원칙

1. **AWS 측 허브는 TGW** – VPN → DX 전환, VPC 추가, 멀티 계정 확장 시 구조 변경이 최소
2. **BGP 동적 라우팅** – 정적 라우트는 페일오버가 안 되고 운영 실수 위험
3. **이중화는 경로 전체로** – 회선만이 아니라 라우터, ISP, DX 로케이션, 전원까지
4. **MTU 는 가장 작은 경로 기준** – 페일오버 후 큰 패킷 블랙홀 방지. Site-to-Site VPN 은 **PMTUD 를 지원하지 않으므로**(최대 MTU 1446, MSS 1406) 라우터에서 **TCP MSS clamping** 을 적용하거나 Pod MTU 를 낮게 고정
5. **회선 모니터링** – VPN `TunnelState`, DX `ConnectionState`/BGP 상태 CloudWatch 알람 + 노드 NotReady 알람 연계
6. **트래픽 다이어트** – 사내 레지스트리 미러/ECR Pull Through Cache, 로그 필터링, 사이트 내 트래픽 로컬 처리
7. **Game Day** – 주 회선 차단 → 페일오버 시간, 노드 상태, 워크로드 영향 측정 ([07. 체크리스트 T10/T11](07-onprem-checklist.md#5-go-live-검증-테스트))

## 9.6 워크샵과의 관계

워크샵은 VPN/DX 대신 **TGW VPC 첨부**로 온프레미스를 흉내 냅니다. 그래서 TGW 라우팅 구조와 Hybrid Nodes 트래픽 경로는 검증할 수 있지만, 이 장에서 다룬 **VPN 터널, DX VIF, BGP, 페일오버, WAN 지연/MTU 는 검증할 수 없습니다**. → [08. Transit Gateway 8.9](08-transit-gateway.md#89-워크샵에서-테스트할-수-없는-부분)

---
이전: [08. Transit Gateway](08-transit-gateway.md) · 다음: [10. 온프레미스 인터넷 직접 수신](10-onprem-ingress.md)
