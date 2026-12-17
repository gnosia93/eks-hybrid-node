# EKS Hybrid Nodes 네트워크 요구사항 (검토용 초안)

대상: 고객 네트워크팀·보안팀 사전 검토 | 작성: AWS ○○○ | 일자: ____

## 1. 구성 개요

- Kubernetes 컨트롤 플레인은 AWS 리전에서 EKS가 운영합니다. 온프렘 서버는 워커 노드(하이브리드 노드)로 클러스터에 참여합니다.
- 컨트롤 플레인에서 노드로 가는 통신(kubelet, webhook)은 고객 VPC 서브넷에 생성되는 EKS ENI에서 출발합니다. 따라서 온프렘과 VPC 사이에 사설 연결이 필요합니다.
- 노드 간 pod 통신은 CNI(Cilium)가 VXLAN으로 캡슐화해 처리합니다. 이 트래픽은 온프렘 안에서만 흐릅니다.

## 2. 기본 요건

| 항목 | 요건 | 비고 |
|---|---|---|
| 사설 연결 | DX, Site-to-Site VPN, 고객 자체 VPN 중 택1 | 연결 방식에 대한 EKS 제약 없음 |
| 대역폭·지연 | 100 Mbps 이상, 왕복 지연 200 ms 이하 권장 | 필수 조건 아님. 노드 수, 이미지 크기, 로그·모니터링 양에 따라 다름 |
| CIDR | node·pod CIDR는 RFC1918 또는 100.64.0.0/10. node·pod·VPC·service CIDR는 서로 겹치면 안 됨 | pod CIDR와 노드당 할당 크기는 Cilium 배포 후 바꾸지 않도록 안내돼 있어 사전 확정 필요. service CIDR는 명시 지정 권장 |
| API 엔드포인트 | Public 또는 Private 중 하나 (Public+Private 동시 사용 불가) | 가안: Private. 공용 DNS에서 VPC 사설 IP로 해석되므로 노드 → API server 트래픽이 사설 연결로 흐름 |
| 프록시 | 사용 가능 | OS, containerd, kubelet, SSM agent, kube-proxy에 프록시 설정 |



