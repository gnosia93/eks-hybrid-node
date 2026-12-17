# 15. 온프렘 hostNetwork Ingress – SNAT 방식에서 클라우드 → 온프렘 호출을 하나의 입구로 모으기

> ⚠️ **운영 복잡도로 인해 권장하지 않음 – 참고 자료입니다.** 권장 구성은 Pod CIDR 을 **BGP 로 라우팅**하는 방식입니다([03장](03-networking.md)). 부득이 SNAT 방식을 써야 한다면 최소한 다음과 같이 구성합니다.
>
> 1. 웹훅류 애드온(LBC, cert-manager, metrics-server)은 **EC2 노드**에 둡니다.
> 2. 온프렘 서버 2~3대에 **Ingress 를 hostNetwork 로** 띄우고, 앞에 Service 를 하나 둡니다.
> 3. 모니터링 수집기는 **온프렘에** 두고 AMP 로 밀어 보냅니다(`remote_write`).
> 4. CoreDNS 는 **클라우드·온프렘 양쪽에** 띄웁니다.
>
> 네트워크팀 요청은 "Ingress 서버 IP, TCP 443 인바운드 허용" 하나입니다. 이보다 우회가 늘어나면 BGP 로 전환하세요.

[14장](14-snat-masquerade-guide.md)의 우회 방법 ①을 자세히 다룹니다. SNAT(Node-level Masquerade) 방식에서는 클라우드가 온프렘 **Pod IP** 로 찾아갈 수 없습니다. 이 장은 **프록시형 Ingress 컨트롤러를 온프렘(하이브리드) 노드에 hostNetwork 로 설치**해서, 클라우드 → 온프렘 호출을 **노드 IP 위의 입구 하나**로 모으는 구성을 설명합니다.

## 15.1 왜 필요한가

### Ingress 는 서비스를 가리키지만, 트래픽은 Pod IP 로 간다

Ingress **리소스**는 "`/infer` 요청은 `inference` 서비스로" 같은 **규칙**입니다. 하지만 이 규칙을 실행하는 Ingress **컨트롤러**(nginx, Traefik, HAProxy, Envoy 계열 등)는 서비스의 **엔드포인트(Pod IP 목록)** 를 조회해서 **Pod IP 로 직접** 전달합니다. ClusterIP 나 NodePort 를 거치지 않습니다.

```
Ingress 리소스:   /infer → service "inference"
컨트롤러 실제 동작: inference 엔드포인트 조회 → [10.244.1.5:8080, 10.244.2.8:8080] → Pod IP 로 직접 전달
```

- 서비스를 `type: NodePort` 로 만들어도 컨트롤러는 엔드포인트(Pod IP)를 봅니다.
- "ClusterIP 로 보내기" 옵션이 있는 컨트롤러도, 컨트롤러가 있는 노드에서 ClusterIP 가 다시 Pod IP 로 DNAT 됩니다.

### Ingress 컨트롤러의 두 종류

| 종류 | 예시 | 트래픽을 직접 받나 | 어디서 동작 |
|---|---|---|---|
| **프록시형** | nginx, Traefik, HAProxy, Envoy Gateway | ✅ 컨트롤러 Pod 가 요청을 받아 백엔드로 전달 | 클러스터의 어떤 노드 위의 Pod |
| **클라우드 LB 생성형** | AWS Load Balancer Controller | ❌ ALB 를 만들고 설정만 함. 트래픽은 ALB 가 받음 | 트래픽 처리는 VPC 안의 ALB |

### 어디에 두어야 하나

Ingress 는 다음 **두 조건을 동시에** 만족하는 곳에 있어야 합니다.

1. 클라우드에서 **Ingress 로 찾아올 수 있어야** 함
2. Ingress 에서 **온프렘 백엔드 Pod IP 로 갈 수 있어야** 함

| 배치 | ① 클라우드 → Ingress | ② Ingress → 온프렘 Pod | 결과 |
|---|---|---|---|
| 프록시형을 **EC2 노드**에 | ✅ | ❌ VPC 에 온프렘 Pod 경로 없음 | ❌ |
| 프록시형을 **온프렘 노드에 일반 Pod** 로 | ❌ Ingress 도 Pod IP 를 받음 | ✅ | ❌ |
| 프록시형을 **온프렘 노드에 hostNetwork** 로 | ✅ 노드 IP | ✅ 온프렘 내부 통신 | ✅ |
| ALB IP 모드(LBC)로 온프렘 Pod 등록 | ✅ | ❌ ALB 도 VPC 안 | ❌ |
| ALB/NLB 대상 그룹에 **온프렘 노드IP:NodePort** 수동 등록 | ✅ | ✅ | ✅ (서비스마다 NodePort·대상 그룹 관리) |

