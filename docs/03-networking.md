# 03. 네트워크 설계

Hybrid Nodes 도입에서 **가장 많은 시간이 드는 부분이 네트워크**입니다. 이 장의 순서대로 설계하면 됩니다.

## 3.1 CIDR 설계

| CIDR | 설명 | 규칙 |
|---|---|---|
| **VPC CIDR** | EKS 클러스터 VPC | - |
| **Remote Node Network** | 하이브리드 노드 서버 IP 대역 | RFC1918 또는 CGNAT(100.64.0.0/10), IPv4 |
| **Remote Pod Network** | 하이브리드 노드 Pod IP 대역 (CNI 가 할당) | RFC1918 또는 CGNAT, IPv4 |
| **Service CIDR** | ClusterIP 대역. 미지정 시 EKS 가 자동 선택(10.100.0.0/16, 172.20.0.0/16, 172.16.0.0/16 등) | **클러스터 생성 시 명시 지정 권장** (생성 후 변경 불가) |

**규칙**
- 위 4개 대역은 **서로 겹치면 안 됩니다** (VPC 보조 CIDR 포함)
- 온프레미스 기존 사내망 대역과도 겹치지 않게 IPAM 팀과 사전 협의
- Remote Node/Pod Network 는 API 상 각각 **1개 항목**이며, 그 항목의 `cidrs` 배열에 CIDR 을 여러 개 지정합니다
- 클러스터 생성 후에도 `UpdateClusterConfig` 로 Remote Network 변경 가능 (단, 사용 중인 대역 제거 주의)
- **Pod Network 크기 산정**: `노드 수 × 노드당 블록 크기`. 예) 노드당 /25(128 IP) × 200 노드 = /17 필요

```bash
aws eks create-cluster \
  --name my-cluster \
  --role-arn arn:aws:iam::111122223333:role/eksClusterRole \
  --resources-vpc-config subnetIds=subnet-a,subnet-b,endpointPublicAccess=false,endpointPrivateAccess=true \
  --access-config authenticationMode=API_AND_CONFIG_MAP \
  --remote-network-config '{"remoteNodeNetworks":[{"cidrs":["10.80.0.0/16"]}],"remotePodNetworks":[{"cidrs":["10.85.0.0/16"]}]}'
```

## 3.2 하이브리드 연결 (Connectivity)

| 옵션 | 특징 | 권장 상황 |
|---|---|---|
| **AWS Direct Connect** | 전용선, 일관된 지연·대역폭 | 프로덕션 / 대규모 |
| **AWS Site-to-Site VPN** | 인터넷 기반 IPsec, 터널 2개(이중화) | PoC, 소규모 엣지, DX 백업 |
| **DX + VPN 백업** | 주 회선 DX, 장애 시 VPN | 미션 크리티컬 |
| 서드파티 SD-WAN / 소프트웨어 VPN | EC2 기반 어플라이언스 | 기존 SD-WAN 표준이 있는 경우 |

**AWS 권장 최소 요건**: 대역폭 **100 Mbps 이상**, 왕복 지연 **200 ms 이하** (워크로드 특성에 따라 더 높게)

VPC 측 연결 지점:
- **Virtual Private Gateway (VGW)**: 단일 VPC 연결
- **Transit Gateway (TGW)**: 여러 VPC/사이트 허브 – 대부분의 엔터프라이즈에 권장 → [08. Transit Gateway](08-transit-gateway.md)

## 3.3 라우팅

```mermaid
flowchart LR
    subgraph VPC["EKS VPC"]
        RT["VPC 라우트 테이블<br/>10.80.0.0/16 → TGW<br/>10.85.0.0/16 → TGW"]
    end
    TGW["TGW 라우트 테이블<br/>10.80/16, 10.85/16 → VPN/DX 첨부<br/>10.0/16 → VPC 첨부"]
    subgraph DC["온프레미스"]
        R["라우터<br/>10.0.0.0/16 → VPN/DX<br/>10.85.x.0/25 → 각 노드 (BGP/정적)"]
    end
    RT --- TGW --- R
```

