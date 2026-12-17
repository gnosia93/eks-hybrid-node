# 10. 온프레미스에서 인터넷 트래픽 직접 받기 (AWS / ELB 미경유)

EKS Hybrid Nodes 에서 **AWS 를 거치는 것은 관리 트래픽(kubelet ↔ 컨트롤 플레인)** 뿐입니다.
서비스 트래픽은 온프레미스 인터넷 회선으로 직접 받아 하이브리드 노드의 Pod 로 보낼 수 있고, 이 경우 **AWS ELB 도, VPN/DX 도 타지 않습니다.**

## 10.1 트래픽 경로 비교

```mermaid
flowchart LR
    U(("인터넷 사용자"))
    subgraph AWSR["AWS 리전"]
        ALB["ALB / NLB"]
        CP["EKS 컨트롤 플레인"]
    end
    subgraph DC["온프레미스 데이터센터"]
        ISP["ISP 회선<br/>공인 IP"]
        FW["방화벽 / WAF<br/>(DMZ)"]
        RTR["코어 라우터<br/>(BGP)"]
        subgraph HN["Hybrid Nodes"]
            VIP["LoadBalancer VIP<br/>10.90.0.10<br/>(Cilium LB IPAM)"]
            POD["Pods"]
        end
    end

    U == "① 온프레미스 직접 수신 (이 장의 주제)" ==> ISP --> FW -->|"DNAT 공인IP → VIP"| RTR --> VIP --> POD
    U -. "② AWS 경유 (Lab 06 방식)" .-> ALB -. "VPN/DX" .-> POD
    HN <-. "관리 트래픽만 (443 / 10250)" .-> CP
```

| 항목 | ① 온프레미스 직접 수신 | ② AWS ELB 경유 |
|---|---|---|
| 경로 | 인터넷 → 사내 ISP → 방화벽 → VIP → Pod | 인터넷 → ALB/NLB → VPN/DX → Pod |
| 지연 | **낮음** (회선 왕복 없음) | VPN/DX 왕복 추가 |
| 비용 | ELB·데이터 전송 요금 없음 (ISP 회선 비용) | ELB 요금 + VPN/DX/TGW 처리 요금 |
| 리전 연결 단절 시 | **서비스 계속 응답** (실행 중 Pod 유지) | 서비스 중단 |
| DDoS / WAF / 인증서 | **고객이 직접 구축** | Shield, AWS WAF, ACM 활용 |
| Pod CIDR 라우팅 요구 | 불필요 (VIP 만 광고하면 됨) | 필요 (IP 타깃) |
| 적합 | 지연 민감, 데이터 주권, 단절 내성, 기존 DMZ 보유 | 글로벌 사용자, AWS 보안 서비스 활용, DMZ 없음 |

## 10.2 구현 방법

| 방법 | 동작 | AWS 기술지원 | 비고 |
|---|---|---|---|
| **Cilium LB IPAM + BGP Control Plane** | `Service type: LoadBalancer` 에 VIP 할당 → Cilium 이 BGP 로 사내 라우터에 VIP 광고 | ✅ | **권장**. 노드 여러 대가 같은 VIP 를 광고 → ECMP 분산 |
| **Cilium Ingress / Gateway API** | 위 VIP 앞단에서 L7 라우팅(호스트/경로), TLS 종료 | ✅ | Envoy 필요 (아래 10.4 참고) |
| Cilium L2 Announcement | ARP 로 VIP 광고 (BGP 없는 L2 네트워크) | ❌ | 한 번에 노드 1대만 응답 (ECMP 없음) |
| MetalLB (L2 / BGP) | VIP 광고 오픈소스 | ❌ | Cilium 과 기능 중복 – 둘 중 하나만 |
| 하드웨어 LB (F5 BIG-IP, Citrix 등) | 벤더 컨트롤러(F5 CIS 등)가 Pod/NodePort 를 LB 풀에 자동 등록 | 벤더 | 기존 ADC/WAF 자산 활용 |
| ingress-nginx / Traefik + NodePort | 외부 LB·방화벽이 NodePort 로 전달 | ❌ | 가장 단순, 노드 장애 대응은 외부 LB 헬스체크에 의존 |