> `hostNetwork: true` Pod 는 자기 네트워크 공간 없이 **노드의 네트워크를 그대로** 씁니다. Pod IP 가 따로 없고 **노드 IP 가 곧 Pod IP** 이므로, 노드에 직접 설치한 nginx 처럼 `노드IP:80/443` 에서 요청을 받습니다.

### hostNetwork Ingress = 온프렘 서버 IP 의 특정 포트

hostNetwork Ingress Pod 는 **온프렘 서버 IP 의 특정 포트**(예: `192.168.10.21:443`)에서 요청을 받습니다. 서버에 nginx 를 직접 설치해 443 을 연 것과 겉보기에는 같습니다.

| | hostNetwork Ingress | NodePort |
|---|---|---|
| 주소 | 서버IP:**원하는 포트** (80/443 그대로 가능) | 서버IP:**30000–32767 중 하나** |
| 어느 노드에서 열리나 | **Ingress Pod 가 떠 있는 노드에서만** | 클러스터의 **모든 노드**에서 열림 |
| 경로 | Pod 가 포트를 직접 받음 | kube-proxy/Cilium 이 받아서 Pod 로 다시 전달 |
| 서비스가 늘면 | 포트는 그대로(443 하나), Ingress 규칙만 추가 | 서비스마다 NodePort 가 하나씩 늘어남 |

그래서 네트워크팀에는 **"온프렘 Ingress 전용 서버 2~3대의 IP, TCP 443 하나만 VPC 에서 들어오게 열어 주세요"** 라고 요청하면 됩니다. 일반 웹서버를 열어 달라는 요청과 같은 형태라 협의가 쉽습니다.

같은 포트를 쓰므로 주의할 점도 있습니다.
- 그 서버에서 **다른 프로그램이 443 을 쓰고 있으면 충돌**합니다. 그래서 전용 노드를 권장합니다.
- 한 서버에 **같은 포트로 Ingress Pod 를 두 개 띄울 수 없습니다.** DaemonSet 으로 노드당 하나씩 띄우는 이유입니다.

## 15.2 아키텍처

```mermaid
flowchart LR
    subgraph AWS["AWS 리전 – VPC"]
        CP["EKS 컨트롤 플레인"]
        subgraph EC2N["EC2 노드"]
            CPOD["클라우드 Pod<br/>(API·전처리)"]
            WH["웹훅류 애드온<br/>(LBC, cert-manager,<br/>metrics-server)"]
        end
        NLB["내부 NLB (선택)<br/>대상: 온프렘 노드IP:443"]
    end

    subgraph NET["연결"]
        TGW["TGW + VPN / DX<br/>(노드 CIDR 만 라우팅)"]
    end

    subgraph ONP["온프렘 데이터센터 – 하이브리드 노드"]
        subgraph IGN["Ingress 전용 노드 2~3대 (label: role=ingress)"]
            IG1["Ingress 컨트롤러<br/>hostNetwork · DaemonSet<br/>192.168.10.21:443"]
            IG2["Ingress 컨트롤러<br/>hostNetwork · DaemonSet<br/>192.168.10.22:443"]
        end
        subgraph WRK["워커 노드 (일반 Pod)"]
            P1["inference Pod<br/>10.244.1.5"]
            P2["api Pod<br/>10.244.2.8"]
        end
    end

    CPOD -- "① onprem-ingress (ClusterIP)<br/>→ DNAT → 노드IP:443" --> TGW
    NLB -- "① 노드IP:443" --> TGW
    TGW --> IG1
    TGW --> IG2
    IG1 -- "② Host/Path 규칙<br/>→ Pod IP (온프렘 내부)" --> P1
    IG1 --> P2
    IG2 --> P1
    IG2 --> P2
    CP -. "웹훅 호출은 EC2 노드로" .-> WH
```

**요청 흐름**

