# EKS Hybrid Nodes 고객 논의 시 네트워크 이슈 대응 (내부용)

컨테이너 SA가 DX/VPN 설계, 고객 라우터의 BGP 정책, 방화벽 장비별 설정까지 현장에서 답하려 하면 신뢰를 잃기 쉽습니다. Hybrid Nodes에서 쿠버네티스 쪽(nodeadm, Cilium Helm 값)은 비교적 정형화돼 있습니다. 고객마다 달라지는 건 네트워크와 보안 승인이라 더 그렇습니다.

그렇다고 네트워킹 SA에게 통째로 넘길 수도 없습니다. pod CIDR가 왜 라우팅돼야 하는지, 10250 인바운드가 왜 필요한지, webhook이 왜 문제가 되는지 설명할 사람이 없어지기 때문입니다. 그래서 역할을 나누는 게 맞다고 봅니다. 컨테이너 SA는 "K8s가 네트워크에 요구하는 것"을 정의하고 번역합니다. 연결 구현은 네트워킹 SA와 고객 네트워크팀이 맡습니다. 요구 항목의 수가 정해져 있어서 이 부분은 컨테이너 SA가 충분히 맡을 수 있습니다.

## 역할 분담

| 영역 | 내용 | 오너 |
|---|---|---|
| 하이브리드 연결 | DX, Site-to-Site VPN, 3rd-party VPN, TGW·VGW, 이중화, 엣지 라우터↔AWS BGP | 네트워킹 SA + 고객 네트워크팀 |
| CIDR 계획 | node·pod·service·VPC CIDR 비중첩 (RFC1918 또는 100.64.0.0/10) | 컨테이너 SA 초안 → 네트워크팀 확정 |
| pod CIDR 라우팅 | Cilium BGP, static route, Hybrid Nodes gateway(VXLAN), proxy ARP, 라우팅 안 함 중 선택 | 공동 (Cilium 설정은 플랫폼팀, 라우터 피어링·필터는 네트워크팀) |
| 노드 간 통신 | Cilium VXLAN, health check | 컨테이너 SA |
| 방화벽 | 방향·포트·출발지·목적지 매트릭스 | 컨테이너 SA 작성 → 보안팀 승인 |

## 네트워크·보안팀과 얘기할 때 포인트

1. **BGP가 두 군데 나온다는 것부터 구분하세요.**
   - ① 엣지 라우터 ↔ AWS(DX VIF, VPN 터널) 구간의 BGP는 네트워킹 SA 영역입니다.
   - ② Cilium(각 하이브리드 노드) ↔ 온프렘 라우터 구간의 BGP는 pod CIDR 광고용입니다.
   - 라우터가 ②로 배운 pod CIDR를 ① 구간으로 AWS에 다시 광고해야 VPC에서 pod에 닿습니다. 이 둘을 구분하지 않으면 회의에서 서로 다른 BGP를 얘기하게 됩니다.
2. **K8s 용어 대신 라우팅과 방화벽 룰로 말하세요.** 요구사항을 "node CIDR는 VPC와 양방향 라우팅(필수), pod CIDR는 선택, 방화벽은 아래 표"로 정리하면 네트워크팀이 바로 검토할 수 있습니다. 연결 수단은 DX, Site-to-Site VPN, 자체 VPN 무엇이든 됩니다. 권장치는 100 Mbps 이상, RTT 200 ms 이하이고 필수 조건은 아닙니다.
3. **컨트롤 플레인 인바운드의 출발지는 고객 VPC 안입니다.** API server → kubelet(10250)과 webhook 트래픽은 클러스터 생성 때 지정한 서브넷에 있는 EKS ENI에서 나옵니다. 이 서브넷을 작게 잡으면 방화벽 출발지 범위를 좁힐 수 있습니다. ENI는 버전 업그레이드 때 다시 만들어지면서 IP가 바뀝니다. 그래서 룰은 개별 IP(/32) 대신 서브넷 CIDR 단위로 잡아야 합니다.
4. **VXLAN은 온프렘 노드끼리만 씁니다.** AWS 권장 구성에서 Cilium은 하이브리드 노드에만 뜹니다. 그래서 VXLAN 트래픽은 DX/VPN 구간을 지나지 않고, node CIDR 내부에 UDP 8472만 열면 됩니다. AWS 개념 문서의 VXLAN 예시에는 4789로 나와 있지만 Cilium 기본값은 Linux 기본값인 8472라 헷갈리기 쉽습니다. "오버레이 말고 native routing으로 하자"는 요청이 오면, AWS 지원 기능 표에 올라 있는 Cilium 네트워킹 모드는 VXLAN뿐이라는 점을 먼저 짚어야 합니다.
5. **pod CIDR 라우팅은 선택지로 제시하세요.** 서버와의 BGP 피어링을 정책상 허용하지 않는 네트워크팀도 있습니다. AWS는 BGP를 권장하지만 대안도 문서화해 두었습니다.