### 공인 IP 노출 방식

| 방식 | 설명 | 고려사항 |
|---|---|---|
| **방화벽 DNAT** (일반적) | 공인 IP:443 → 내부 VIP:443 | 사설 VIP 사용, 방화벽 정책으로 통제. 원본 IP 는 보존됨(SNAT 하지 않을 경우) |
| **공인 대역 직접 광고** | 자사 PI 대역을 LB IPAM 풀로 사용, BGP 로 ISP 까지 광고 | 공인 대역·ASN 보유 필요, 라우팅 필터 엄격히 |
| 리버스 프록시 / ADC 앞단 | DMZ 의 ADC 가 TLS 종료 후 VIP 로 전달 | 기존 보안 체계에 자연스럽게 편입 |

## 10.3 권장 아키텍처

```mermaid
flowchart LR
    U(("인터넷")) --> DDOS["ISP DDoS 방어<br/>(스크러빙)"]
    subgraph DC["온프레미스"]
        DDOS --> FW["경계 방화벽<br/>+ WAF"]
        FW -->|"DNAT 203.0.113.10:443<br/>→ 10.90.0.10:443"| R1["라우터 A"] & R2["라우터 B"]
        subgraph DMZ["DMZ 노드 그룹 (taint: dmz=true:NoSchedule)"]
            N1["Hybrid Node 1<br/>Cilium (BGP 광고)"]
            N2["Hybrid Node 2<br/>Cilium (BGP 광고)"]
        end
        subgraph APP["내부 노드 그룹"]
            N3["Hybrid Node 3"]
            N4["Hybrid Node 4"]
        end
        R1 & R2 -- "ECMP: 10.90.0.10/32" --> N1 & N2
        N1 & N2 -- "NetworkPolicy 로 허용된 흐름만" --> N3 & N4
    end
    R53["Route 53<br/>app.example.com → 203.0.113.10"] -.-> U
```

설계 포인트:
1. **인터넷 진입 노드 분리**: 인그레스(Envoy/Ingress Controller)를 전용 노드 그룹(DMZ VLAN)에 두고 taint/toleration 으로 격리
2. **BGP ECMP**: 2대 이상 노드가 같은 VIP 를 광고 → 분산 + 노드 장애 시 경로 자동 철회
3. **`externalTrafficPolicy: Local`**: 클라이언트 원본 IP 보존, Pod 가 있는 노드만 VIP 광고 (불필요한 노드 간 홉 제거)
4. **방화벽 + WAF + DDoS** 를 DMZ 앞단에 배치
5. **DNS**: Route 53(또는 사내 DNS)에 공인 IP 등록. `external-dns` 로 Service/Ingress 와 연동 가능

## 10.4 설정 예시 (Cilium)

> Cilium API 버전(`cilium.io/v2alpha1` / `v2`)은 Cilium 버전에 따라 다릅니다. 설치한 버전 문서를 확인하세요.

### (1) Cilium 기능 활성화
```bash
helm upgrade cilium oci://public.ecr.aws/eks/cilium/cilium --version $CILIUM_VERSION \
  -n kube-system --reuse-values \
  --set bgpControlPlane.enabled=true
```

### (2) VIP 풀 (LB IPAM)
```yaml
apiVersion: cilium.io/v2alpha1
kind: CiliumLoadBalancerIPPool
metadata:
  name: onprem-vip
spec:
  blocks:
    - cidr: 10.90.0.0/28          # 사내 VIP 대역 (Node/Pod/Service/VPC CIDR 과 비중첩)
  serviceSelector:
    matchLabels:
      exposure: internet          # 이 레이블이 붙은 Service 만 이 풀에서 할당
```

