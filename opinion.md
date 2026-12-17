# EKS Hybrid Nodes 시장성에 대한 의견

## 결론

**넓게 팔리기보다는, 특정 고객층에서 확실히 팔릴** 제품으로 봅니다.

"온프레미스 자산은 남기면서 운영은 EKS로 통일하고 싶은 기존 AWS 고객"에게는 매력이 큽니다. 특히 GPU 쪽은 수요가 확실해 보입니다. 반대로 Kubernetes를 처음 쓰거나 비용에 민감한 고객에게 단독으로 팔기는 어렵습니다.

## 잘 팔릴 만한 곳

- **온프레미스 GPU를 이미 가진 기업.** 비싼 GPU 서버를 버리지 않고 EKS 운영 체계에 붙일 수 있습니다. 이 레포 README가 GPU·AI 워크로드를 계속 강조하는 것도 같은 이유라고 봅니다.
- **데이터를 클라우드로 못 옮기는 규제 업종.** 금융, 공공, 의료, 제조 현장이 해당합니다. 데이터는 그대로 두고 컨트롤 플레인만 AWS 관리로 넘기는 구성이 맞습니다.
- **이미 EKS를 쓰는 조직.** 클라우드와 온프레미스를 같은 API, IAM, 애드온, 운영 도구로 관리할 수 있어 도입 이유가 분명합니다.

## 걸림돌

- **vCPU 시간당 과금.** 온프레미스 하드웨어 비용은 그대로 들고 AWS 요금이 더해지는 구조입니다. vCPU가 많은 서버일수록 체감 비용이 커집니다(노드당 최대 32 vCPU까지만 과금). 그래서 고객 입장에서는 "Rancher나 OpenShift, 직접 구축한 Kubernetes보다 나은가"를 따지게 됩니다.
- **네트워크 협의가 무겁습니다.** 이 레포 문서 대부분이 네트워크 이야기라는 것 자체가 신호입니다. 아래 항목 하나하나가 네트워크팀·보안팀과 따로 합의해야 하는 일입니다.
  - Pod CIDR 라우팅(BGP)
  - 방화벽 매트릭스
  - VPN이나 DX 회선
  - MTU
  - 웹훅 도달성
- **지원 범위가 좁습니다.**
  - AWS가 지원하는 CNI는 Cilium뿐입니다.
  - Cilium 네트워킹 모드도 VXLAN만 공식 지원합니다.
  - EBS·EFS CSI를 쓸 수 없어 스토리지는 따로 마련해야 합니다.
  - 리전과의 연결이 끊기면 스케일이나 배포를 할 수 없습니다.
- **경쟁 제품이 있습니다.** EKS Anywhere(완전 로컬), Outposts(AWS 하드웨어), Azure Arc, Google Distributed Cloud 같은 선택지와 비교됩니다.

## 영업 관점 포인트

결국 영업에서 가장 중요한 것은 **네트워크팀 설득을 얼마나 쉽게 해 주느냐**라고 봅니다. 그런 점에서 이 레포의 [network-requirements-specification.md](network-requirements-specification.md)나 [container-network-collaboration.md](container-network-collaboration.md) 같은 문서가 실제 판매에 꽤 도움이 될 것입니다.