| 방식 | 네트워크팀 작업 | 트레이드오프 |
|---|---|---|
| Cilium BGP (AWS 권장) | ASN·peer IP·타이머 합의, 라우터에서 pod CIDR 범위만 받도록 prefix 필터 | 노드가 늘고 줄 때 자동 반영. 서버와의 피어링 승인 필요 |
| Static route | 노드별 pod CIDR를 라우터에 직접 등록 | 라우터 BGP 불필요. 노드를 추가·교체할 때마다 갱신해야 해서 소규모·고정 환경용 |
| Hybrid Nodes gateway (VXLAN) | 없음. 노드 CIDR ↔ gateway 노드 사이 UDP 8472만 허용 | VPC에 gateway EC2 노드 2대(Active/Standby) 필요. EKS Cilium + VTEP 필요, 트래픽이 Active gateway 1대를 지나가며 터널은 암호화되지 않음 |
| Proxy ARP | 없음 | 노드와 라우터가 같은 L2일 때만 가능. AWS의 Cilium 지원 기능 표에는 없음 |
| pod CIDR 라우팅 안함 | 없음 | webhook과 metrics-server는 클라우드 노드에서 실행. 클라우드 pod ↔ 하이브리드 pod 직접 통신 불가. ALB·AMP도 하이브리드 pod에 직접 접근 불가 |

PoC는 "라우팅 안 함"과 Site-to-Site VPN 조합으로 BGP 없이 시작할 수 있습니다. DX와 Cilium BGP는 운영으로 넘어갈 때 붙이면 첫 합의의 문턱이 낮아집니다.



> [!NOTE]
> **Proxy ARP (프록시 ARP)란?**
> 상위 네트워크 장비(라우터/스위치)에 별도의 라우팅(BGP, Static Route)을 추가하지 않고, **워커 노드가 Pod를 대신해 ARP 요청에 자신의 MAC 주소로 응답**하여 외부와 직접 통신하게 해주는 방식입니다.
>
> * **작동 원리:** 외부에서 Pod IP로 통신을 시도하면, 해당 Pod를 호스팅하는 워커 노드가 ARP 요청을 가로채 대신 응답한 뒤 패킷을 받아 내부 Pod로 전달합니다.
> * **필수 조건:** Pod IP 대역(Pod CIDR)과 워커 노드 IP 대역이 **동일한 L2 서브넷(브로드캐스트 도메인)** 안에 속해 있어야 합니다.
> * **장점:** 기존 스위치나 라우터 설정을 전혀 변경하지 않고도 외부에서 Pod IP로 직접 접근할 수 있습니다.
> * **주의사항:** L2 브로드캐스트 트래픽이 증가할 수 있어 대규모 클러스터에는 적합하지 않습니다.


## 방화벽 매트릭스 뼈대

| 구간 | 포트 | 출발지 → 목적지 | 용도 | 조건 |
|---|---|---|---|---|
| 온프렘 → AWS | TCP 443 | node CIDR → EKS ENI 서브넷 | kubelet·pod → API server | 필수 (masquerade를 끄면 pod CIDR도) |
| AWS → 온프렘 | TCP 10250 | EKS ENI 서브넷 → node CIDR | API server → kubelet (logs, exec 등) | 필수 |
| AWS → 온프렘 | webhook 포트 | EKS ENI 서브넷 → pod CIDR | API server → webhook, metrics-server | 해당 컴포넌트를 하이브리드 노드에서 돌릴 때 |
| 온프렘 → AWS | TCP 443 | node → SSM 또는 IAM Roles Anywhere | 노드 자격 증명 갱신 | 필수 (둘 중 하나) |
| 온프렘 → AWS·인터넷 | TCP 443 | node → hybrid-assets.eks.amazonaws.com, EKS·ECR, OS 패키지 저장소 | 노드 설치·업그레이드, 이미지 pull | 설치는 OS 이미지 빌드 때 1회로 끝낼 수 있음 |
| 노드 ↔ 노드 | UDP 8472 | node CIDR 내부 | Cilium VXLAN | 필수 |
| 노드 ↔ 노드 | TCP 4240, ICMP 8/0 | node CIDR 내부 | cilium-health | 권장 |
| 노드 → 라우터 | TCP 179 | node CIDR → 온프렘 라우터 | Cilium BGP | BGP를 쓸 때 |

