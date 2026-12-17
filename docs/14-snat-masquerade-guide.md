# 14. SNAT(Node-level Masquerade) 방식 – 되는 것, 안 되는 것, 우회 방법

> ⚠️ **운영 복잡도로 인해 권장하지 않음 – 참고 자료입니다.** 권장 구성은 Pod CIDR 을 **BGP 로 라우팅**하는 방식입니다([03장](03-networking.md)). 부득이 SNAT 방식을 써야 한다면 최소한 다음과 같이 구성합니다.
>
> 1. 웹훅류 애드온(LBC, cert-manager, metrics-server)은 **EC2 노드**에 둡니다.
> 2. 온프렘 서버 2~3대에 **Ingress 를 hostNetwork 로** 띄우고, 앞에 Service 를 하나 둡니다.
> 3. 모니터링 수집기는 **온프렘에** 두고 AMP 로 밀어 보냅니다(`remote_write`).
> 4. CoreDNS 는 **클라우드·온프렘 양쪽에** 띄웁니다.
>
> 네트워크팀 요청은 "Ingress 서버 IP, TCP 443 인바운드 허용" 하나입니다. 이보다 우회가 늘어나면 BGP 로 전환하세요.

README 의 **3. Node-level Masquerade** 방식은 사내 라우터에 Pod CIDR 을 등록하지 않고, 온프레미스 Pod 가 밖으로 나갈 때 노드 IP 로 SNAT 하는 방식입니다. Cilium 기본값이라 **가장 쉽게 시작**할 수 있지만, 몇 가지 기능이 막힙니다. 이 장은 무엇이 왜 안 되는지, 어떻게 우회하는지 정리합니다.

> 실습: [Lab 09-4 – 라우팅 안 함](../workshop/labs/09-4-no-routing.md) · Ingress 선택지: [10장](10-onprem-ingress.md) · 라우팅 방식 비교: [03장](03-networking.md)

## 14.1 핵심 원리 – "누가 먼저 연결을 시작하나"

SNAT 방식에서 클라우드(VPC)는 **온프레미스 노드 IP 로 가는 길만** 알고, **온프레미스 Pod IP 로 가는 길은 모릅니다.**

| 연결 시작 방향 | 결과 | 이유 |
|---|---|---|
| **온프렘 → 클라우드/외부 (아웃바운드)** | ✅ | 출발지가 노드 IP 로 SNAT 되고, 응답은 노드 IP 로 돌아옴 |
| **클라우드 → 온프렘 Pod IP (인바운드)** | ❌ | 목적지가 Pod IP 인데 VPC/TGW 라우팅 테이블에 경로가 없음 |
| **클라우드 → 온프렘 노드 IP** | ✅ | 노드 IP 는 라우팅됨 (NodePort, hostNetwork 등) |

아래의 "안 되는 것"은 모두 **클라우드 쪽이 온프렘 Pod IP 로 먼저 찾아가야 하는 경우**입니다.

| 되는 것 (온프렘이 먼저 연결) | 안 되는 것 (클라우드가 Pod IP 로 찾아감) |
|---|---|
| S3·RDS·ECR 접근, 학습 데이터 다운로드 | 웹훅 / APIService (metrics-server 등) |
| AMP `remote_write`, CloudWatch·Fluent Bit 로그 전송 | 클라우드 Pod → 온프렘 Service (ClusterIP / 클러스터 DNS) |
| `kubectl logs/exec/port-forward` (노드 IP 경로) | ALB/NLB IP 타깃으로 온프렘 Pod 직접 등록 |
| 온프렘 Pod → 클라우드 Pod (ClusterIP 포함) | 클라우드 쪽 Prometheus/AMP 수집기의 scrape |

## 14.2 웹훅 / APIService

`kubectl apply` 시 EKS API 서버(AWS)가 웹훅 Pod 에 "이 리소스를 받아도 되나요?"를 묻습니다. 이때 API 서버는 Service 의 엔드포인트, 즉 **Pod IP 로 직접** 찾아갑니다. NodePort 를 타지 않습니다.

```
EKS API 서버 (AWS) ──"10.244.1.5:443 로 가자"──▶ ✗ 경로 없음 → kubectl apply 실패
```

