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