> [!IMPORTANT]
> **IP 대역 디자인**
>
> EKS Hybrid Nodes의 온프렘 node·pod CIDR는 아래 주소 범위 안에서 골라야 한다. 이 범위를 벗어난 대역은 EKS 클러스터의 remote node network나 remote pod network로 등록할 수 없다.
>
> **허용 범위**
>
> | 구분 | 범위 | 성격 |
> |---|---|---|
> | RFC 1918 사설 대역 | 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 | 사내망에서 흔히 쓰는 사설 IP |
> | RFC 6598 CGNAT 대역 | 100.64.0.0/10 (100.64.0.0 ~ 100.127.255.255) | 통신사 CGNAT용으로 예약된 공유 주소. 인터넷에서 라우팅되지 않음 |
>
> 범위 조건 외에 아래 조건도 함께 지켜야 한다.
>
> - node, pod, VPC, service CIDR는 서로 겹치면 안 된다.
> - IPv4만 쓸 수 있다.
>
> **예시**
>
> | 설정 | 결과 | 이유 |
> |---|---|---|
> | node 10.80.0.0/24, pod 100.64.0.0/16 | 가능 | 둘 다 허용 범위 안에 있고 서로 겹치지 않음 |
> | node 10.80.0.0/24, pod 10.80.0.0/16 | 불가 | pod 대역이 node 대역을 포함해 겹침 |
> | pod 10.0.0.0/16, VPC 10.0.0.0/16 | 불가 | VPC CIDR와 겹침 |
> | node 50.10.0.0/24 (사내망에서 쓰는 공인 대역) | 불가 | 허용 범위 밖 |
>
> **100.64.0.0/10을 쓰는 경우**
>
> pod는 IP를 많이 쓴다. 노드당 /25로 잡으면 노드 한 대가 주소 128개를 가져간다. 10.x 대역이 빠듯한 고객은 주소가 약 420만 개인 100.64.0.0/10을 pod CIDR로 쓸 수 있다.
>
> **주의할 점**
>
> - **pod CIDR 변경:** pod CIDR와 노드당 할당 크기(mask)는 Cilium 배포 후 바꾸지 않도록 안내돼 있다. 노드 증설 계획까지 감안해 처음부터 여유 있게 잡는다.
> - **사내 공인 IP 대역:** 일부 대기업이나 금융사처럼 사내망 서버에 공인 IP 대역을 쓰는 고객이 있다. 이런 서버를 하이브리드 노드로 쓰려면 사설 대역 IP를 따로 마련해야 한다. 적격성 확인 단계에서 먼저 물어볼 항목이다.
> - **100.64.0.0/10 기존 사용 여부:** 이 대역은 RFC 1918 사설 대역이 아니라 공유 대역이다. 그래서 고객망 어딘가에서 이미 쓰고 있을 수 있다. 통신사 CGNAT 구간, VPN이나 오버레이 솔루션, 다른 EKS 클러스터의 pod 대역(VPC CNI custom networking)이 그런 예다. 네트워크팀에 사용 여부를 확인한다.
>
> **설계 체크**
>
> - **service CIDR:** 명시적으로 지정한다. 지정하지 않으면 EKS가 기본값(10.100.0.0/16, 172.20.0.0/16)과 다른 대역을 고를 수 있다.
> - **CIDR 개수 제한:** 클러스터당 remote node network와 remote pod network는 각각 최대 15개 CIDR까지 등록할 수 있다. 사이트가 여러 곳이면 사이트별 대역 배분을 미리 정한다.
>
> **출처**
>
> - [Prepare networking for hybrid nodes](https://docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-networking.html)
> - [Amazon EKS Hybrid Nodes overview](https://docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-overview.html)
> - [Configure CNI for hybrid nodes](https://docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-cni.html)
> - [Create an Amazon EKS cluster with hybrid nodes](https://docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-cluster-create.html)
> - [RFC 1918](https://datatracker.ietf.org/doc/html/rfc1918)
> - [RFC 6598](https://datatracker.ietf.org/doc/html/rfc6598)














## 3. 라우팅 요건

| 구간 | 필요한 경로 | 담당 |
|---|---|---|
| ① 온프렘 엣지 ↔ AWS (DX/VPN) | 온프렘 → AWS 방향으로 node CIDR(+ pod CIDR) 광고. AWS → 온프렘 방향으로 VPC CIDR 수신 | 네트워크팀 |
| ② VPC 라우트 테이블 | node CIDR(+ pod CIDR) → TGW, VGW 또는 고객 VPN 장비 | 클라우드 담당 |
| ③ 온프렘 라우터 ↔ 하이브리드 노드 | node CIDR는 기존 서버 대역과 동일하게 라우팅. pod CIDR는 4번의 방식 중 선택 | 네트워크팀 + 플랫폼팀 |

- "(+ pod CIDR)" 경로는 4번에서 "라우팅 안 함" 외의 방식을 고를 때만 필요합니다.
- ①의 BGP(엣지 ↔ AWS)와 4번의 Cilium BGP(노드 ↔ 온프렘 라우터)는 별개 세션입니다.

## 4. pod CIDR 라우팅 방식 (택1)

온프렘 라우터가 각 pod IP가 어느 노드에 있는지 알 수 있게 하는 방법입니다. AWS 쪽(컨트롤 플레인, EC2 노드의 pod, ALB 등)에서 온프렘 pod에 직접 접근하려면 이 중 하나가 필요합니다.

| 방식 | 네트워크팀 작업 | 영향 |
|---|---|---|
| Cilium BGP (AWS 권장) | 각 노드와 BGP 피어링(TCP 179). ASN·peer IP·타이머 합의. pod CIDR 범위만 받도록 prefix 필터 | 노드가 늘거나 줄면 경로가 자동 반영됨 |
| Static route | 노드별 pod CIDR를 라우터에 등록 | BGP 불필요. 노드를 추가·교체할 때마다 수동 갱신 (소규모·고정 환경용) |
| Hybrid Nodes gateway (VXLAN) | 없음. 노드 CIDR ↔ gateway 노드 사이 UDP 8472만 허용 | VPC에 gateway EC2 노드 2대(Active/Standby)를 둠. EKS Cilium 1.17.13-1 / 1.18.8-1 / 1.19.2-1 이상 + VTEP, L7 proxy 비활성화 필요. VPC ↔ 온프렘 pod 트래픽 전체가 Active gateway 1대를 지나가며, 터널은 암호화되지 않음 |
| Proxy ARP | 없음 | 노드와 라우터가 같은 L2일 때만 가능. AWS의 Cilium 지원 기능 목록에 없음 |
| 라우팅 안 함 | 없음 | webhook\*과 metrics-server를 EC2 노드에서 실행해야 함. EC2 노드의 pod, ALB/NLB(IP 타깃), AMP 수집기가 온프렘 pod에 직접 접근할 수 없음 |

\* webhook: 리소스를 생성·변경할 때 Kubernetes API server가 호출하는 확장 컴포넌트 (예: AWS Load Balancer Controller, cert-manager)

단계적 적용 (예시): PoC는 Site-to-Site VPN과 "라우팅 안 함"으로 BGP 없이 시작합니다. 이때 webhook을 실행할 EC2 노드를 포함합니다. 운영으로 전환할 때 DX와 Cilium BGP로 확장합니다.

워크샵 [Lab 09](workshop/labs/09-routing-modes.md)에서 BGP(FRRouting 라우터), Static, Hybrid Nodes gateway, 라우팅 안 함을 같은 테스트로 비교해 볼 수 있습니다.

## 5. 방화벽 요건

표의 "EKS 서브넷"은 클러스터 생성 때 지정하는 VPC 서브넷으로, EKS ENI가 여기에 생성됩니다.

| # | 방향 | 프로토콜·포트 | 출발지 → 목적지 | 용도 | 조건 |
|---|---|---|---|---|---|
| 1 | 온프렘 → AWS | TCP 443 | node CIDR → EKS 서브넷 | 노드·pod → API server | 필수 |
| 2 | AWS → 온프렘 | TCP 10250 | EKS 서브넷 → node CIDR | API server → kubelet (logs, exec 등) | 필수 |
| 3 | AWS → 온프렘 | TCP (webhook 포트) | EKS 서브넷 → pod CIDR | API server → webhook, metrics-server | 해당 컴포넌트를 온프렘에서 실행할 때. 포트는 애드온 확정 후 결정 |
| 4 | 온프렘 → AWS | TCP 443 | node CIDR → SSM 또는 IAM Roles Anywhere | 노드 IAM 자격 증명 갱신 | 필수 (선택한 방식만) |
| 5 | 온프렘 → AWS | TCP 443 | node CIDR → STS / EKS Auth | IRSA / Pod Identity | 사용할 때 |
| 6 | 온프렘 → AWS | TCP·UDP 53 | node CIDR → VPC CIDR | pod → CoreDNS | EC2 노드에도 CoreDNS를 둘 때 |
| 7 | 온프렘 내부 | UDP 8472 | node CIDR ↔ node CIDR | Cilium VXLAN | 필수. Linux 기본 포트 8472 사용 (IANA 표준 4789 아님) |
| 8 | 온프렘 내부 | TCP 4240, ICMP 8/0 | node CIDR ↔ node CIDR | Cilium 상태 점검 | 권장 |
| 9 | 온프렘 내부 | TCP 179 | node CIDR ↔ 온프렘 라우터 | Cilium BGP | BGP 방식일 때 |
| 10 | 온프렘 내부 | 앱 포트 | pod CIDR ↔ pod CIDR | 애플리케이션 간 통신 | 서비스별 정의 |
| 11 | AWS ↔ 온프렘 | UDP 8472 | gateway 노드 서브넷 ↔ node CIDR | Hybrid Nodes gateway VXLAN | gateway 방식일 때 |

- Cilium은 기본적으로 노드를 나가는 pod 트래픽의 출발지를 node IP로 NAT합니다. NAT를 끄면 1, 5, 6번의 출발지에 pod CIDR를 추가합니다.
- EKS ENI는 Kubernetes 버전 업그레이드 같은 클러스터 변경 때 다시 만들어지면서 IP가 바뀝니다. 그래서 룰은 개별 IP 대신 EKS 서브넷 CIDR로 설정합니다. 서브넷을 작게 잡으면 허용 범위도 좁아집니다.
- Public 엔드포인트를 선택하면 노드에서 클러스터 퍼블릭 엔드포인트로 가는 TCP 443(인터넷 또는 프록시 경유)을 추가로 허용해야 합니다.
- AWS 측 EKS 클러스터 보안 그룹의 인바운드 룰은 EKS가 자동으로 생성합니다.

## 6. 설치·운영 시 외부 접근 대상 (온프렘 → HTTPS 443)

| 대상 | 주소 | 시점 |
|---|---|---|
| EKS 노드 구성요소 | hybrid-assets.eks.amazonaws.com | 설치·업그레이드 |
| EKS API | eks.{region}.amazonaws.com | 설치·업그레이드 |
| ECR | api.ecr.{region}.amazonaws.com, EKS 애드온 이미지 레지스트리(리전별) | 설치, 이미지 pull |
| SSM (선택 시) | amazon-ssm-{region}.s3.{region}.amazonaws.com, ssm.{region}.amazonaws.com | 설치, 상시 |
| IAM Roles Anywhere (선택 시) | rolesanywhere.amazonaws.com, rolesanywhere.{region}.amazonaws.com | 설치, 상시 |
| OS 패키지 저장소 | OS별 (containerd, iptables 등) | 설치 |

- 설치 작업은 OS 이미지를 빌드할 때 한 번에 끝낼 수 있습니다. 그러면 운영 중 외부 접근을 줄일 수 있습니다.
- ECR 이미지 레이어는 S3에서 내려받습니다. 도메인 허용 목록에 해당 리전의 S3도 넣어야 합니다.

## 7. 지원 범위

- AWS 기술 지원: AWS가 제공하는 Cilium 빌드의 기본 구성 (VXLAN, Cluster Scope IPAM, Kubernetes Network Policy, BGP Control Plane 등)
- 고객 측 VPN·방화벽 장비와 3rd-party VPN 설정: 고객 또는 장비 벤더 영역
- 네트워크 단절 시 동작: [EKS Best Practices 가이드](https://docs.aws.amazon.com/eks/latest/best-practices/hybrid-nodes-network-disconnections.html) 참고

## 8. 확인 요청 사항

| # | 항목 | 선택지·예시 | 담당 | 회신 |
|---|---|---|---|---|
| 1 | node CIDR | | 네트워크팀 | |
| 2 | pod CIDR, 노드당 할당 크기 | 예: /25 = 노드당 pod 128개 | 네트워크팀 + 플랫폼팀 | |
| 3 | VPC CIDR, EKS 서브넷(2개 AZ 이상), service CIDR | | 클라우드 담당 + 플랫폼팀 | |
| 4 | 사설 연결 방식, AWS 측 게이트웨이 | DX / Site-to-Site VPN / 자체 VPN, TGW / VGW | 네트워크팀 | |
| 5 | API 엔드포인트 | Private(가안) / Public | 보안팀 | |
| 6 | pod CIDR 라우팅 방식 | Cilium BGP / Static / Hybrid Nodes gateway / Proxy ARP / 라우팅 안 함 | 네트워크팀 | |
| 7 | BGP 정보 (BGP 선택 시) | 노드 ASN, 라우터 ASN, peer IP, hold·keepalive 타이머 | 네트워크팀 | |
| 8 | 노드 IAM 자격 증명 방식 | SSM hybrid activations / IAM Roles Anywhere(X.509 인증서 필요) | 보안팀 | |
| 9 | 외부 접근 방식 | 직접 / 프록시 / 사전 빌드 이미지 | 네트워크팀 + 보안팀 | |
| 10 | 온프렘에서 실행할 애드온 목록 | webhook 포트 확정용 | 플랫폼팀 | |

## 참고 문서

- [Prepare networking for hybrid nodes](https://docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-networking.html)
- [Configure CNI for hybrid nodes](https://docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-cni.html)
- [Configure webhooks for hybrid nodes](https://docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-webhooks.html)
- [Create a cluster with hybrid nodes](https://docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-cluster-create.html)
- [Cilium firewall rules](https://docs.cilium.io/en/stable/operations/system_requirements/#firewall-rules)