- 대상: cert-manager, AWS Load Balancer Controller, metrics-server, 각종 Admission Webhook 등
- **AWS 권장 해결:** 웹훅을 쓰는 애드온은 **클라우드(EC2) 노드에서 실행**합니다. 그래서 SNAT 방식에서는 EC2 노드가 사실상 필요합니다.

## 14.3 ClusterIP / 클러스터 DNS

### 왜 안 되나

ClusterIP 는 가상 IP 이고, **호출한 쪽 노드에서** 실제 Pod IP 로 바뀝니다.

```
① 클라우드 Pod: my-svc.default.svc.cluster.local 호출
② CoreDNS 응답: 172.20.10.5 (ClusterIP)
③ 호출한 EC2 노드의 kube-proxy/Cilium 이 172.20.10.5 → 10.244.1.5 (온프렘 Pod IP) 로 DNAT
④ VPC 로 나간 패킷의 목적지 10.244.1.5 → 경로 없음 → ✗ 드롭
```

③에서 고르는 목적지는 **노드IP:NodePort 가 아니라 Pod IP** 입니다.

### 서비스 타입이 아니라 "어떤 주소로 부르느냐"의 문제

`type: NodePort` 서비스를 만들어도 **ClusterIP 는 자동으로 같이 생기고**, 서비스 DNS 이름은 그 ClusterIP 를 가리킵니다.

| 클라우드 Pod 에서 호출 | 결과 |
|---|---|
| `inference-svc` (DNS 이름) | ❌ NodePort 타입이어도 ClusterIP → Pod IP 로 DNAT 되어 실패 |
| `172.20.10.5` (ClusterIP) | ❌ |
| `온프렘노드IP:30080` (NodePort) | ✅ |
| 내부 NLB (온프렘 노드IP:30080 을 IP 타깃으로 등록) | ✅ |

> NLB/ALB 에 하이브리드 노드를 붙일 때는 **IP 타깃**만 가능합니다. 인스턴스 타깃은 EC2 인스턴스 ID 가 필요하므로 쓸 수 없습니다.

### 백엔드가 섞이면 "가끔" 실패

```
my-svc 백엔드: [EC2 Pod 10.0.3.7] [온프렘 Pod 10.244.1.5] [온프렘 Pod 10.244.2.8]
클라우드 Pod → my-svc : 1/3 성공, 2/3 타임아웃
```

완전히 막히지 않고 **간헐적으로 실패**하므로 원인 찾기가 어렵습니다. **CoreDNS 도 같은 문제**를 겪습니다. CoreDNS Pod 가 온프렘에만 있으면 클라우드 Pod 의 DNS 질의 일부가 실패해 "가끔 DNS 가 안 풀리는" 증상이 생깁니다.

### 반대 방향은 동작

온프렘 Pod → 클라우드 Pod (ClusterIP 포함)는 됩니다. 목적지가 VPC 안의 Pod IP 라 경로가 있고, 출발지는 노드 IP 로 SNAT 되어 응답도 돌아옵니다.

## 14.4 Prometheus scrape

Prometheus 는 **수집기가 대상을 찾아가는(Pull) 방식**입니다. Kubernetes API 로 대상 Pod IP 를 찾은 뒤 `http://<Pod IP>:<port>/metrics` 를 주기적으로 가져갑니다.

| 방식 | 누가 연결을 시작하나 | SNAT 환경 |
|---|---|---|
| **Pull** (Prometheus scrape) | 수집기 → Pod IP | ❌ 수집기가 클라우드에 있으면 실패 |
| **Push** (`remote_write`, CloudWatch Agent, Fluent Bit) | 에이전트 → AWS 엔드포인트 | ✅ |

| 수집기 위치 | 온프렘 Pod 수집 |
|---|---|
| AMP 관리형 수집기 (VPC 안에서 동작) | ❌ (AWS 문서: Pod 가 라우팅되지 않으면 접근 불가) |
| EC2 노드의 Prometheus | ❌ |
| **하이브리드 노드의 Prometheus Agent / ADOT / Grafana Alloy** | ✅ |

**해결:** 수집기를 온프렘에 두고, 결과만 AMP 로 밀어 보냅니다.

