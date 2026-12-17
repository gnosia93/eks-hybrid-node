# 08. AWS Transit Gateway 이해하기 (Hybrid Nodes 관점)

## 8.1 Transit Gateway 란?

**AWS Transit Gateway(TGW)** 는 여러 VPC, 온프레미스 네트워크(VPN/Direct Connect), 다른 리전의 TGW 를 **하나의 허브로 연결하는 리전 단위 관리형 라우터**입니다.

TGW 가 없으면 VPC 끼리 1:1 피어링을 맺고 VPC 마다 VPN 을 붙여야 해서 연결 수가 N² 로 늘어납니다. TGW 를 쓰면 **허브-스포크(Hub & Spoke)** 구조가 되어 연결이 단순해지고, 라우팅 정책을 한곳에서 관리할 수 있습니다.

```mermaid
flowchart TB
    subgraph BEFORE["TGW 없이 (Full Mesh)"]
        V1((VPC A)) --- V2((VPC B))
        V1 --- V3((VPC C))
        V2 --- V3
        V1 --- D1[DC VPN]
        V2 --- D1
        V3 --- D1
    end
    subgraph AFTER["TGW 사용 (Hub & Spoke)"]
        T{{"Transit Gateway"}}
        A((VPC A)) --- T
        B((VPC B)) --- T
        C((VPC C)) --- T
        T --- D2[DC VPN / DX]
    end
```

## 8.2 핵심 구성요소

| 구성요소 | 설명 |
|---|---|
| **Transit Gateway** | 리전 단위 가상 라우터. 고가용성·확장성은 AWS 가 관리 |
| **Attachment (첨부)** | TGW 에 연결되는 대상. 종류: **VPC**, **VPN**, **Direct Connect Gateway**, **Connect**(GRE+BGP, SD-WAN), **Peering**(다른 리전/계정 TGW) |
| **TGW Route Table** | TGW 내부 라우팅 테이블. 여러 개를 만들어 네트워크 분리(세그먼테이션) 가능 |
| **Association (연결)** | 어떤 첨부가 **어느 라우트 테이블을 참조해서 패킷을 보낼지** 지정 (첨부당 1개) |
| **Propagation (전파)** | 첨부의 CIDR 을 라우트 테이블에 **자동으로 등록** (VPC CIDR, VPN/DX 의 BGP 경로) |
| **Static Route (정적 라우트)** | 수동으로 넣는 경로 (예: 자동 전파되지 않는 Pod CIDR) |
| **Blackhole Route** | 특정 대역 트래픽을 명시적으로 폐기 |

### Association vs Propagation (가장 헷갈리는 개념)

```mermaid
flowchart LR
    subgraph ATT["첨부"]
        VA["VPC-A 첨부"]
        VPN["VPN 첨부"]
    end
    subgraph RT["TGW Route Table: rt-main"]
        R1["10.0.0.0/16 → VPC-A 첨부 (전파)"]
        R2["10.80.0.0/16 → VPN 첨부 (BGP 전파)"]
        R3["10.85.0.0/16 → VPN 첨부 (정적 or BGP)"]
    end
    VA -- "Association: VPC-A 에서 온 패킷은<br/>rt-main 을 보고 목적지 결정" --> RT
    VA -. "Propagation: VPC-A 의 CIDR 을<br/>rt-main 에 자동 등록" .-> R1
    VPN -. "Propagation" .-> R2
```

- **Association = 나가는 길 찾기**: "이 첨부에서 들어온 패킷은 이 라우트 테이블로 목적지를 찾는다"
- **Propagation = 내 주소 알리기**: "이 첨부로 가는 경로를 이 라우트 테이블에 등록한다"
- 기본 설정(default association/propagation = enable)이면 모든 첨부가 **하나의 기본 라우트 테이블**을 공유 → 모두 서로 통신 가능 (실습 환경이 이 방식)

## 8.3 Hybrid Nodes 에서 TGW 의 역할