- 위 표는 Private 엔드포인트 기준입니다. Hybrid Nodes 클러스터는 Public 또는 Private 중 하나만 쓸 수 있습니다. 둘 다 켜면 VPC 밖의 하이브리드 노드가 엔드포인트를 퍼블릭 IP로 해석하기 때문입니다. Public을 고르면 노드 → 퍼블릭 엔드포인트 TCP 443(인터넷·프록시 경유)이 추가됩니다.
- IRSA(STS), Pod Identity(EKS Auth), 앱 포트, CoreDNS 위치에 따른 53번 같은 나머지 항목은 AWS 문서의 표를 그대로 쓰면 됩니다.

> [!IMPORTANT]
> **Cilium BGP TCP 179: 누가 서버인가**
>
> Cilium BGP 기본 설정에서는 온프렘 라우터가 서버(TCP 179에서 대기)이고, 하이브리드 노드가 클라이언트(연결 시작)입니다. Cilium BGP Control Plane은 기본적으로 listening 포트 없이 라우터 인스턴스를 띄웁니다. 그래서 설정된 peer로 연결을 시작만 하고, 들어오는 연결은 받지 않습니다. ([Cilium BGP Control Plane Resources](https://docs.cilium.io/en/stable/network/bgp-control-plane/bgp-control-plane-configuration/))
>
> 일반 BGP였다면 서버가 정해져 있지 않습니다. 양쪽 모두 179에서 대기하면서 서로 연결을 시도할 수 있고, 두 연결이 겹치면 하나만 남깁니다. Cilium은 179에서 대기하지 않으므로, 연결을 여는 쪽이 항상 노드로 고정됩니다.
>
> 방화벽과 라우터 설정은 이렇게 하면 됩니다.
>
> - **방화벽 룰:** 출발지 node CIDR(임시 포트) → 목적지 라우터 IP, TCP 179 한 방향이면 됩니다. stateful 방화벽이라면 라우터 → 노드:179 역방향 룰은 필요 없습니다. 상태를 추적하지 않는 ACL이라면 응답 트래픽(라우터:179 → 노드 임시 포트)을 따로 허용해야 합니다.
> - **라우터 설정:** 라우터는 passive나 dynamic neighbor로 설정하는 게 좋습니다. dynamic neighbor는 node CIDR를 listen range로 등록하는 방식이며, Cisco·Arista에서는 `bgp listen range`, Juniper에서는 `allow`가 해당 기능입니다. 이렇게 하면 노드가 늘어도 라우터에 노드별 neighbor를 추가하지 않아도 됩니다. 라우터가 노드 쪽으로 쓸데없이 연결을 시도하지도 않습니다. 네트워크팀이 BGP 운영 부담을 걱정할 때 내세울 수 있는 근거입니다.




## 진행 방식

- 첫 설계 미팅부터 네트워킹 SA를 같이 들어가게 하고, 고객 쪽에도 네트워크팀과 보안팀 참석을 요청하세요. 문서에는 Cilium의 pod CIDR 풀과 노드당 mask size를 배포 후 바꾸지 말라고 적혀 있습니다. 그래서 CIDR는 처음부터 네트워크팀과 확정해야 합니다.
- 미팅 전에 CIDR 계획, pod 라우팅 선택지, 방화벽 매트릭스를 1장으로 묶어 보내고 사전 검토를 받아 두세요.
- 지원 경계를 초기에 밝혀 두세요.
  - AWS 지원 범위는 AWS가 빌드한 Cilium의 기본 구성(VXLAN, cluster-scope IPAM, BGP Control Plane 등)까지입니다.
  - Calico 문서는 eks-hybrid-examples 저장소로 옮겨졌습니다.
  - 3rd-party VPN과 방화벽 장비는 고객과 벤더의 영역입니다.
- "DX가 끊기면 어떻게 되나"는 AWS 문서도 흔한 질문으로 꼽습니다. [네트워크 단절 가이드](https://docs.aws.amazon.com/eks/latest/best-practices/hybrid-nodes-network-disconnections.html)를 미리 보고 가세요.

## 참고 문서

- [Prepare networking for hybrid nodes](https://docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-networking.html)
- [Configure CNI for hybrid nodes](https://docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-cni.html)
- [Kubernetes concepts for hybrid nodes](https://docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-concepts-kubernetes.html)
- [Configure webhooks for hybrid nodes](https://docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-webhooks.html)
- [Create a cluster with hybrid nodes](https://docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-cluster-create.html)
- [Cilium firewall rules](https://docs.cilium.io/en/stable/operations/system_requirements/#firewall-rules)


# EKS Hybrid Nodes: pod CIDR 라우팅 안 함 구성의 통신 범위

## 요약

- "라우팅 안 함"은 pod CIDR를 온프렘과 VPC에서 라우팅하지 않는다는 뜻이다. node CIDR 라우팅은 어느 구성에서든 필수다.
- 판단 기준은 목적지다. 목적지가 node IP인 연결은 동작한다. 밖에서 pod IP로 먼저 여는 연결만 막힌다.

## 통신별 동작

| 통신 | 목적지 | pod CIDR 라우팅 안 할 때 |
|---|---|---|
| kubelet → API server (TCP 443) | EKS ENI | 동작 |
| API server → kubelet (TCP 10250): logs, exec, port-forward | node IP | 동작 |
| pod → VPC·외부 | VPC 등 | 동작 (출발지가 node IP로 바뀜) |
| API server → webhook pod, metrics-server pod | pod IP | 안 됨. EC2 노드로 옮기거나 gateway 사용 |
| EC2 노드의 pod → 하이브리드 pod | pod IP | 안 됨. gateway 또는 pod CIDR 라우팅 필요 |
| ALB·NLB(IP 타깃), AMP → 하이브리드 pod | pod IP | 안 됨. gateway 또는 pod CIDR 라우팅 필요 |

## 참고

- `kubectl port-forward`도 동작한다. API server는 node IP의 kubelet까지만 연결하고, 그다음 kubelet이 같은 노드 안에서 pod로 연결한다.
- 막히는 통신에는 세 가지 대안이 있다.
  - webhook과 metrics-server를 EC2 노드에서 실행한다 (혼합 구성).
  - Hybrid Nodes gateway를 쓴다.
  - pod CIDR를 라우팅한다 (Cilium BGP 등).

## 관련 메모

- **Node-level masquerade:** 이 구성에서는 masquerade가 반드시 켜져 있어야 한다 (Cilium 기본값). masquerade는 pod가 먼저 연 연결의 응답만 돌아오게 해 준다. 밖에서 pod IP로 들어오는 연결은 masquerade를 켜도 여전히 막힌다.
- **API server → kubelet (TCP 10250):** 연결은 API server가 연다. 출발지는 고객 VPC 클러스터 서브넷에 있는 EKS ENI다. 그래서 온프렘 방화벽에서 인바운드 10250을 허용해야 한다.
- **metrics-server를 EC2 노드로 옮길 때:** metrics-server가 kubelet 10250에 접속하는 출발지가 EC2 노드(pod) 서브넷으로 바뀐다. 온프렘 방화벽에 이 대역도 허용해야 한다.
- **Hybrid Nodes gateway:** gateway를 쓰면 온프렘에서 pod CIDR를 라우팅하지 않아도 VPC에서 pod에 닿는다. 대신 node CIDR와 gateway 노드 사이의 UDP 8472 트래픽이 DX/VPN을 지나간다. 이 VXLAN 터널은 암호화되지 않으므로 DX MACsec이나 VPN 위에서 쓴다.

## 용어 주의

- 문서와 고객 자료에는 "라우팅 안 함" 대신 "pod CIDR 라우팅 안 함"이라고 쓴다. 그냥 "라우팅 안 함"이라고 쓰면 노드 통신까지 막히는 구성으로 오해할 수 있다.

## 출처

- [Prepare networking for hybrid nodes](https://docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-networking.html)
- [Configure webhooks for hybrid nodes](https://docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-webhooks.html)
- [Configure CNI for hybrid nodes](https://docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-cni.html)
- [Amazon EKS Hybrid Nodes gateway](https://docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-gateway-overview.html)