체크 포인트:
1. **EKS VPC 라우트 테이블**: 클러스터 ENI가 있는 서브넷(=클러스터 생성 시 지정한 서브넷)의 라우트 테이블에 Remote Node/Pod CIDR → TGW/VGW
2. **TGW/VGW**: Remote CIDR 이 온프레미스 쪽으로 전파/정적 라우트 되어야 함 (VPN 의 경우 BGP 동적 라우팅 권장)
3. **온프레미스 라우터**: VPC CIDR → AWS 방향, **Pod CIDR → 해당 노드** 방향
4. 비대칭 라우팅 / 상태 기반 방화벽(stateful)에서 한 방향만 허용되는 문제 주의

## 3.4 Pod 네트워크: 라우팅 가능(routable) vs 불가능

| 구분 | 라우팅 가능 (권장) | 라우팅 불가 (NAT) |
|---|---|---|
| 구현 | Cilium/Calico **BGP** 로 Pod CIDR 을 온프레미스 라우터에 광고, 또는 정적 라우트 | Pod 트래픽을 노드 IP 로 SNAT |
| 웹훅을 하이브리드 노드에서 실행 | ✅ | ❌ (클라우드 노드에서 실행해야 함) |
| ALB/NLB IP 타깃으로 하이브리드 Pod 직접 연결 | ✅ | ❌ |
| 클라우드 Pod → 하이브리드 Pod 직접 통신 | ✅ | ❌ (NodePort 또는 노드 IP 를 타깃으로 한 LB 경유만 가능. ClusterIP 는 결국 Pod IP 로 DNAT 되어 실패) |
| metrics-server 등 API Aggregation 을 하이브리드에서 실행 | ✅ | ❌ |
| 네트워크팀 협의 | 필요 (BGP 피어링) | 적음 |

라우팅 가능하게 만드는 방법은 세 가지입니다. 온프레미스 라우터에 Pod CIDR 을 등록할 수 없으면 **EKS Hybrid Nodes gateway** 가 대안입니다.

| 방법 | 온프레미스 라우터 | 추가 인프라 | 제약 | 워크샵 |
|---|---|---|---|---|
| **Cilium BGP** (권장) | 노드와 BGP 피어링, Pod CIDR prefix 필터 | 없음 | BGP 지원 라우터 | [Lab 09-1](../workshop/labs/09-1-bgp-frr.md) (FRRouting) |
| **Static route** | 노드별 PodCIDR 정적 라우트 | 없음 | 노드 변경 시 수동 갱신 | [Lab 04](../workshop/labs/04-cni-cilium.md) · [09-2](../workshop/labs/09-2-static.md) |
| **Hybrid Nodes gateway** (VXLAN) | **변경 없음** (노드 IP 만 라우팅) | VPC 안 EC2 2대 (Active/Standby) | EKS Cilium + VTEP(1.17.13-1 / 1.18.8-1 / 1.19.2-1+), `l7Proxy=false`, 대역폭 = gateway 1대, 터널 평문 | [Lab 09-3](../workshop/labs/09-3-vxlan-gateway.md) |
| 라우팅 안 함 (NAT) | 변경 없음 | 없음 | 위 표의 ❌ 항목 | [Lab 09-4](../workshop/labs/09-4-no-routing.md) |

### Cilium BGP 예시 (온프레미스 ToR 라우터와 피어링)
```yaml
apiVersion: cilium.io/v2alpha1
kind: CiliumBGPClusterConfig
metadata:
  name: hybrid-bgp
spec:
  nodeSelector:
    matchLabels:
      eks.amazonaws.com/compute-type: hybrid
  bgpInstances:
    - name: "rack1"
      localASN: 65001
      peers:
        - name: "tor-router"
          peerASN: 65000
          peerAddress: 10.80.0.1
          peerConfigRef:
            name: "cilium-peer"
---
apiVersion: cilium.io/v2alpha1
kind: CiliumBGPPeerConfig
metadata:
  name: cilium-peer
spec:
  families:
    - afi: ipv4
      safi: unicast
      advertisements:
        matchLabels:
          advertise: bgp
---
apiVersion: cilium.io/v2alpha1
kind: CiliumBGPAdvertisement
metadata:
  name: pod-cidr
  labels:
    advertise: bgp
spec:
  advertisements:
    - advertisementType: "PodCIDR"
```
> Cilium 버전에 따라 BGP API 버전(v2alpha1/v2)이 다릅니다. 설치한 Cilium 버전 문서를 확인하세요.