```
[온프렘] Prometheus Agent / ADOT / Alloy (하이브리드 노드에 배포)
           ① 온프렘 Pod 들을 로컬에서 scrape (온프렘끼리는 Pod IP 통신 가능)
           ② remote_write (HTTPS 443, 아웃바운드)
              ▼
[AWS]    Amazon Managed Prometheus → Grafana
```

`node-exporter`(보통 hostNetwork)와 kubelet/cAdvisor 메트릭은 노드 IP 경로를 쓰므로 원래 문제가 없습니다.

## 14.5 우회 방법

핵심은 **ClusterIP 가 DNAT 할 목적지를 Pod IP 대신 노드 IP 로 만드는 것**입니다.

### ① hostNetwork 프록시 / Ingress (가장 추천)

> 아키텍처와 구성 방법은 [15장 – 온프렘 hostNetwork Ingress](15-onprem-hostnetwork-ingress.md) 에 자세히 정리했습니다.

`hostNetwork: true` Pod 는 **Pod IP = 노드 IP** 이므로, 서비스 엔드포인트가 노드 IP 가 되어 클라우드에서 도달할 수 있습니다.

```
클라우드 Pod → onprem-gw (ClusterIP) → DNAT → 192.168.10.21:8080 (노드 IP, 라우팅 OK)
           → hostNetwork 프록시 → 온프렘 내부의 실제 Pod 로 전달
```

```yaml
apiVersion: apps/v1
kind: DaemonSet
metadata: { name: onprem-gw }
spec:
  selector: { matchLabels: { app: onprem-gw } }
  template:
    metadata: { labels: { app: onprem-gw } }
    spec:
      hostNetwork: true
      dnsPolicy: ClusterFirstWithHostNet
      nodeSelector: { eks.amazonaws.com/compute-type: hybrid }
      containers:
      - name: proxy
        image: nginx   # 또는 envoy / ingress-nginx
        ports: [{ containerPort: 8080 }]
---
apiVersion: v1
kind: Service
metadata: { name: onprem-gw }
spec:
  selector: { app: onprem-gw }
  ports: [{ port: 80, targetPort: 8080 }]
```

- **장점:** 서비스 이름 그대로 호출 가능하고, NLB 가 필요 없으며, 노드가 추가·교체되어도 DaemonSet 이 따라갑니다.
- **주의:** 노드 포트 직접 점유(충돌 주의), 방화벽에서 VPC → 온프렘 노드 해당 포트 허용, 노드 네트워크를 쓰므로 보안 검토 필요.
- **응용:** ingress-nginx 를 hostNetwork DaemonSet 으로 띄우면 여러 온프렘 서비스를 Host/Path 규칙으로 한 곳에 모을 수 있습니다.

### ② 셀렉터 없는 Service + 수동 EndpointSlice

서비스 엔드포인트를 **노드IP:NodePort** 로 직접 지정합니다.

```yaml
apiVersion: v1
kind: Service
metadata: { name: inference }      # selector 없음
spec:
  ports: [{ port: 80 }]
---
apiVersion: discovery.k8s.io/v1
kind: EndpointSlice
metadata:
  name: inference-onprem
  labels: { kubernetes.io/service-name: inference }
addressType: IPv4
ports: [{ port: 30080 }]           # 실제 서비스의 NodePort
endpoints:
- addresses: ["192.168.10.21"]     # 온프렘 노드 IP
- addresses: ["192.168.10.22"]
```

- **장점:** 프록시를 따로 띄울 필요가 없습니다.
- **단점:** 노드 목록을 직접 관리해야 하고(스크립트·컨트롤러로 자동화 권장), 죽은 노드를 자동으로 빼 주지 않습니다.

### ③ ExternalName → 내부 NLB

```yaml
apiVersion: v1
kind: Service
metadata: { name: inference-svc }
spec:
  type: ExternalName
  externalName: internal-nlb-xxxx.elb.ap-northeast-2.amazonaws.com
```

내부 NLB 의 대상 그룹에 **온프렘 노드IP:NodePort 를 IP 타깃**으로 등록합니다. 헬스체크·장애 노드 제외를 NLB 가 해 주지만, NLB 비용과 대상 등록 관리가 필요합니다.

### ④ CoreDNS 배치