```mermaid
sequenceDiagram
    participant C as 클라우드 Pod (EC2 노드)
    participant K as EC2 노드 kube-proxy/Cilium
    participant I as 온프렘 Ingress (hostNetwork, 192.168.10.21)
    participant P as inference Pod (10.244.1.5)

    C->>K: http://onprem-ingress/infer (ClusterIP 172.20.x.x)
    K->>I: DNAT → 192.168.10.21:443 (엔드포인트 = 노드 IP, 라우팅 OK)
    I->>P: Host/Path 규칙 → 10.244.1.5:8080 (온프렘 내부, VXLAN)
    P-->>I: 응답
    I-->>C: 응답 (목적지 = 클라우드 Pod IP, VPC 대역이라 라우팅 OK)
```

## 15.3 구성 방법

### ① Ingress 전용 노드 지정

모든 하이브리드 노드에 띄울 필요는 없습니다. 2~3대를 전용으로 지정하면 방화벽 범위가 좁아지고 포트 충돌 관리도 쉬워집니다.

```bash
kubectl label node <onprem-node-1> <onprem-node-2> role=ingress
```

### ② 프록시형 Ingress 컨트롤러를 hostNetwork DaemonSet 으로 배포

대부분의 Ingress 컨트롤러 Helm 차트에 **hostNetwork 옵션**과 **DaemonSet 배포 옵션**이 있습니다. 핵심 설정은 다음과 같습니다.

```yaml
kind: DaemonSet                                  # 지정 노드마다 하나씩
spec:
  template:
    spec:
      hostNetwork: true                          # 노드 네트워크 그대로 사용 → 노드IP:80/443
      dnsPolicy: ClusterFirstWithHostNet         # hostNetwork 에서도 클러스터 DNS 사용
      nodeSelector:
        eks.amazonaws.com/compute-type: hybrid   # 하이브리드 노드에만
        role: ingress                            # 전용 노드에만
```

### ③ 클라우드 Pod 용 ClusterIP Service

Ingress 컨트롤러 Pod 를 가리키는 Service 를 만들면, 엔드포인트가 **노드 IP** 가 되므로 클라우드 Pod 가 서비스 이름으로 호출할 수 있습니다. 여러 Ingress 노드로 자동 분산됩니다.

```yaml
apiVersion: v1
kind: Service
metadata: { name: onprem-ingress }
spec:
  selector: { app: onprem-ingress }    # Ingress 컨트롤러 Pod 레이블에 맞게
  ports:
  - { name: http,  port: 80,  targetPort: 80 }
  - { name: https, port: 443, targetPort: 443 }
```

클라우드 Pod 는 `http://onprem-ingress/infer` 처럼 호출하고, Host 헤더나 Path 로 어느 온프렘 서비스인지 구분합니다.

#### 서비스 이름은 무엇으로 리졸빙되나

DNS 가 돌려주는 것은 **ClusterIP** 이고, **최종 목적지가 온프렘 서버 IP** 입니다. 두 단계로 나뉩니다.

```
① DNS 리졸빙:  onprem-ingress.default.svc.cluster.local → 172.20.10.5 (ClusterIP, 가상 IP)
② 패킷 전송:   호출한 EC2 노드의 kube-proxy/Cilium 이
              172.20.10.5 → 192.168.10.21:443 또는 192.168.10.22:443 으로 DNAT
                            ↑ 엔드포인트 = hostNetwork Ingress Pod = 온프렘 서버 IP
```

- **일반 Pod** 라면 ②의 결과가 Pod IP(10.244.x.x)라서 실패합니다.
- **hostNetwork Pod** 라면 ②의 결과가 **온프렘 서버 IP** 라서 도달합니다.

#### (선택) headless Service – DNS 가 온프렘 서버 IP 를 바로 돌려주게 하기

Service 를 **headless**(`clusterIP: None`)로 만들면 DNS 가 엔드포인트 IP, 즉 **온프렘 서버 IP 목록**을 바로 돌려줍니다.

```yaml
apiVersion: v1
kind: Service
metadata: { name: onprem-ingress }
spec:
  clusterIP: None              # headless
  selector: { app: onprem-ingress }
  ports: [{ port: 443 }]
```

```
onprem-ingress.default.svc.cluster.local → 192.168.10.21, 192.168.10.22   (온프렘 서버 IP 그대로)
```

| | 일반 ClusterIP Service | headless Service |
|---|---|---|
| DNS 결과 | ClusterIP (가상 IP) | **온프렘 서버 IP 목록** |
| 분산 | 노드가 연결마다 분산 | 클라이언트가 DNS 결과 중 하나를 고름 (DNS 캐시에 따라 쏠릴 수 있음) |
| 장애 노드 제외 | 엔드포인트에서 빠지면 바로 반영 | DNS 캐시가 만료될 때까지 죽은 IP 로 갈 수 있음 |