## 3.5 CNI 선택

- **VPC CNI 는 하이브리드 노드에서 동작하지 않습니다.** (EKS 애드온 VPC CNI DaemonSet 은 하이브리드 노드를 자동 제외)
- **Cilium** 을 하이브리드 노드에만 설치 – AWS 가 빌드한 차트(`oci://public.ecr.aws/eks/cilium/cilium`, v1.17.x/v1.18.x)를 써야 AWS 기술지원 대상
- Calico 도 동작하지만 AWS 공식 문서에서 빠졌고(예제는 `aws-samples/eks-hybrid-examples`), AWS 지원 대상이 아님
- AWS 지원 범위: VXLAN 터널 모드, Cluster Scope IPAM, K8s NetworkPolicy, BGP Control Plane, Cilium Ingress/Gateway, LB IPAM, kube-proxy replacement (IPv4)
- IPAM 의 Pod CIDR 풀은 반드시 `remotePodNetworks` 와 일치
- 클라우드 노드와 하이브리드 노드가 공존하면 **CNI 는 노드 어피니티로 분리**

| 항목 | Cilium | Calico |
|---|---|---|
| 데이터패스 | eBPF | iptables / eBPF |
| BGP | BGP Control Plane | 내장 BGP (BIRD) |
| LB IPAM / L2 Announcement | ✅ (MetalLB 대체 가능) | 별도 (MetalLB 등) |
| Ingress / Gateway API | ✅ | - |
| AWS 기술지원 | ✅ (AWS 빌드 차트) | ❌ |

## 3.6 방화벽 포트 / 엔드포인트 요구사항

### 온프레미스 ↔ EKS 컨트롤 플레인

| 방향 | 출발 | 도착 | 포트 | 용도 |
|---|---|---|---|---|
| Outbound | 하이브리드 노드 | EKS API 엔드포인트 (클러스터 ENI 또는 퍼블릭) | TCP 443 | kubelet, kube-proxy, CNI → API |
| Outbound | 하이브리드 Pod | EKS API 엔드포인트 | TCP 443 | Pod 의 in-cluster API 호출 |
| **Inbound** | 클러스터 ENI (VPC 서브넷) | 하이브리드 노드 | **TCP 10250** | kubelet (logs/exec/port-forward/metrics) |
| Inbound | 클러스터 ENI | 하이브리드 Pod | 웹훅 포트 (예: 443, 8443, 9443) | Admission Webhook |

### 노드 ↔ 노드 (CNI)

| CNI | 포트 |
|---|---|
| Cilium VXLAN | UDP 8472 |
| Cilium Geneve | UDP 6081 |
| Cilium health | TCP 4240, ICMP |
| Cilium Hubble | TCP 4244 |
| Calico BGP | TCP 179 |
| Calico VXLAN / IPIP | UDP 4789 / IP-in-IP(프로토콜 4) |
| Calico Typha | TCP 5473 |
| CoreDNS | UDP/TCP 53 |

### 노드 → AWS 서비스 엔드포인트 (TCP 443)

| 서비스 | 엔드포인트 예 (`<region>` 치환) | 필요 시점 |
|---|---|---|
| nodeadm 아티팩트 | `hybrid-assets.eks.amazonaws.com` | 설치/업그레이드 |
| EKS | `eks.<region>.amazonaws.com` | DescribeCluster |
| EKS Auth (Pod Identity) | `eks-auth.<region>.api.aws` | Pod Identity 사용 시 |
| ECR | `<account>.dkr.ecr.<region>.amazonaws.com`, `api.ecr.<region>.amazonaws.com` | 이미지 Pull |
| S3 (ECR 레이어) | `prod-<region>-starport-layer-bucket.s3.<region>.amazonaws.com` | 이미지 Pull |
| SSM | `ssm.<region>.amazonaws.com`, `ssmmessages.<region>...`, `ec2messages.<region>...` | SSM 사용 시 |
| IAM Roles Anywhere | `rolesanywhere.<region>.amazonaws.com` | Roles Anywhere 사용 시 |
| STS | `sts.<region>.amazonaws.com` | IRSA, 자격증명 |
| OS 패키지 저장소 | apt/yum 미러, (containerd) Docker 저장소 | 설치 시 |
| CloudWatch Logs/Metrics | `logs.<region>...`, `monitoring.<region>...` | 관측성 애드온 |