### (3) BGP 로 VIP 광고
```yaml
apiVersion: cilium.io/v2alpha1
kind: CiliumBGPClusterConfig
metadata:
  name: dmz-bgp
spec:
  nodeSelector:
    matchLabels:
      node-role/dmz: "true"       # DMZ 노드만 피어링
  bgpInstances:
    - name: dmz
      localASN: 65001
      peers:
        - name: router-a
          peerASN: 65000
          peerAddress: 10.80.0.1
          peerConfigRef: { name: dmz-peer }
        - name: router-b
          peerASN: 65000
          peerAddress: 10.80.0.2
          peerConfigRef: { name: dmz-peer }
---
apiVersion: cilium.io/v2alpha1
kind: CiliumBGPPeerConfig
metadata:
  name: dmz-peer
spec:
  gracefulRestart:
    enabled: true
  families:
    - afi: ipv4
      safi: unicast
      advertisements:
        matchLabels:
          advertise: dmz
---
apiVersion: cilium.io/v2alpha1
kind: CiliumBGPAdvertisement
metadata:
  name: lb-vip
  labels:
    advertise: dmz
spec:
  advertisements:
    - advertisementType: Service
      service:
        addresses: [LoadBalancerIP]
      selector:
        matchLabels:
          exposure: internet
```

### (4) Service
```yaml
apiVersion: v1
kind: Service
metadata:
  name: web
  namespace: demo
  labels:
    exposure: internet
spec:
  type: LoadBalancer
  externalTrafficPolicy: Local
  selector:
    app: onprem-web
  ports:
    - name: https
      port: 443
      targetPort: 8443
```
```bash
kubectl -n demo get svc web          # EXTERNAL-IP 에 10.90.0.x 할당 확인
# 사내 라우터에서: show ip bgp 10.90.0.x  → DMZ 노드들이 next-hop 으로 보이는지 확인
```

### (5) L7 이 필요하면: Cilium Ingress / Gateway API
- Cilium Ingress/Gateway 는 Envoy 를 사용합니다. 워크샵의 `cilium-values.yaml` 은 `envoy.enabled: false` 이므로, AWS 문서 *Configure Ingress for hybrid nodes* 의 values 로 Envoy·Ingress Controller(`ingressController.enabled=true`) 또는 Gateway API 를 활성화하세요. (kube-proxy replacement / NodePort 관련 선행 조건도 함께 확인)
- 생성된 Ingress/Gateway 의 Service 도 `type: LoadBalancer` 이므로 위 LB IPAM + BGP 로 그대로 노출됩니다.

## 10.5 ELB 가 해주던 일 – 고객이 직접 챙겨야 할 체크리스트

| # | 항목 | ELB 사용 시 | 온프레미스 직접 수신 시 해야 할 일 | 구분 |
|---|---|---|---|---|
| 1 | DDoS 방어 | Shield Standard 기본 | ISP DDoS 서비스 / 스크러빙 센터 / 방화벽 Rate-limit | 필수 |
| 2 | WAF | AWS WAF | 온프레미스 WAF (ADC·NGFW 내장, ModSecurity 등) | 필수 |
| 3 | TLS 인증서 | ACM 자동 갱신 | **cert-manager**(ACME/사내 CA) 또는 ADC 에서 관리. cert-manager 웹훅은 Pod CIDR 비라우팅 시 클라우드 노드에 배치 | 필수 |
| 4 | LB 고가용성 | AWS 관리 (멀티 AZ) | BGP ECMP 2대 이상, `gracefulRestart`, 노드 장애 시 경로 철회 시간 측정 | 필수 |
| 5 | 헬스체크 | 타깃 그룹 헬스체크 | `externalTrafficPolicy: Local` + readinessProbe, 외부 LB 사용 시 헬스체크 경로 | 필수 |
| 6 | DNS | Route 53 Alias | 공인 IP A 레코드, `external-dns`, TTL 설계 | 필수 |
| 7 | 보안 구역 | 퍼블릭 서브넷 / SG | **DMZ VLAN·전용 노드 그룹**, NetworkPolicy 로 DMZ → 내부 흐름 최소화 | 필수 |
| 8 | 원본 IP | X-Forwarded-For / Proxy Protocol | DNAT 시 원본 IP 보존 확인, ADC 경유 시 XFF/Proxy Protocol | 권장 |
| 9 | 로깅 | ALB 액세스 로그 | Ingress/Envoy 액세스 로그 → SIEM | 권장 |
| 10 | 용량 | 자동 확장 | 회선 대역폭·방화벽 세션 수·노드 수 사전 산정 (**하이브리드 노드는 오토스케일링 없음**) | 필수 |