보통은 **일반 ClusterIP Service 가 더 편합니다.** headless 는 실제로 어느 서버로 가는지 DNS 에서 바로 보이게 하고 싶을 때 씁니다.

### ④ (선택) 내부 NLB 를 앞에 두기

클러스터 밖(다른 VPC, 사내 시스템)에서도 부르거나 헬스체크 기반 장애 노드 제외가 필요하면 내부 NLB 를 둡니다.

- 대상 그룹 타입은 **IP**, 대상은 **온프렘 Ingress 노드IP:443** (인스턴스 타깃은 EC2 전용이라 불가)
- VPC 밖 IP 를 등록할 때는 가용 영역을 **all** 로 지정
- 서비스가 늘어도 대상 그룹은 **이것 하나**로 끝납니다. 서비스 추가는 Ingress 규칙만 추가하면 됩니다.
- IP 타깃은 기본적으로 클라이언트 IP 가 NLB IP 로 바뀝니다. 원본 IP 가 필요하면 Proxy Protocol v2 를 켜고 Ingress 컨트롤러에서도 받도록 설정합니다.

## 15.4 방화벽

| 출발지 | 목적지 | 포트 | 용도 |
|---|---|---|---|
| VPC CIDR (클라우드 Pod 를 쓰는 서브넷) | 온프렘 Ingress 노드 | TCP 80/443 | 클라우드 Pod → Ingress |
| NLB 서브넷 (사용 시) | 온프렘 Ingress 노드 | TCP 443 + 헬스체크 포트 | NLB 트래픽·헬스체크 |

Ingress 전용 노드만 열면 되므로 온프렘 전체 노드에 포트를 열 필요가 없습니다.

## 15.5 주의사항

- **포트 점유:** 노드의 80/443 을 직접 씁니다. 같은 포트를 쓰는 다른 프로그램이 노드에 있으면 충돌합니다. 노드당 하나만 뜰 수 있어 DaemonSet 으로 배포합니다.
- **보안:** 노드 네트워크를 그대로 쓰므로 일반 Pod 보다 격리 수준이 낮습니다. 신뢰할 수 있는 컨트롤러만 hostNetwork 로 띄우고, 전용 노드로 범위를 줄이세요.
- **고가용성:** 전용 노드를 2대 이상 두세요. ClusterIP Service 나 NLB 가 살아 있는 노드로 분산합니다.
- **웹훅은 별개:** Ingress 컨트롤러 자체의 Admission Webhook 이나 다른 애드온의 웹훅은 EKS 컨트롤 플레인이 **Pod IP 로** 호출합니다. 웹훅류는 **EC2 노드에서 실행**하는 것이 AWS 권장입니다. 컨트롤러가 웹훅을 쓰면 웹훅을 끄거나 EC2 쪽 배치를 검토하세요.
- **컨트롤러 선택:** 널리 쓰이던 **ingress-nginx 는 Kubernetes 프로젝트가 2026년 3월로 유지보수 종료를 발표**했습니다. 새로 고른다면 Traefik, HAProxy, Envoy Gateway 등 대안을 검토하세요(도입 시점에 프로젝트 상태 확인 권장).

## 15.6 언제 이 구성을 쓰나

| 상황 | 추천 |
|---|---|
| 클라우드 → 온프렘 호출이 1~2개 서비스, 노드 고정 | ALB/NLB → 노드IP:NodePort 수동 등록도 가능 ([14장](14-snat-masquerade-guide.md) 우회 ③) |
| 클라우드 → 온프렘 호출 서비스가 여러 개 | **이 장의 hostNetwork Ingress** – 입구 하나로 모으고 서비스는 규칙으로 추가 |
| 클라우드 ↔ 온프렘 Pod 간 호출이 많고 계속 늘어남 | Pod CIDR 을 **BGP 로 라우팅**하거나 VXLAN Gateway 로 전환 ([03장](03-networking.md)) |

**한 줄 요약:** 프록시형 Ingress 컨트롤러를 **EC2 가 아니라 온프렘 노드에, hostNetwork 로** 설치하면, 입구는 노드 IP(클라우드에서 도달 가능)에 두고 백엔드는 온프렘 내부 통신으로 처리할 수 있습니다. SNAT 방식을 유지하면서 클라우드 → 온프렘 호출을 **입구 하나로** 관리하는 방법입니다.
