# Amazon VPC CNI 개요 및 핵심 기능 정리

**Amazon VPC CNI**는 Amazon EKS 클러스터에서 **파드(Pod)에 AWS VPC의 실제 IP 주소를 직접 할당하고 네트워크 통신을 구성해 주는 AWS 공식 컨테이너 네트워크 인터페이스(CNI) 플러그인**입니다.

일반적인 오픈소스 CNI(Calico, Flannel 등)가 가상 오버레이(VXLAN 등) 네트워크 대역을 만들어 캡슐화하는 것과 달리, 파드가 EC2 인스턴스와 동일한 VPC 서브넷의 일원이 되도록 만들어주는 것이 가장 큰 특징입니다.

---

## 1. 핵심 구성 요소 및 동작 원리
클러스터 내 모든 워커 노드에는 `aws-node`라는 데몬셋(DaemonSet) 파드가 배포되며, 내부적으로 두 가지 핵심 컴포넌트가 협력합니다.

* **`ipamd` (IP Address Manager Daemon):** EC2 워커 노드에 탄력적 네트워크 인터페이스(**ENI**)를 자동으로 연결하고, 미리 일정량의 여유 IP(**Warm Pool**)를 확보해 로컬에 캐싱해 둡니다. 덕분에 새 파드가 생성될 때 AWS API를 매번 기다리지 않고 즉시 IP를 할당할 수 있습니다.
* **CNI 바이너리 (`aws-cni`):** `kubelet`이 파드를 생성·삭제할 때 호출되어 파드 전용 네트워크 네임스페이스(Network Namespace)와 가상 이더넷 쌍(`veth`), 호스트 라우팅 테이블을 설정합니다.

---

## 2. 주요 기능 및 특징

### ① 오버레이 없는 네이티브 L3 라우팅 (고성능)
* 파드 IP와 노드 IP가 동일한 VPC 대역을 사용하므로, 패킷을 포장(캡슐화)하고 푸는 과정 없이 AWS VPC 네트워크(Nitro 시스템)를 통해 파드 간 직접 통신합니다.
* 기존 오버레이 방식 대비 패킷 헤더 오버헤드와 CPU 소모가 적어 네트워크 지연 시간(Latency)이 매우 낮습니다.

### ② AWS 인프라 및 보안 서비스와의 완벽한 통합
* **파드 단위 보안 그룹 (Security Groups for Pods):** EC2 단위뿐만 아니라 개별 파드마다 AWS 보안 그룹(Security Group)을 직접 적용하여 RDS, ElastiCache 같은 외부 AWS 리소스 접근을 세밀하게 통제할 수 있습니다.
* **VPC Flow Logs 및 모니터링:** 파드 IP가 실제 VPC IP이므로 AWS VPC Flow Logs나 네트워크 분석 도구에서 파드 단위의 트래픽 흐름을 그대로 추적할 수 있습니다.
* **AWS Load Balancer Controller 연동:** ALB/NLB가 워커 노드의 NodePort를 거치지 않고 파드 IP로 트래픽을 직접 꽂아주는 **IP 타겟 모드**를 지원합니다.

### ③ IP 확장 및 고갈 방지 기능
파드마다 VPC IP를 하나씩 소비하기 때문에 대규모 클러스터에서는 IP 부족 문제가 생길 수 있으며, 이를 해결하기 위한 기능들을 제공합니다.
* **Prefix Delegation (접두사 위임):** ENI에 IP를 하나씩 붙이는 대신 `/28` 단위의 IP 블록(16개 묶음)을 통째로 할당하여, 인스턴스당 띄울 수 있는 최대 파드 개수를 획기적으로 늘립니다.
* **Custom Networking (커스텀 네트워킹):** 노드용 서브넷과 파드용 보조 CIDR 서브넷을 분리하여, 파드가 별도의 넓은 IP 대역(예: `100.64.0.0/16`)을 쓰도록 구성할 수 있습니다.

![](https://github.com/gnosia93/eks-hybrid-node/blob/main/pod-networking/images/eks-ip-2.jpg)
![](https://github.com/gnosia93/eks-hybrid-node/blob/main/pod-networking/images/eks-ip.jpg)


### ④ 내장 eBPF 기반 네트워크 정책 (Network Policy)
* 과거에는 쿠버네티스 `NetworkPolicy`를 적용하려면 Calico 같은 별도 엔진을 설치해야 했으나, 최신 Amazon VPC CNI는 자체 **eBPF 엔진**을 내장하고 있어 추가 서드파티 도구 없이도 파드 간 트래픽을 고성능으로 제어할 수 있습니다.


![](https://github.com/gnosia93/eks-hybrid-node/blob/main/pod-networking/images/%20eBPF-Network-Policy.jpg)

---

## 3. 한눈에 보는 장점과 한계 (트레이드오프)

| 구분 | 내용 |
| :--- | :--- |
| **장점** | • EKS 생성 시 기본 설치되어 관리가 간편하고 **AWS 공식 기술 지원** 보장<br>• 캡슐화 오버헤드가 없는 네이티브 VPC 통신 속도<br>• 파드별 AWS 보안 그룹, ALB IP 타겟 모드 등 AWS 생태계와 100% 호환 |
| **한계** | • EC2 인스턴스 타입별 최대 ENI 및 IP 개수 제한에 영향을 받음<br>• 서브넷 설계를 잘못하면 대규모 오토스케일링 시 VPC IP 고갈 위험 존재<br>• 온프레미스나 타 클라우드(GCP, Azure) 환경에서는 사용 불가 (AWS 전용) |


## 파드 네트워킹 ##

1. 파드 IP끼리 직접 통신할 때(Pod A IP -> Pod B IP): iptables 체인을 전혀 거치지 않고 AWS VPC CNI의 네이티브 L3 라우팅과 Nitro 하드웨어를 타므로 병목이 없습니다.

2. 서비스 IP(ClusterIP)를 호출할 때:

* 새 연결을 맺을 때(첫 패킷 / SYN): iptables 체인을 위에서 아래로 O(N) 순차 탐색해서 목적지 파드 IP를 고르고 DNAT를 수행합니다.
	
* 이미 연결된 후(후속 패킷): 매 패킷마다 iptables 전체를 다시 뒤지지는 않고 커널의 Conntrack(연결 추적) 테이블을 보고 바로 통과합니다.
	
* 하지만 실무에서 병목이 터지는 이유: 현대 마이크로서비스(MSA)나 HTTP/1.1, gRPC 재연결, 헬스체크 환경에서는 초당 수만 건의 '신규 연결(첫 패킷)'이 끊임없이 발생하고, 오토스케일링 때마다 수만 줄의 규칙을 통째로 다시 쓰는 부하가 겹치기 때문입니다.

### '파드 간 직접 통신(Fast)' vs '서비스(ClusterIP) 첫 패킷(O(N) 병목)'의 차이 ###
 
![](https://github.com/gnosia93/eks-hybrid-node/blob/main/pod-networking/image_785b51.jpg)

![](https://github.com/gnosia93/eks-hybrid-node/blob/main/pod-networking/image_e7252191.jpg)

![](https://github.com/gnosia93/eks-hybrid-node/blob/main/pod-networking/image_485486ac.jpg)