## 10.6 하이브리드 응용 패턴

### (A) 평시 온프레미스, 장애 시 AWS 로 페일오버
```mermaid
flowchart LR
    U(("사용자")) --> R53{"Route 53<br/>Failover 레코드<br/>+ 헬스체크"}
    R53 -- "Primary" --> DC["온프레미스 공인 IP<br/>→ VIP → 하이브리드 Pod"]
    R53 -. "Secondary (장애 시)" .-> ALB["ALB → 클라우드 노드 Pod<br/>(같은 EKS 클러스터)"]
```
- 같은 클러스터에 **클라우드 노드용 Deployment**(nodeAffinity NotIn hybrid)를 최소 레플리카로 대기
- 데이터 계층(DB 복제 등)이 함께 설계되어야 실효성이 있음

### (B) 사용자 유형별 분리
- 사내/국내 사용자 → 온프레미스 직접 수신 (저지연)
- 해외/공개 API → CloudFront + ALB → 클라우드 노드 (AWS 보안 서비스 활용)

## 10.7 단절 내성과 주의점

| 상황 | 동작 |
|---|---|
| 리전 연결(VPN/DX) 단절 | **서비스 계속 응답** – 실행 중 Pod, Cilium 데이터패스, BGP 광고 모두 로컬에서 유지 |
| 단절 5분 초과 | (노드는 약 40~50초 후 이미 `Unknown`) 기본 `tolerationSeconds` 300초 경과 → 컨트롤 플레인이 Pod 축출 시도 (재연결 전까지 실제 종료는 안 되지만, 재연결 시 정리될 수 있음) → 인터넷 대상 워크로드에 **`tolerationSeconds` 상향** |
| 단절 중 스케일/배포 | 불가 (API 서버 접근 불가) – 피크 대비 레플리카 여유 확보 |
| 인증서 갱신 시점과 단절 겹침 | cert-manager 가 컨트롤 플레인을 통해 동작하므로 갱신 지연 → 만료 전 여유(예: 30일 전 갱신) |

## 10.8 워크샵에서 테스트할 수 없는 이유

AWS VPC 라우터는 **BGP 피어링**과 **L2(ARP) 기반 VIP 광고**를 지원하지 않고, 실제 ISP 회선·방화벽도 없으므로 이 장의 구성은 워크샵에서 검증할 수 없습니다 ([08. 8.9 #9](08-transit-gateway.md#89-워크샵에서-테스트할-수-없는-부분)).
실환경 PoC 에서 다음을 검증하세요:

- [ ] VIP 할당 및 라우터에서 BGP 경로 확인 (ECMP next-hop 2개 이상)
- [ ] 인터넷 → 방화벽 DNAT → VIP → Pod 응답, 원본 IP 보존
- [ ] DMZ 노드 1대 장애 시 경로 철회 시간과 세션 영향
- [ ] TLS 인증서 발급/갱신 (cert-manager)
- [ ] VPN/DX 차단 중에도 인터넷 서비스 응답 유지 (Game Day)
- [ ] WAF/DDoS 정책 동작

---
이전: [09. VPN vs Direct Connect](09-connectivity-vpn-vs-dx.md) · 다음: [11. Cilium 심화](11-cilium-deep-dive.md) · 실습: [워크샵 시작하기](../workshop/README.md)