CoreDNS 를 **클라우드 노드와 하이브리드 노드 양쪽에** 두고, `kube-dns` Service 에 `trafficDistribution: PreferClose`(또는 Topology Aware Routing)를 설정해 가까운 CoreDNS 를 쓰게 합니다([03장](03-networking.md) 참고). PreferClose 는 같은 존을 **우선**할 뿐 강제하지 않으므로 노드의 topology(zone) 레이블도 확인하세요.

### ⑤ 클라우드에서 호출하는 서비스의 백엔드를 EC2 에 고정

nodeAffinity 로 해당 서비스 Pod 를 EC2 노드에만 배치하면 혼합 백엔드로 인한 간헐 실패를 피할 수 있습니다.

### 참고: 웹훅의 hostNetwork 우회

웹훅 Pod 를 **hostNetwork 로 온프렘에** 띄우면 API 서버가 노드 IP 로 찾아오므로 도달할 수 있습니다. EKS 에서 커스텀 CNI 를 쓸 때 실무에서 쓰는 방법이지만 **AWS 공식 문서의 권장 방식은 아닙니다.** 쓰려면 클러스터 ENI 서브넷 → 온프렘 노드 해당 포트 인바운드를 열고, 10250(kubelet) 등과 포트가 겹치지 않게 하세요.

### 우회 방법 비교

| 방법 | 서비스 이름 유지 | 노드 변경 자동 추적 | 추가 비용·관리 | 추천 상황 |
|---|---|---|---|---|
| ① hostNetwork 프록시/Ingress | ✅ | ✅ (DaemonSet) | 포트·보안 관리 | **가장 추천**, 서비스가 여러 개일 때 |
| ② 셀렉터 없는 Service + EndpointSlice | ✅ | ❌ (수동) | 노드 목록 관리 | 서비스 1~2개, 노드 고정 환경 |
| ③ ExternalName + 내부 NLB | ✅ | ✅ (헬스체크) | NLB 비용 | 운영 안정성 우선 |

## 14.6 언제 SNAT 로 충분하고, 언제 바꿔야 하나

| 상황 | 추천 |
|---|---|
| PoC, 또는 온프렘 → S3/RDS 처럼 **나가는 트래픽 위주** (GPU 학습 데이터 다운로드 등) | **SNAT 로 충분** |
| 클라우드 → 온프렘 호출이 **몇 개 서비스뿐** | **SNAT + 우회 ①(hostNetwork Ingress)**. 웹훅류는 EC2 노드에 배치 |
| 클라우드 ↔ 온프렘 Pod 간 호출이 많거나 서비스가 계속 늘어남 | 우회 관리 부담이 커지므로 **BGP(Direct Routing) 또는 VXLAN Gateway** 로 전환 ([03장](03-networking.md), [Lab 09](../workshop/labs/09-routing-modes.md)) |

> 💡 **판단 기준 – 우회가 몇 개일 때는 SNAT, 그 이상이면 BGP**
>
> 우회 방법이 있으니 기술적으로 막힌 것은 아닙니다. 다만 우회 하나하나가 노드 IP·포트·방화벽·대상 그룹 같은 **관리 항목**을 늘립니다. 그리고 하나라도 빠뜨리면 완전히 끊기는 대신 **간헐적 실패**로 나타나 원인 찾기가 어렵습니다.
>
> - **우회가 몇 개(서비스 1~3개 수준)일 때:** SNAT + 우회로 충분히 운영할 수 있습니다.
> - **우회가 계속 늘어나는 시점:** 관리 부담이 라우팅 협의 비용을 넘어서므로 **BGP(Direct Routing)로 전환**하는 편이 전체적으로 더 단순합니다. 네트워크팀이 BGP 피어링을 허용하지 않는다면 VXLAN Gateway 가 대안입니다.
>
> 웹훅류는 우회 개수와 관계없이 **EC2 노드에서 실행**하는 것이 AWS 권장입니다.

**한 줄 요약:** SNAT 방식에서는 **온프렘이 먼저 연결하면 되고, 클라우드가 Pod IP 로 찾아가면 안 됩니다.** 웹훅·ClusterIP·ALB IP 타깃·Prometheus scrape 가 막히는 이유는 모두 같으며, 우회의 핵심은 목적지를 **노드 IP** 로 만들거나 수집·호출 주체를 **온프렘 안으로** 옮기는 것입니다.
