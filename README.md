# Amazon EKS Hybrid Nodes – 설명자료 & 핸즈온 워크샵

온프레미스·엣지 서버를 **AWS 관리형 EKS 컨트롤 플레인**에 워커 노드로 붙이는 **EKS Hybrid Nodes**의 아키텍처 설명자료와 실습 워크샵입니다.

![](https://github.com/gnosia93/eks-hybrid-node/blob/main/hybrid-arch.jpg)

* Architecture Overview (eBGP Design)  
This architecture uses an eBGP (External BGP) design across different network tiers (Border Router, Spine, ToR switches, and EKS Hybrid Nodes). By assigning distinct private ASNs (64512–65534) to each tier/rack, the network prevents routing loops natively via AS-Path checks, enables fast failover, and supports ECMP load balancing for Pod CIDRs and LoadBalancer VIPs.

* Flexibility for Existing Environments (iBGP / OSPF Option)  
Note that assigning a unique ASN to every switch is not mandatory. If your existing data center already operates under a single ASN (using iBGP or an IGP like OSPF), you can retain your existing data center ASN across all physical switches and simply establish an eBGP peering session between the ToR switches and the EKS Hybrid Nodes (using a single shared Kubernetes ASN, e.g., 65100).



## 📚 설명자료 (`docs/`)

| # | 문서 | 내용 |
|---|---|---|
| 01 | [개요](docs/01-overview.md) | 정의, 필요성, 사용 사례, Outposts/EKS Anywhere 비교, 과금, 지원 범위 |
| 02 | [아키텍처](docs/02-architecture.md) | 전체 구조, 책임 분담, 조인 시퀀스, 노드 내부 구성, 트래픽 흐름, 배포 패턴 |
| 03 | [네트워크 설계](docs/03-networking.md) | CIDR, 연결(VPN/DX), 라우팅, Pod 라우팅(BGP), CNI, 방화벽 포트, 엔드포인트, LB, DNS |
| 04 | [보안 / IAM](docs/04-security-iam.md) | SSM vs IAM Roles Anywhere, Hybrid Role, Access Entry, 보안 통제, Pod Identity |
| 05 | [nodeadm 과 노드 수명주기](docs/05-nodeadm-lifecycle.md) | install/init/upgrade/uninstall/debug, NodeConfig, 업그레이드 전략 |
| 06 | [운영](docs/06-operations.md) | 애드온 호환성, 관측성, 스토리지, 단절 시 동작, 트러블슈팅, Best Practices |
| 07 | [**온프레미스 설치 체크리스트**](docs/07-onprem-checklist.md) | **네트워크·보안·서버** 단 고려사항/주의사항/체크리스트, Go-Live 테스트, 흔한 실수 TOP 10 |
| 08 | [Transit Gateway](docs/08-transit-gateway.md) | TGW 개념(첨부/연관/전파), Hybrid Nodes 라우팅, TGW vs VGW vs Peering, 설계 패턴, **워크샵에서 테스트 불가한 부분** |
| 09 | [VPN vs Direct Connect](docs/09-connectivity-vpn-vs-dx.md) | 두 방식 비교, Hybrid Nodes 관점 차이, **추천 연결 아키텍처 A~D**, 선택 가이드 |
| 10 | [온프레미스 인터넷 직접 수신](docs/10-onprem-ingress.md) | AWS/ELB 미경유 인그레스, Cilium LB IPAM + BGP, DMZ 아키텍처, ELB 대체 체크리스트, 페일오버 패턴 |

## 🛠 워크샵 (`workshop/`)

AWS 계정 하나로 **가상 온프레미스(VPC) + Transit Gateway** 를 만들어 전체 과정을 실습합니다. → [워크샵 시작하기](workshop/README.md)

| Lab | 내용 |
|---|---|
| 00 | 사전 준비 |
| 01 | Terraform 으로 EKS(Remote Network) + 가상 온프레미스 + TGW 배포 |
| 02 | Hybrid Role · Access Entry · SSM 하이브리드 활성화 |
| 03 | nodeadm 으로 노드 조인 |
| 04 | Cilium 설치 + Pod CIDR 라우팅 |
| 05 | 하이브리드/클라우드 워크로드 배치, 크로스 환경 통신 |
| 06 | AWS Load Balancer Controller + ALB → 온프레미스 Pod |
| 07 | Day-2: 진단, 라우트 누락·회선 단절 실험, 노드 교체/업그레이드 |
| 08 | 정리 |

## ⚠️ 참고

- 내용은 작성 시점 기준이며, 지원 OS·K8s 버전·Cilium 버전·애드온 호환성은 변경될 수 있습니다. 실제 도입 전에는 [공식 문서](https://docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-overview.html)를 확인하세요.
- 워크샵은 EC2 를 하이브리드 노드로 사용합니다. 이것은 **학습용**이며 프로덕션 지원 구성이 아닙니다.

## 🔗 참고 자료

- [Use your on-premises infrastructure in Amazon EKS clusters with Amazon EKS Hybrid Nodes (AWS Blog)](https://aws.amazon.com/ko/blogs/aws/use-your-on-premises-infrastructure-in-amazon-eks-clusters-with-amazon-eks-hybrid-nodes)