> 🔒 **인터넷이 안 되는 폐쇄망**이라면: VPC Interface Endpoint(PrivateLink)를 만들고 온프레미스 DNS 가 이를 해석하도록 **Route 53 Resolver 인바운드 엔드포인트**로 포워딩하세요. 노드 설치 패키지는 사내 미러(Artifactory/Nexus)와 nodeadm 아티팩트 사전 다운로드로 대응합니다. 자세한 체크리스트는 [07. 온프레미스 설치 체크리스트](07-onprem-checklist.md).

## 3.7 클러스터 엔드포인트 접근 방식

| 방식 | 노드 → API 경로 | 고려사항 |
|---|---|---|
| **Public** | 온프레미스 인터넷 출구 → 퍼블릭 엔드포인트 | 구성 간단. `publicAccessCidrs` 로 DC 출구 IP 만 허용 권장 |
| **Private** | VPN/DX → 클러스터 ENI | 인터넷 노출 없음. 온프레미스 DNS 에서 EKS 엔드포인트 도메인을 VPC 로 조건부 포워딩(Route 53 Resolver 인바운드) 필요 |
| Public + Private | VPC 밖(온프레미스)은 퍼블릭 IP 로 해석 | 하이브리드 노드 클러스터에서는 **사용 불가** → Public 또는 Private 중 하나로 구성 (AWS 요구사항) |

```mermaid
flowchart LR
    subgraph DC["온프레미스"]
        N["Hybrid Node"] --> DNS["사내 DNS"]
    end
    DNS -- "*.eks.amazonaws.com 조건부 포워딩" --> IN["Route 53 Resolver<br/>Inbound Endpoint (VPC)"]
    IN --> PHZ["EKS 프라이빗 DNS<br/>→ 클러스터 ENI IP"]
    N -- "443 via VPN/DX" --> ENI["클러스터 ENI"]
```

## 3.8 로드밸런싱 / 인그레스

| 요구 | 방법 |
|---|---|
| AWS ALB/NLB → 하이브리드 Pod | **AWS Load Balancer Controller**, `target-type: ip` (Pod CIDR 라우팅 필요). LBC 는 클라우드 노드에서 실행 권장 |
| 온프레미스 LB IP (Service type LoadBalancer) | **Cilium LB IPAM + BGP/L2 Announcement** 또는 **MetalLB** → 인터넷 직접 수신 설계는 [10. 온프레미스 인그레스](10-onprem-ingress.md) |
| 기존 하드웨어 LB (F5 등) | 벤더 컨트롤러 (F5 CIS 등) 또는 NodePort |
| 인그레스 | Cilium Ingress/Gateway API, ingress-nginx 등 |

## 3.9 DNS

- CoreDNS 는 클라우드/하이브리드 어디서든 실행 가능하지만, **하이브리드 Pod 의 DNS 질의가 VPN/DX 를 타지 않도록** 하이브리드 노드에도 CoreDNS 레플리카를 두는 것을 권장 (토폴로지 분산 + `trafficDistribution`/topology aware routing)
- 사내 도메인 해석: CoreDNS `forward` 플러그인으로 사내 DNS 에 조건부 포워딩
- 노드의 `/etc/resolv.conf` 가 사내 DNS 를 가리키는지 확인 (kubelet 이 Pod 의 upstream 으로 사용)
- 상세 설계(아키텍처, Resolver 엔드포인트, NodeLocal DNSCache)는 [16. DNS 설계](16-dns.md) 참고

---
이전: [02. 아키텍처](02-architecture.md) · 다음: [04. 보안 / IAM](04-security-iam.md)