```mermaid
flowchart LR
    subgraph REGION["AWS 리전"]
        subgraph VPC["EKS VPC 10.0.0.0/16"]
            ENI["클러스터 ENI"]
            NODES["클라우드 노드 / ALB"]
            VRT["VPC Route Table<br/>10.80.0.0/16 → tgw<br/>10.85.0.0/16 → tgw"]
        end
        TGW{{"Transit Gateway<br/>──────────────<br/>10.0.0.0/16 → EKS VPC 첨부 (전파)<br/>10.80.0.0/16 → VPN/DX 첨부 (BGP)<br/>10.85.0.0/16 → VPN/DX 첨부 (BGP/정적)"}}
        DXGW["Direct Connect Gateway"]
    end
    subgraph DC["온프레미스"]
        CGW["Customer Gateway<br/>(라우터/방화벽)"]
        HN["Hybrid Nodes<br/>Node 10.80.x.x / Pod 10.85.x.x"]
    end
    ENI --- VRT --- TGW
    NODES --- VRT
    TGW == "VPN 첨부 (IPsec, BGP)" ==> CGW
    TGW == "DX Gateway 첨부 (Transit VIF)" ==> DXGW ==> CGW
    CGW --- HN
```

### 라우팅 3곳을 모두 맞춰야 통신된다

| 위치 | 필요한 경로 | 누락 시 증상 |
|---|---|---|
| ① **EKS VPC 라우트 테이블** | Remote Node CIDR, Remote Pod CIDR → TGW | `kubectl logs/exec` 타임아웃, 웹훅 실패, ALB 타깃 unhealthy |
| ② **TGW 라우트 테이블** | Remote CIDR → VPN/DX 첨부, VPC CIDR → VPC 첨부 | 양방향 모두 블랙홀 |
| ③ **온프레미스 라우터** | VPC CIDR → AWS(VPN/DX), Pod CIDR → 각 노드 | 노드 → API 실패, 응답 패킷 유실 |

> 💡 **Pod CIDR 은 자동 전파되지 않습니다.** VPC CIDR 은 VPC 첨부에서 자동 전파되지만 Pod CIDR(10.85.0.0/16)은 VPC 의 CIDR 이 아니기 때문입니다.
> - VPN/DX + BGP: 온프레미스 라우터가 Pod CIDR 을 BGP 로 광고하면 TGW 에 자동 전파 (권장)
> - 정적 VPN: TGW 라우트 테이블에 Pod CIDR 정적 라우트 추가

## 8.4 TGW vs VGW vs VPC Peering

| 항목 | Transit Gateway | Virtual Private Gateway (VGW) | VPC Peering |
|---|---|---|---|
| 연결 범위 | 다수 VPC + VPN + DX + 리전 간 | VPC 1개 + VPN/DX | VPC ↔ VPC 1:1 |
| 전이 라우팅(Transitive) | ✅ | ❌ (VPC 하나만) | ❌ |
| 라우팅 정책/분리 | 여러 라우트 테이블로 세그먼테이션 | 단순 | 없음 |
| VPN 대역폭 확장 | **ECMP** 로 여러 VPN 터널 합산 가능 | 불가 | - |
| 비용 | 첨부 시간당 + 데이터 처리(GB당) | VPN 연결 요금만 (VGW 자체 무료) | 데이터 전송만 |
| Hybrid Nodes 적합성 | **멀티 VPC/멀티 사이트 엔터프라이즈 권장** | 단일 VPC·단일 클러스터 소규모 | ❌ 온프레미스 연결 수단 아님 |

> ⚠️ **VPC Peering 으로는 Pod CIDR 을 넘길 수 없습니다.** 피어링은 상대 VPC 의 CIDR 로 향하는 트래픽만 전달하므로, VPC CIDR 밖의 Pod 대역은 버려집니다. 그래서 워크샵에서도 피어링 대신 TGW 를 씁니다.

## 8.5 주요 설계 패턴

### (1) 공유 허브 – 단일 라우트 테이블 (워크샵 / 소규모)
모든 첨부가 기본 라우트 테이블을 공유. 단순하지만 VPC 간 격리가 없음.

### (2) 세그먼테이션 – 다중 라우트 테이블 (엔터프라이즈)
```mermaid
flowchart LR
    subgraph TGW["Transit Gateway"]
        RTP["rt-prod"]
        RTD["rt-dev"]
        RTO["rt-onprem"]
    end
    PROD["EKS Prod VPC"] -- assoc --> RTP
    DEV["EKS Dev VPC"] -- assoc --> RTD
    DC["DC (VPN/DX)"] -- assoc --> RTO
    PROD -. propagate .-> RTO
    DEV -. propagate .-> RTO
    DC -. propagate .-> RTP
    DC -. propagate .-> RTD
```
- Prod ↔ Dev 는 서로의 라우트가 없으므로 **격리**
- DC 는 Prod/Dev 모두와 통신
- 클러스터별로 Remote CIDR 을 분리해야 라우팅 충돌이 없음

### (3) 중앙 검사(Inspection) VPC
- 온프레미스 ↔ EKS VPC 트래픽을 **AWS Network Firewall / 서드파티 방화벽 VPC** 로 우회시켜 검사
- 검사 VPC 첨부에는 **Appliance Mode** 를 켜서 왕복 트래픽이 같은 AZ 방화벽을 지나게(대칭 라우팅) 해야 함
- 주의: kubelet(10250), 웹훅, API(443) 트래픽이 검사 구간에서 **지연·세션 타임아웃·TLS 검사**에 영향을 받지 않도록 정책 설계

### (4) 멀티 리전 / 멀티 계정
- **TGW Peering** 으로 리전 간 연결, **AWS RAM** 으로 TGW 를 다른 계정과 공유 (네트워크 계정에서 중앙 관리)
- 대규모라면 **AWS Cloud WAN** (글로벌 네트워크 정책 기반 관리)도 검토

### (5) SD-WAN 통합 – TGW Connect
- SD-WAN 어플라이언스와 **GRE 터널 + BGP** 로 TGW 에 직접 연결
- 다수 엣지 사이트(매장/공장)의 하이브리드 노드를 SD-WAN 으로 모을 때 유용

## 8.6 VPN 첨부와 DX 연결 상세

| 항목 | Site-to-Site VPN (TGW 첨부) | Direct Connect (DX Gateway + Transit VIF) |
|---|---|---|
| 회선 | 인터넷 | 전용선 |
| 대역폭 | 터널당 최대 약 1.25 Gbps (ECMP 로 여러 터널 합산, Large Bandwidth Tunnel 옵션 확인) | 1/10/100 Gbps 등 |
| 라우팅 | 정적 또는 **BGP(권장)** | BGP |
| 암호화 | IPsec 기본 | 기본 없음 → MACsec 또는 DX 위 VPN |
| 이중화 | VPN 1개당 터널 2개(다른 AZ 엔드포인트) – **둘 다 구성** | 2개 이상 로케이션/회선 |
| 권장 용도 | PoC, 소규모 사이트, DX 백업 | 프로덕션 주 회선 |

DX + VPN 백업 시 경로 우선순위: TGW 는 같은 프리픽스라면 일반적으로 **DX 경로를 VPN 보다 우선**합니다 (정확한 경로 평가 순서는 TGW 문서 확인). 온프레미스 측에서도 AS-PATH prepend / Local Preference 로 DX 를 우선하도록 맞추세요.

## 8.7 비용 / 한도 (개념)

- **첨부 시간당 요금** (VPC, VPN, DX, Peering 첨부 각각) + **TGW 를 통과하는 데이터 처리량(GB당)**
- 하이브리드 노드 환경에서 데이터가 많이 흐르는 경로: **이미지 Pull(ECR → 온프레미스), 로그/메트릭 전송, 클라우드 ↔ 온프레미스 Pod 통신**
  → 사내 레지스트리 미러, 로그 필터링, 사이트 내 트래픽 로컬 처리로 절감
- VPC 첨부당 대역폭 상한(AZ당 각 방향 최대 100 Gbps), 라우트 테이블 경로 수 한도 등 → [TGW Quotas](https://docs.aws.amazon.com/vpc/latest/tgw/transit-gateway-quotas.html) 확인

## 8.8 워크샵에서의 TGW 구성

실습에서는 **온프레미스 대신 VPC 를 하나 더 만들고**, 두 VPC 를 TGW 로 연결해 VPN/DX 를 흉내 냅니다.

| 리소스 | 실습 값 | 실환경 대응 |
|---|---|---|
| `aws_ec2_transit_gateway` | 기본 라우트 테이블 association/propagation = enable | TGW (또는 VGW) |
| `aws_ec2_transit_gateway_vpc_attachment.eks` | EKS VPC private 서브넷 | 동일 |
| `aws_ec2_transit_gateway_vpc_attachment.onprem` | 가상 온프레미스 VPC | **VPN 첨부 / DX Gateway 첨부** |
| `aws_ec2_transit_gateway_route.remote_pod` | 10.85.0.0/16 → onprem 첨부 (정적) | 온프레미스 라우터의 BGP 광고 |
| EKS VPC 라우트 | 10.80/16, 10.85/16 → TGW | 동일 |
| `aws_ec2_transit_gateway_route.default_egress` | 0.0.0.0/0 → EKS VPC 첨부 (중앙 집중 egress) | 온프레미스 자체 인터넷 회선, 또는 AWS 경유 중앙 egress 설계 |
| 온프레미스 VPC 라우트 | **0.0.0.0/0 → TGW**, **10.85.x.0/25 → 각 노드** | 사내 라우터 정적 라우트 / BGP |

소스: [`workshop/terraform/tgw.tf`](../workshop/terraform/tgw.tf)

### 실습 중 확인해 볼 명령
```bash
# TGW 라우트 테이블 조회
TGW_RT=$(aws ec2 describe-transit-gateways --filters Name=tag:Name,Values=hybrid-workshop-tgw Name=state,Values=available \
  --query 'TransitGateways[0].Options.AssociationDefaultRouteTableId' --output text)
aws ec2 search-transit-gateway-routes --transit-gateway-route-table-id $TGW_RT \
  --filters Name=state,Values=active --query 'Routes[].{CIDR:DestinationCidrBlock,Type:Type,Att:TransitGatewayAttachments[0].ResourceId}' --output table

# 첨부 상태
aws ec2 describe-transit-gateway-attachments --query 'TransitGatewayAttachments[].{Id:TransitGatewayAttachmentId,Type:ResourceType,Res:ResourceId,State:State}' --output table
```

기대 결과 (예):
```
|  CIDR           | Type        | Att              |
|  0.0.0.0/0      | static      | vpc-(EKS)        |
|  10.0.0.0/16    | propagated  | vpc-(EKS)        |
|  10.80.0.0/16   | propagated  | vpc-(onprem)     |
|  10.85.0.0/16   | static      | vpc-(onprem)     |
```

## 8.9 워크샵에서 테스트할 수 없는 부분

워크샵은 **실제 온프레미스 장비와 WAN 회선 없이** AWS 계정 하나로 진행하므로, 아래 항목은 구조만 같고 **동작은 검증되지 않습니다**. 실제 도입 시 PoC 단계에서 별도로 검증해야 합니다.

| # | 항목 | 워크샵의 대체 방식 | 왜 테스트 불가한가 | 실환경에서 검증할 것 |
|---|---|---|---|---|
| 1 | **Site-to-Site VPN 첨부** | VPC 첨부 (onprem VPC ↔ TGW) | Customer Gateway(온프레미스 라우터/방화벽)가 없음 | 터널 2개 Up, IKE/IPsec 파라미터, 터널 하나 다운 시 무중단 |
| 2 | **Direct Connect** (DXGW + Transit VIF) | VPC 첨부 | 물리 전용선·로케이션 필요 | VIF BGP 세션, MACsec, 회선/로케이션 장애 |
| 3 | **BGP 경로 전파** (온프레미스 → TGW) | VPC CIDR 자동 전파 + Pod CIDR **정적 라우트** | BGP 를 말하는 온프레미스 라우터가 없음 | Node/Pod CIDR 광고, 프리픽스 필터, 최대 경로 수 |
| 4 | **Cilium BGP Control Plane** (노드 ↔ ToR) | 기본: `add-pod-routes.sh` 정적 라우트. **[Lab 09-1](../workshop/labs/09-1-bgp-frr.md) 에서 FRRouting EC2 를 ToR 로 써서 테스트 가능** | VPC 라우터는 BGP 피어링을 지원하지 않음 (FRR 로 우회) | 고객 라우터 기종별 설정(dynamic neighbor, prefix-list), 실제 L3 토폴로지 |
| 5 | **DX 우선 / VPN 백업 페일오버, ECMP** | 없음 (단일 경로) | 회선이 하나뿐 | 경로 우선순위, 페일오버 시간, 그동안 노드 상태 변화 |
| 6 | **실제 WAN 특성** | 리전 내부 TGW (지연 < 1ms, MTU 8500) | WAN 지연·대역폭 제한이 없음 | RTT ≤ 200ms, 대역폭 ≥ 100Mbps, **IPsec MTU(≈1400) + VXLAN 오버헤드**, VPN 은 PMTUD 미지원 → MSS clamping |
| 7 | **Private 엔드포인트 + Route 53 Resolver 포워딩** | Public 엔드포인트 + NAT | 사내 DNS 서버가 없음 | 사내 DNS 조건부 포워딩, 노드 → 클러스터 ENI 443 |
| 8 | **사내 방화벽 / 프록시 / SSL Inspection** | 보안그룹 | NGFW·프록시 장비 없음 | 포트 매트릭스, NO_PROXY, TLS 복호화 예외, 세션 타임아웃 |
| 9 | **온프레미스 LB (Cilium LB IPAM L2/BGP, MetalLB)** | ALB (IP 타깃) | VPC 는 L2(ARP) 기반 VIP 광고를 지원하지 않음 | VIP 광고, 페일오버 |
| 10 | **IAM Roles Anywhere** | SSM 하이브리드 활성화 | 사내 PKI 미구성 (AWS Private CA 로 구성 가능하나 범위 밖) | 인증서 발급·갱신·폐기(CRL) |

> 💡 **반대로 EC2 라서 필요한 설정**(실제 서버에서는 불필요): `source_dest_check = false`(Pod IP 수신용), Ubuntu snap SSM Agent 제거, EC2 Instance Connect Endpoint(SSH).

### 실환경 검증을 위한 단계적 접근
1. **PoC-1 (워크샵)**: 클러스터·IAM·nodeadm·CNI·라우팅 개념 검증 ← 이 저장소
2. **PoC-2 (VPN)**: 실제 사내 서버 1~2대 + Site-to-Site VPN + 정적/BGP 라우팅 → 항목 1, 3, 6, 7, 8 검증
3. **PoC-3 (BGP·LB)**: Cilium BGP 로 ToR 피어링, 온프레미스 LB → 항목 4, 9 검증 (BGP 동작 자체는 워크샵 Lab 09-1 에서 먼저 연습 가능)
4. **Pilot (DX)**: DX + VPN 백업, 페일오버 Game Day → 항목 2, 5 검증

---
이전: [07. 온프레미스 설치 체크리스트](07-onprem-checklist.md) · 다음: [09. VPN vs Direct Connect](09-connectivity-vpn-vs-dx.md)
