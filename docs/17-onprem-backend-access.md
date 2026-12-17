# 17. 하이브리드 노드에서 온프렘 자원 접근 – DB · SAN/NAS · 오브젝트 스토리지 · 사내 웹서버

하이브리드 노드를 쓰는 가장 흔한 이유는 **데이터와 가까운 곳에서 실행**하는 것입니다. 이 장은 하이브리드 노드의 Pod 가 온프렘 DB, 스토리지, 사내 서비스에 접근할 때 고려할 점을 정리합니다.

이 장의 핵심은 두 가지입니다.

- 온프렘 쪽(방화벽, DB ACL, NFS export)에서 보이는 **출발지 IP** 가 무엇인지
- 그 접속을 **누가** 만드는지 (Pod 인가, 노드 커널인가)

> 📌 요약
> 1. **기본값에서는 온프렘이 보는 출발지가 "노드 IP" 입니다.** AWS 문서에 따르면 Cilium 은 기본적으로 클러스터 밖으로 나가는 Pod 트래픽을 노드 IP 로 마스커레이드합니다. 그래서 DB 나 방화벽 ACL 은 **하이브리드 노드 대역** 기준으로 엽니다.
> 2. **스토리지 마운트(NFS/iSCSI/FC)는 Pod 가 아니라 노드(kubelet + CSI)가 합니다.** 마스커레이드 설정과 관계없이 항상 **노드 IP** 에서 출발합니다. 노드 OS 에 패키지와 설정이 필요합니다.
> 3. **오브젝트 스토리지, DB, 웹서버는 Pod 가 직접 접속**합니다. 사내 CA 신뢰, 프록시 예외, DNS 를 컨테이너 단위로 챙겨야 합니다.
> 4. **방화벽·DB 접근제어**는 노드(또는 Pod) **대역**으로 한 번 등록하는 것이 기본입니다. 출발지를 IP 하나로 좁혀야 하면 **고정 egress 프록시**나 **전용 노드 풀**을 씁니다(17.3). 앱별로 출발지 IP 를 구분해야 하면 다음 중에서 고릅니다. **(a) 전용 노드 풀**(taint/label), **(b) BGP 로 Pod CIDR 라우팅 + 마스커레이드 해제**, **(c) Egress Gateway**. (c)는 AWS 지원 범위 밖입니다.
> 5. **온프렘 → 온프렘 트래픽은 AWS 를 거치지 않습니다.** VPN/DX 가 끊겨도 이미 실행 중인 Pod 의 DB·스토리지 접근은 계속됩니다. 단, DNS 와 자격증명이 AWS 에 묶여 있지 않아야 합니다.

---

## 17.1 아키텍처

```mermaid
flowchart LR
    subgraph AWS["AWS Region"]
        CP["EKS Control Plane"]
        SM["Secrets Manager<br/>(선택)"]
    end

    subgraph ONPREM["온프레미스 데이터센터"]
        subgraph HN["Hybrid Node (노드 IP 10.80.1.11)"]
            POD["App Pod<br/>(Pod IP 10.85.x.x)"]
            KUBELET["kubelet + CSI node plugin<br/>open-iscsi / multipathd / nfs-utils"]
            CIL["Cilium<br/>(기본: 노드 IP 로 마스커레이드)"]
        end

        FW["사내 방화벽 / L3 스위치"]
        DB[("DB<br/>Oracle / PostgreSQL / MySQL")]
        WEB["사내 웹서버 / API<br/>(사내 CA 인증서)"]
        OBJ["오브젝트 스토리지<br/>(MinIO / Ceph RGW / StorageGRID)"]
        NAS["NAS (NFS/SMB)"]
        SAN["SAN (iSCSI / FC)"]
        DNS["사내 DNS"]
        PROXY["사내 HTTP 프록시<br/>(인터넷 출구)"]
    end

    POD -- "TCP 5432/1521/3306" --> CIL
    POD -- "HTTPS" --> CIL
    CIL -- "출발지 = 노드 IP<br/>(BGP+마스커레이드 해제 시 Pod IP)" --> FW
    FW --> DB
    FW --> WEB
    FW --> OBJ

    KUBELET -- "NFS 2049<br/>출발지 = 항상 노드 IP" --> NAS
    KUBELET -- "iSCSI 3260 / FC HBA<br/>(스토리지 전용 NIC·VLAN 권장)" --> SAN

    POD -. "이름 해석" .-> DNS
    POD -. "인터넷만 (NO_PROXY 로 사내 제외)" .-> PROXY

    CP <-. "VPN/DX: 제어 트래픽만" .-> HN
    POD -. "자격증명 (선택)" .-> SM
```

- 데이터 경로(실선)는 **온프렘 안에서 끝납니다**. AWS 데이터 전송 요금이 없고, VPN/DX 대역폭과도 관계없습니다.
- 점선은 AWS 나 사내 공용 서비스에 기대는 부분입니다. VPN/DX 단절 시 영향을 받을 수 있는 지점입니다(17.9).

---

## 17.2 출발지 IP – 온프렘이 보는 주소

| 접속 주체 | 기본값 (VXLAN + 마스커레이드) | BGP 로 Pod CIDR 라우팅 + 마스커레이드 해제 |
|---|---|---|
| Pod → DB / 웹 / 오브젝트 스토리지 | **노드 IP** | **Pod IP** |
| 노드(kubelet/CSI) → NFS / iSCSI | **노드 IP** | **노드 IP** (변함없음) |
| hostNetwork Pod | 노드 IP | 노드 IP |
| **클라우드 노드 Pod**(VPC CNI) → 온프렘 | **클라우드 노드 IP**(VPC CNI 의 외부 SNAT 기본값) | 클라우드 노드 IP (Cilium 설정과 무관) |

> 🔬 실측(17.13): Pod CIDR 을 정적 라우트로 라우팅해 둔 상태에서도 Cilium 기본값(`Masquerading: IPTables`)에서는 온프렘 서버가 **노드 IP** 를 봤습니다. **라우팅만으로는 출발지가 바뀌지 않습니다.** Pod IP 로 보이게 하려면 마스커레이드를 명시적으로 꺼야 합니다(`enableIPv4Masquerade=false` 또는 `ipv4NativeRoutingCIDR`/ip-masq-agent 로 온프렘 대역 제외). 클라우드 Pod 가 온프렘 자원을 쓰면 방화벽에 **EKS 노드 서브넷**도 등록해야 합니다.

방화벽과 ACL 을 설계할 때의 의미는 다음과 같습니다.

- **노드 IP 기준**(기본값): ACL 은 "하이브리드 노드 서브넷 → DB:5432" 로 단순해집니다. 대신 **같은 노드의 모든 Pod 가 같은 주소**로 보이므로, DB 쪽에서는 어느 앱이 접속했는지 구분할 수 없습니다. 감사 로그에도 노드 IP 만 남습니다.
- **Pod IP 기준**(BGP): Pod IP 는 재시작할 때마다 바뀝니다. 그래서 ACL 은 개별 IP 가 아니라 **Pod CIDR 대역**으로 열게 되고, 결과적으로 노드 IP 기준보다 세밀해지지 않습니다. 앱 단위 구분은 IP 가 아니라 **DB 계정 / 인증서 / NetworkPolicy** 로 해야 합니다.

### 앱별로 출발지를 구분해야 할 때

| 방법 | 방식 | 장단점 |
|---|---|---|
| **(a) 전용 노드 풀** | DB 접근 앱만 특정 하이브리드 노드(taint + nodeSelector)에 배치하고, 방화벽은 그 노드 IP 만 허용 | AWS 지원 범위 안이고 가장 단순합니다. 노드 활용률이 떨어집니다 |
| **(b) 앱별 Pod CIDR** | BGP 로 라우팅하고, Cilium IPAM 풀이나 노드별 CIDR 을 앱 단위로 나눔 | 설계와 운영이 복잡합니다. ([11장](11-cilium-deep-dive.md)) |
| **(c) Cilium Egress Gateway** | 특정 Pod 의 외부행 트래픽을 지정 게이트웨이 노드·고정 IP 로 내보냄 | 원하는 동작에 가장 가깝습니다. 하지만 **AWS Cilium 지원 범위 밖**이고, BPF 마스커레이드·KPR 같은 전제 조건이 있습니다 |

> 권장 순서: **DB 계정·TLS 로 앱을 구분**하고, 네트워크는 **노드 대역 단위**로 엽니다. 규제 때문에 IP 단위 구분이 꼭 필요하면 (a) 를 씁니다.

---

## 17.3 방화벽 통과 – 네트워크 방화벽 · DB 접근제어 · SSL 검사

온프렘 DB 앞에는 보통 **네트워크 방화벽**(존 간 방화벽, DB 존 방화벽)이 있습니다. 여기에 **DB 접근제어 솔루션**(게이트웨이/프록시형 또는 에이전트형)이 추가로 붙는 경우가 많고, 웹 구간에는 **IPS나 SSL 검사 장비**가 있을 수 있습니다. 모두 **"출발지 IP 가 고정된 서버"** 를 전제로 설계된 장비입니다. 반면 쿠버네티스는 Pod 가 어느 노드에서 어떤 IP 로 뜰지 정해져 있지 않습니다. 그래서 아래 원칙으로 맞춥니다.

### 원칙 1. 정책은 "IP 하나"가 아니라 "대역"으로 등록

| 출발지 모드 | 방화벽에 등록할 것 | 등록 시점 |
|---|---|---|
| 기본(마스커레이드, 출발지 = 노드 IP) | **하이브리드 노드 전용 서브넷**(예: `10.80.1.0/24`) | 클러스터 구축 때 **한 번** |
| BGP + 마스커레이드 해제(출발지 = Pod IP) | **Pod CIDR**(`remotePodNetworks` 와 같은 값) | 클러스터 구축 때 한 번 |
| 전용 노드 풀 / 고정 egress | 해당 노드 IP 또는 egress IP 만 | 노드 풀 구성 때 |

- 노드를 추가하거나 교체할 때마다 방화벽 신청을 하면 운영이 멈춥니다. 그래서 **하이브리드 노드에 전용 서브넷(또는 IP 범위)을 미리 예약**하고 대역으로 한 번만 등록하는 것이 핵심입니다. 노드 IP 를 개별 등록해야 하는 조직이라면 노드 생성 자동화(Ansible/Terraform)에 **방화벽 정책 API 호출**을 넣으세요.
- 대역 등록이 보안 정책상 너무 넓다면 다음 원칙 2 로 갑니다.

### 원칙 2. 대역이 너무 넓다면 출발지를 좁히는 계층을 둔다

```mermaid
flowchart LR
    subgraph K8S["하이브리드 노드들 (10.80.1.0/24)"]
        P1["App A Pod"]
        P2["App B Pod"]
        P3["App C Pod"]
    end

    subgraph OPT1["① 전용 노드 풀"]
        DN["DB 접근 전용 노드<br/>10.80.1.50~52<br/>(taint: db-access)"]
    end

    subgraph OPT2["② 고정 Egress 프록시 (클러스터 밖 VM)"]
        PX["PgBouncer / HAProxy / CMAN<br/>10.80.9.10 (VIP)"]
    end

    FW{{"DB 존 방화벽<br/>허용: 10.80.1.50-52, 10.80.9.10 → 5432"}}
    DBA["DB 접근제어 게이트웨이<br/>(선택)"]
    DB[("DB")]

    P1 --> DN
    P2 --> PX
    DN --> FW
    PX --> FW
    P3 -. "차단 (대역 미허용)" .-> FW
    FW --> DBA --> DB
```

| 방법 | 방화벽에 보이는 출발지 | 장점 | 단점 |
|---|---|---|---|
| **① 전용 노드 풀** | 전용 노드 2~3대 IP | AWS 지원 범위 안이고 설정이 쉬움 | 노드 활용률 저하. 노드를 교체하면 정책도 바꿔야 함 |
| **② 고정 egress 프록시**(클러스터 밖 VM 이나 hostNetwork Pod) | 프록시 VIP 하나 | 방화벽 정책이 **IP 한 개**로 고정됩니다. 커넥션 풀링 효과도 있음 | 프록시 이중화와 운영이 필요. 프로토콜별 프록시(PgBouncer, ProxySQL, Oracle CMAN, HAProxy TCP) 준비 |
| ③ Cilium Egress Gateway | 게이트웨이 노드의 고정 IP | 앱 코드·접속 문자열 변경 없음 | **AWS 지원 범위 밖** |

> 권장: 방화벽 정책이 대역 단위로 허용되면 **원칙 1 만으로 충분**합니다. "서버 IP 단위로만 허용" 같은 규정이 있으면 **② 고정 egress 프록시**가 가장 깔끔합니다.

### 원칙 3. Stateful 방화벽의 동작을 이해한다

| 이슈 | 증상 | 대응 |
|---|---|---|
| **세션 idle timeout** | 한동안 쓰지 않은 커넥션 풀의 연결이 방화벽에서 조용히 삭제됩니다. 다음 쿼리가 수십 초 멈췄다가 `connection reset` 이나 timeout 으로 실패 | 풀의 `keepalive` / `idleTimeout` / `maxLifetime` 을 **방화벽 timeout 보다 짧게**. 또는 OS TCP keepalive(`net.ipv4.tcp_keepalive_time`)를 줄이고 앱에서 `SO_KEEPALIVE` 사용 |
| **출발지별 세션 수 제한** | 마스커레이드 때문에 노드 하나의 모든 Pod 가 **같은 IP** 로 나갑니다. 방화벽의 "출발지 IP 당 최대 세션/초당 신규 세션" 제한에 걸려 일부 접속이 거부됨 | 방화벽팀에 노드 대역의 제한값 상향을 요청. 커넥션 풀이나 프록시로 세션 수 줄이기 |
| **SNAT 포트 고갈** | 같은 목적지(DB IP:5432)로 가는 연결이 노드 IP 하나의 포트 범위를 다 쓰면 신규 연결 실패. 짧은 연결을 많이 만드는 앱에서 발생 | 커넥션 재사용(풀). 노드당 Pod 밀도 조정 |
| **비대칭 라우팅** (Pod IP 모드) | 나가는 길과 돌아오는 길이 서로 다른 방화벽을 지나면 SYN-ACK 가 드롭됩니다. BGP 로 여러 노드가 Pod CIDR 을 광고할 때 발생하기 쉬움 | Pod CIDR 의 복귀 경로가 **같은 방화벽을 지나는지** 네트워크팀과 확인. 방화벽 존 경계를 노드 서브넷 기준으로 설계 |
| **방화벽에서 NAT** | 방화벽이 출발지를 다시 바꾸면 DB 접근제어나 감사 로그에는 방화벽 IP 만 남음 | DB 존 앞에서는 NAT 를 하지 않도록 합의 |

### 원칙 4. DB 접근제어 솔루션 – "누가" 접속했는지를 IP 가 아닌 다른 값으로

DB 접근제어 솔루션은 보통 **출발지 IP + DB 계정 + 클라이언트 프로그램명(또는 호스트명)** 조합으로 정책을 겁니다. 컨테이너 환경에서는 다음과 같이 바뀝니다.

| 식별 요소 | VM 환경 | 쿠버네티스(하이브리드 노드) | 대응 |
|---|---|---|---|
| 출발지 IP | WAS 서버 IP (고정) | 노드 IP(공유) 또는 Pod IP(가변) | 노드 대역 / 전용 노드 풀 / egress 프록시 IP 를 "WAS 서버"로 등록 |
| 클라이언트 호스트명 | 서버 hostname (고정) | **Pod 이름**(재배포 때마다 바뀜, `orders-7d9f…`) | 호스트명 조건을 빼거나 **접두사 패턴**으로 등록 |
| 프로그램명 | `JDBC Thin Client` 등 | 같음 | 그대로 사용 가능 |
| DB 계정 | 앱별 계정 | 같음 | **앱마다 전용 DB 계정**을 쓰는 것이 가장 확실한 구분 수단 |

- **게이트웨이(프록시)형** 접근제어라면 앱은 DB 가 아니라 **게이트웨이 IP:포트**로 접속합니다. 접속 문자열이 바뀌므로 17.4 의 Service/EndpointSlice 로 이름을 추상화해 두면 전환이 쉽습니다.
- **에이전트/스니핑형**이라면 DB 서버 쪽에서 동작하므로 클러스터 쪽 변경은 없습니다. 다만 출발지가 노드 IP 로 보인다는 점을 감사 담당자와 합의해야 합니다.
- 제품마다 동작이 다르므로 PoC 단계에서 **"Pod 재배포 후에도 정책이 유지되는지"**, **"감사 로그에 무엇이 남는지"** 를 반드시 확인하세요.

### 원칙 5. SSL 검사(IPS / SSL 복호화) 장비가 있는 경우

사내 웹서버나 인터넷으로 가는 HTTPS 를 방화벽이 **복호화한 뒤 재서명**하면, Pod 는 방화벽이 발급한 인증서를 받습니다. 이때 다음 중 하나를 선택합니다.

- **방화벽 CA 를 컨테이너 신뢰 번들에 추가**합니다(17.8 의 trust-manager 방식). 단, **인증서 피닝**이나 mTLS 를 쓰는 통신은 이 방식으로 해결되지 않습니다.
- **SSL 검사 예외** 등록: 클러스터 → 사내 API, 클러스터 → AWS 엔드포인트(`*.amazonaws.com`, EKS API) 같은 구간은 예외로 두는 것이 일반적입니다. 특히 **노드 ↔ EKS 제어 플레인 구간을 SSL 검사하면 노드 조인과 kubelet 통신이 깨집니다.**

### 원칙 6. 로그로 Pod 를 역추적할 수 있게

방화벽 로그에는 `노드 IP:임시포트 → DB:5432` 만 남습니다. 장애나 보안 사고 때 어느 Pod 였는지 찾으려면 다음 수단을 씁니다.

- **Hubble**: Pod 기준(NAT 이전) 흐름을 기록합니다. 시간과 목적지로 방화벽 로그와 대조합니다.
  ```bash
  kubectl -n kube-system exec ds/cilium -- hubble observe --to-ip 10.20.5.10 --to-port 5432 --since 10m
  ```
- **Hubble 흐름을 장기 보관**하려면 Hubble exporter 나 로그 수집기로 SIEM 에 보냅니다. 방화벽 로그와 함께 보관합니다.
- 감사 요구가 강하면 **Pod IP 모드(BGP)** 나 **앱별 전용 DB 계정**이 역추적을 가장 쉽게 만듭니다.

### 방화벽 신청서에 넣을 항목 (예시)

| 출발지 | 목적지 | 포트 | 용도 | 비고 |
|---|---|---|---|---|
| 하이브리드 노드 대역 `10.80.1.0/24` | DB VIP `10.20.5.10` | TCP 5432 | 주문 서비스 DB | 마스커레이드로 노드 IP 에서 출발. 세션 idle timeout 값 회신 요청 |
| 하이브리드 노드 대역 | NAS `10.30.0.10` | TCP 2049 | PV 마운트(NFS v4.1) | 노드 커널이 마운트 |
| 하이브리드 노드 대역 | 사내 S3 `10.30.1.20` | TCP 443 | 오브젝트 스토리지 | SSL 검사 예외 요청 |
| (BGP 사용 시) Pod CIDR `10.85.0.0/16` | 위와 동일 | – | – | 마스커레이드 해제 시에만 |

---

## 17.4 클러스터 안에서 온프렘 자원을 부르는 방법

앱 설정에 IP 나 사내 FQDN 을 직접 넣는 대신 **클러스터 안의 이름**을 하나 두면, DB 를 옮기거나 페일오버해도 앱 설정을 바꾸지 않아도 됩니다.

| 방법 | 예시 | 언제 |
|---|---|---|
| **사내 FQDN 직접** | `db01.corp.example.com` | 가장 단순합니다. 사내 DNS 해석 경로가 필요합니다([16장](16-dns.md)) |
| **ExternalName Service** | `orders-db.prod.svc` → CNAME `db01.corp.example.com` | 이름만 추상화합니다. 클라이언트는 **자기가 접속한 이름(`orders-db.prod.svc`)으로 TLS 인증서를 검증**합니다. 그래서 인증서 SAN 에 Service 이름을 추가하거나, 클라이언트가 원래 FQDN 으로 검증하게(SNI/`sslhost` 등) 설정해야 합니다. HTTP 라면 Host 헤더도 Service 이름으로 나가므로 가상 호스트 기반 웹서버에서는 주의하세요 |
| **Selector 없는 Service + EndpointSlice** | `orders-db.prod.svc` → ClusterIP → `10.20.5.10:5432` | IP 만 있고 DNS 가 없을 때, 또는 포트를 바꿔야 할 때 |

```yaml
apiVersion: v1
kind: Service
metadata: { name: orders-db, namespace: prod }
spec:
  ports: [{ name: pg, port: 5432, targetPort: 5432 }]
---
apiVersion: discovery.k8s.io/v1
kind: EndpointSlice
metadata:
  name: orders-db-1
  namespace: prod
  labels: { kubernetes.io/service-name: orders-db }
addressType: IPv4
ports: [{ name: pg, port: 5432 }]
endpoints:
  - addresses: ["10.20.5.10"]   # 온프렘 DB VIP
```

> ⚠️ 이 Service 의 ClusterIP 는 하이브리드 노드에서는 Cilium/kube-proxy 가, 클라우드 노드에서는 kube-proxy 가 변환하므로 양쪽에서 동작합니다(17.13 실측). 다만 **클라우드 노드의 Pod** 가 이 Service 를 쓰면 트래픽이 EC2 에서 온프렘 DB IP 로 직접 나갑니다. 그래서 Pod 라우팅 모드와 관계없이 VPC → 온프렘 DB 대역의 경로(VPN/DX 라우트, 방화벽)가 필요하고, DB 쪽에는 출발지가 클라우드 노드 IP 로 보입니다.

---

## 17.5 DB

| 항목 | 고려사항 |
|---|---|
| **커넥션 수** | Pod 수 × 풀 크기가 DB `max_connections` 를 넘기기 쉽습니다. HPA 로 Pod 가 늘어나면 접속이 폭증합니다. 앱 풀 크기를 줄이거나, **PgBouncer / ProxySQL** 을 클러스터 안이나 DB 앞에 둡니다 |
| **유휴 연결 끊김** | 사내 방화벽·L4 의 **세션 idle timeout**(흔히 30~60분)이 지나면 연결이 조용히 끊깁니다. 다음 쿼리가 오래 멈췄다가 실패합니다. 커넥션 풀의 `keepalive`/`validationQuery`/`maxLifetime` 을 방화벽 timeout 보다 짧게 잡으세요 |
| **페일오버** | DB 는 **VIP 나 리스너 DNS**(Oracle SCAN, Patroni + HAProxy 등)로 접속합니다. DNS 기반 페일오버라면 앱·JVM 의 DNS 캐시 TTL(`networkaddress.cache.ttl`)과 CoreDNS `cache` 를 짧게 둡니다 |
| **자격증명** | ① Kubernetes Secret, ② **Secrets Manager + Secrets Store CSI Driver provider**(하이브리드 호환 애드온 v2.1.1+; Pod Identity/IRSA 필요, AWS 연결 의존), ③ 사내 Vault + External Secrets Operator. VPN/DX 단절 시에도 Pod 가 재시작될 수 있어야 한다면 ① 또는 ③ 이 안전합니다 |
| **TLS** | DB TLS 인증서가 사내 CA 로 발급되었다면 CA 번들을 컨테이너에 주입합니다(17.8) |
| **배치** | DB 를 쓰는 Pod 는 **하이브리드 노드에 고정**합니다(`nodeSelector: eks.amazonaws.com/compute-type: hybrid`). 클라우드 Pod 가 WAN 너머 DB 를 쓰면 지연이 생기고, 클라우드 쪽에서 나가는 데이터에 **데이터 전송 요금**이 붙습니다 |
| **NetworkPolicy** | DB 대역으로 나가는 트래픽을 허용된 앱만 쓰게 제한합니다(17.10) |

---

## 17.6 SAN / NAS (블록·파일 스토리지)

### 핵심: 마운트는 노드가 한다

PV 마운트는 **kubelet 과 CSI node plugin 이 노드 커널에서** 수행합니다. 그래서 다음이 성립합니다.

- 출발지는 항상 **노드 IP** 입니다. NFS export, iSCSI initiator ACL, SAN zoning/LUN masking 은 **노드 단위**로 설정합니다.
- 노드 OS 에 **스토리지 클라이언트 패키지**가 있어야 합니다. nodeadm 은 이것을 설치하지 않습니다. 실측에서 `nfs-common` 이 없는 노드에 NFS 볼륨 Pod 를 띄우면 `ContainerCreating` 에서 멈췄습니다(`MountVolume.SetUp failed ... mount failed: exit status 32`). 패키지를 설치하자 바로 마운트됐고, NAS 쪽 세션은 **노드 IP** 였습니다(17.13).
- **EBS CSI, EFS CSI 는 하이브리드 노드에서 쓸 수 없습니다.** 온프렘 스토리지 벤더의 CSI 드라이버를 씁니다. AWS 가 아니라 **벤더 지원**입니다. AWS 호환 목록에 있는 스토리지 애드온은 FSx CSI(v1.7.0+)와 CSI snapshot controller 입니다.

| 종류 | 노드 준비 | CSI 예시 | 주의 |
|---|---|---|---|
| **NFS** | `nfs-utils`/`nfs-common` | `csi-driver-nfs`, NetApp Trident, Dell PowerScale CSI | export 를 **하이브리드 노드 대역**에 열기, `root_squash` 와 Pod `runAsUser`/`fsGroup` UID 정합성, NFSv4.1 권장, 하드 마운트 hang 대비 |
| **iSCSI** | `open-iscsi`, `multipath-tools`/`device-mapper-multipath`, 고유 **IQN** | Trident, Pure, Dell PowerStore/Unity, HPE CSI | **노드마다 IQN 이 고유**해야 합니다. Ubuntu 22.04 공식 이미지는 `initiatorname.iscsi` 가 `GenerateName=yes` 이고 `iscsid` 가 disabled 상태입니다(실측). 그래서 iscsid 가 처음 시작될 때 노드별 IQN 이 생깁니다. **iscsid 를 한 번 돌린 뒤 골든 이미지를 뜨면** IQN 이 복제되어 겹칩니다. multipath 설정은 벤더 권장값을 따르고, `iscsid` 를 부팅 시 시작하게(enable) 둡니다 |
| **FC** | HBA 드라이버, multipath | 벤더 CSI | 스위치 zoning 과 WWPN 등록. **노드를 교체하면 zoning 도 바꿔야** 합니다 |
| **SMB** | `cifs-utils` | `csi-driver-smb` | AD 자격증명 Secret |

### 네트워크

- 스토리지 트래픽은 **전용 NIC/VLAN**(점보 프레임 MTU 9000)으로 분리하는 것을 권장합니다.
- NIC 가 여러 개이면 **kubelet 이 광고하는 노드 IP 를 관리 NIC 로 고정**해야 합니다. 그렇지 않으면 스토리지 NIC IP 가 노드 IP 로 잡힐 수 있습니다. NodeConfig 의 kubelet `--node-ip` 플래그를 쓰고, `remoteNodeNetworks` 에는 관리 NIC 대역만 넣습니다. Cilium 의 `devices` 설정도 확인합니다.
- 스토리지 VLAN 이 Pod 트래픽 경로와 섞이지 않도록 라우팅 테이블을 확인합니다(`ip route get <storage-ip>`).

### 운영

- **노드 업그레이드나 drain** 때 RWO 볼륨은 detach → attach 순서로 넘어가므로 시간이 걸립니다. PDB 와 `terminationGracePeriodSeconds` 를 넉넉히 잡습니다.
- **노드가 갑자기 죽으면** RWO 볼륨이 다른 노드에 붙지 못하고 수 분 동안 멈출 수 있습니다. 벤더 CSI 의 fencing 기능이나 `node.kubernetes.io/out-of-service` taint 절차를 runbook 으로 준비합니다.
- **StatefulSet + 로컬 디스크**가 성능상 낫다면 `local` PV나 TopoLVM 같은 로컬 스토리지 CSI 도 선택지입니다. 이 경우 노드에 묶이므로 데이터 복제는 앱(DB, Kafka 등)이 책임집니다.

---

## 17.7 오브젝트 스토리지 (S3 호환)

MinIO, Ceph RGW, NetApp StorageGRID, Dell ECS 같은 사내 S3 호환 스토리지는 **Pod 가 HTTP(S) 로 직접** 접속합니다.

| 항목 | 고려사항 |
|---|---|
| **엔드포인트** | SDK 에 `endpoint_url`(`https://s3.corp.example.com`)을 지정합니다. 지정하지 않으면 AWS S3 로 갑니다 |
| **주소 방식** | 사내 스토리지는 virtual-hosted style(`bucket.s3.corp...`)용 와일드카드 DNS·인증서가 없는 경우가 많습니다. 그럴 때는 **path-style** 을 켭니다(`s3ForcePathStyle` / `addressing_style=path`) |
| **리전** | 서명(SigV4)에 리전 값이 필요합니다. 스토리지가 기대하는 값(`us-east-1` 등)을 맞춥니다 |
| **자격증명** | 사내 스토리지용 Access Key 를 Secret 으로 주입합니다. Pod Identity/IRSA 는 **AWS S3 전용**이므로 사내 스토리지에는 쓸 수 없습니다. 같은 Pod 가 AWS S3 와 사내 S3 를 둘 다 쓰면 SDK 클라이언트를 따로 만듭니다 |
| **TLS** | 사내 CA 번들을 주입합니다(17.8). `--no-verify-ssl` 은 쓰지 않습니다 |
| **프록시** | `HTTPS_PROXY` 가 설정된 환경이면 사내 S3 도메인을 `NO_PROXY` 에 넣습니다. 그러지 않으면 대용량 업로드가 프록시를 통과하면서 느려지거나 차단됩니다 |
| **처리량** | 대용량 전송은 multipart 크기와 동시성을 튜닝하고, 노드 NIC 대역폭과 스토리지 앞 L4 한계를 확인합니다 |

> 💡 AWS S3 에 접근해야 한다면 경로는 둘 중 하나입니다. **(a) 인터넷(또는 사내 프록시) → S3 퍼블릭 엔드포인트**, **(b) DX/VPN → S3 Interface Endpoint**(사내 DNS 가 Resolver 인바운드로 포워딩, [16장](16-dns.md)). Gateway Endpoint 는 VPC 내부 전용이라 온프렘에서는 쓸 수 없습니다.

---

## 17.8 사내 웹서버 / API

| 항목 | 고려사항 |
|---|---|
| **사내 CA 신뢰** | 컨테이너 이미지에는 사내 Root CA 가 없습니다. ① 이미지 빌드 시 CA 추가, ② **trust-manager**(cert-manager 프로젝트)로 CA 번들 ConfigMap 을 네임스페이스에 배포하고 마운트, ③ JVM 은 truststore 를 별도로 구성. 노드 OS 에 CA 를 넣어도 **컨테이너에는 적용되지 않습니다** |
| **프록시 예외** | `HTTP(S)_PROXY` 를 쓰는 환경이면 `NO_PROXY` 에 다음을 넣습니다. `.cluster.local`, `.svc`, **Service CIDR**, **Pod CIDR**, 하이브리드 노드 대역, 사내 도메인(`.corp.example.com`), 사내 IP 대역, `169.254.169.254`(EC2 노드). 빠뜨리면 사내 호출이 프록시로 새거나 클러스터 내부 호출이 깨집니다 |
| **mTLS / 클라이언트 인증서** | 사내 API 가 클라이언트 인증서를 요구하면 cert-manager 나 사내 PKI 로 발급하고 Secret 으로 마운트합니다. AWS Private CA Connector for Kubernetes 는 하이브리드 호환 애드온입니다 |
| **IP 허용 목록** | 사내 웹서버가 IP 로 허용한다면 17.2 와 같은 이유로 **노드 대역**을 등록합니다 |
| **반대 방향(사내 → 클러스터)** | 사내 시스템이 클러스터 서비스를 부를 때의 구성은 [10장](10-onprem-ingress.md), [15장](15-onprem-hostnetwork-ingress.md)을 참고하세요 |

---

## 17.9 VPN/DX 단절 시 동작

데이터 경로는 온프렘 안에 있지만 **주변 의존성**은 AWS 에 있을 수 있습니다.

| 기능 | 단절 중 | 대응 |
|---|---|---|
| 실행 중인 Pod → DB/스토리지 | ✅ 계속 동작 | – |
| 이름 해석 | CoreDNS 가 클라우드에만 있으면 ❌ | 하이브리드 노드에도 CoreDNS 배치([16장](16-dns.md)) |
| 새 Pod 스케줄·재시작 | ❌ 제어 플레인 연결 필요. kubelet 이 재시작하는 기존 컨테이너는 동작 | – |
| 이미지 pull (ECR) | ❌ | 사내 레지스트리 미러 / 이미지 사전 캐시 |
| Secrets Manager CSI 마운트 | ❌ (새 Pod) | Secret / 사내 Vault |
| Pod Identity / IRSA 자격증명 갱신 | ❌ 만료 후 AWS API 호출 실패 | 사내 자원만 쓰는 앱은 AWS 자격증명에 의존하지 않게 |
| 새 PV 프로비저닝 | ❌ (CSI controller 가 클라우드에 있으면) | 온프렘 스토리지 CSI controller 를 **하이브리드 노드**에 배치 |

자세한 단절 동작은 [06장](06-operations.md) 을 참고하세요.

---

## 17.10 접근 제어 (NetworkPolicy)

온프렘 자원은 클러스터 입장에서 **`world` 엔티티**입니다. 기본 허용 상태로 두지 말고, 필요한 앱만 열어 주세요.

AWS 가 지원하는 것은 **표준 Kubernetes `NetworkPolicy`** 입니다. `CiliumNetworkPolicy`/`CiliumClusterwideNetworkPolicy` 는 지원하지 않습니다([AWS 문서](https://docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-network-policies.html)). 아래 예시는 17.13 에서 실측한 형태입니다.

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: orders-to-db, namespace: prod }
spec:
  podSelector: { matchLabels: { app: orders } }
  policyTypes: [Egress]
  egress:
    - to: [{ ipBlock: { cidr: 10.20.5.0/24 } }]     # 온프렘 DB 대역
      ports: [{ protocol: TCP, port: 5432 }]
    - to:                                            # 하이브리드 노드의 CoreDNS
        - namespaceSelector: { matchLabels: { kubernetes.io/metadata.name: kube-system } }
          podSelector: { matchLabels: { k8s-app: kube-dns } }
      ports: [{ protocol: UDP, port: 53 }, { protocol: TCP, port: 53 }]
    - to: [{ ipBlock: { cidr: 10.0.0.0/16 } }]       # 클라우드 노드의 CoreDNS (EKS VPC CIDR)
      ports: [{ protocol: UDP, port: 53 }, { protocol: TCP, port: 53 }]
```

- egress 정책을 거는 순간 그 Pod 는 **기본 거부**로 바뀝니다. DNS 허용을 빠뜨리지 마세요.
- ⚠️ **혼합 모드에서는 `kube-dns` 셀렉터만으로 부족합니다.** 클라우드 노드의 CoreDNS(VPC CNI Pod)는 하이브리드 노드의 Cilium 입장에서 **`world`** 입니다. 그래서 `kube-dns` 셀렉터에 매칭되지 않습니다. 실측에서 셀렉터만 허용하면 온프렘 레플리카는 응답하고 **클라우드 레플리카(10.0.x)로 가는 질의는 `Policy denied DROPPED`** 였습니다. 평소에는 PreferClose 로 온프렘 레플리카를 쓰기 때문에 드러나지 않습니다. 하지만 온프렘 CoreDNS 가 모두 내려가 폴백이 일어나는 순간 이 Pod 의 DNS 가 전부 실패합니다. 위처럼 **EKS VPC CIDR 의 53 을 `ipBlock` 으로 함께 허용**하세요. CNP 의 `toEndpoints` 도 결과가 같았습니다.
- `ipBlock` 으로 Pod IP 나 클러스터 노드 IP 를 고르는 것은 AWS 지원 범위가 아닙니다. 온프렘 DB 처럼 **클러스터 밖 IP**(`world`)에만 쓰세요.
- `toFQDNs`(이름 기반 허용)는 CiliumNetworkPolicy 기능이고 Cilium DNS 프록시(L7)가 필요하므로 AWS 지원 범위 밖입니다.
- 스토리지 마운트는 노드가 하므로 **Pod NetworkPolicy 대상이 아닙니다**. 노드 단 방화벽이나 사내 방화벽으로 통제합니다.

---

## 17.11 체크리스트

**네트워크·보안팀**
- [ ] 하이브리드 노드 대역 → DB/웹/오브젝트 스토리지 포트 허용 (BGP 와 마스커레이드 해제를 쓰면 Pod CIDR 도)
- [ ] 하이브리드 노드 대역 → NFS(2049, v3 이면 111/mountd 등) / iSCSI(3260) 허용, 스토리지 VLAN 분리
- [ ] 방화벽 세션 idle timeout · 출발지별 세션 제한 값을 확인해서 앱팀에 공유, 비대칭 경로 여부 확인 (17.3)
- [ ] DB 접근제어 솔루션의 정책 기준(IP·계정·호스트명) 합의, Pod 재배포 후 정책 유지 PoC
- [ ] SSL 검사 예외: 노드 ↔ EKS 제어 플레인, 클러스터 → 사내 API/S3
- [ ] 앱별 IP 구분 요구가 있으면 전용 노드 풀(17.2 (a)) 합의

**스토리지팀**
- [ ] NFS export / iSCSI initiator 그룹 / FC zoning 에 **하이브리드 노드** 등록 (노드 추가·교체 절차 포함)
- [ ] 벤더 CSI 드라이버의 지원 OS·K8s 버전 확인, 노드 패키지(open-iscsi, multipath, nfs-utils) 표준화
- [ ] 노드마다 고유 IQN, 장애 시 fencing 절차

**플랫폼팀**
- [ ] 사내 DNS 해석 경로, 하이브리드 쪽 CoreDNS ([16장](16-dns.md))
- [ ] 사내 CA 번들 배포 방식(trust-manager 등), `NO_PROXY` 표준값
- [ ] 멀티 NIC 노드의 `--node-ip` 고정
- [ ] DB 접근 앱 nodeSelector/affinity 로 하이브리드 노드 고정
- [ ] egress NetworkPolicy 템플릿 (클라우드 CoreDNS 용 EKS VPC CIDR:53 허용 포함)
- [ ] VPN/DX 단절 시나리오 테스트(17.9)

## 17.12 점검 명령

```bash
# Pod 에서 온프렘 DB 로 TCP 연결 확인
kubectl exec -it <pod> -- sh -c 'nc -vz db01.corp.example.com 5432'

# 온프렘이 보는 출발지 IP 확인 (사내 웹서버 access log 또는 DB 세션 뷰와 대조)
kubectl exec -it <pod> -- curl -s https://echo.corp.example.com/ip

# Cilium 마스커레이드 설정
kubectl -n kube-system exec ds/cilium -- cilium-dbg status | grep -i masq

# 노드에서 NFS/iSCSI 상태 (SSM 세션 등으로 노드 접속)
showmount -e nas01.corp.example.com
iscsiadm -m session -P 1
multipath -ll
cat /etc/iscsi/initiatorname.iscsi      # 노드별로 달라야 함

# 스토리지 IP 로 어느 NIC 를 타는지
ip route get 10.30.0.10

# Hubble 로 온프렘 목적지 흐름·드롭 확인
kubectl -n kube-system exec ds/cilium -- hubble observe --to-ip 10.20.5.10 --last 20
```

## 17.13 실측 결과 (2026-12-18, 워크샵 환경)

[워크샵](../workshop/README.md)(EKS 1.35, ap-northeast-1, static 라우팅, Cilium 1.18.5-0)의 가상 온프렘 VPC 에 클러스터 밖 "사내 서버" VM(10.80.1.46)을 하나 두고 검증했습니다. 이 VM 은 접속자 IP 를 돌려주는 HTTP 에코, dnsmasq, NFS export 를 띄웁니다. 하이브리드 노드는 10.80.1.130/10.80.1.20, 클라우드 노드는 10.0.1.212 입니다.

| # | 접속 | 서버가 본 출발지 | 결과 |
|---|---|---|---|
| 1 | 하이브리드 Pod(10.85.0.163) → IP 직접 / 사내 FQDN | 10.80.1.20 (**노드 IP**) | ✅ 기본 마스커레이드. Pod CIDR 이 라우팅돼 있어도 동일 |
| 2 | 하이브리드 Pod → selector 없는 Service + EndpointSlice (17.4) | 10.80.1.20 | ✅ |
| 3 | 하이브리드 Pod → ExternalName Service | 10.80.1.20 | ✅ |
| 4 | hostNetwork Pod | 10.80.1.20 | ✅ |
| 5 | **클라우드 Pod**(10.0.1.21) → 위 1~3 | 10.0.1.212 (**클라우드 노드 IP**) | ✅ VPC CNI SNAT. 17.2 표에 추가 |
| 6 | NFS 볼륨 (노드에 `nfs-common` 없음) | – | ❌ `mount failed: exit status 32` (예상대로) |
| 7 | NFS 볼륨 (`nfs-common` 설치 후), Pod IP 10.85.0.195 | NAS 세션 10.80.1.20:914 → 2049 (**노드 IP**) | ✅ |
| 8 | 17.10 의 원래 CNP(셀렉터로 DNS 허용) | – | ⚠️ 온프렘 CoreDNS ✅, **클라우드 CoreDNS ❌ DROPPED** (`world`) |
| 9 | 표준 NetworkPolicy + EKS VPC CIDR:53 `ipBlock` (현재 17.10 예시) | – | ✅ 모든 레플리카 응답, 허용 포트 8080 ✅, 비허용 22 차단 ✅ |
| 10 | `hubble observe --to-ip <온프렘 IP>` (17.3·17.12) | – | ✅ Pod 이름·NAT 이전 흐름 확인. 온프렘 IP 는 `(world)` 로 표시 |

## 참고

- [Configure Kubernetes Network Policies for hybrid nodes – CiliumNetworkPolicy 미지원](https://docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-network-policies.html)
- [Configure CNI for hybrid nodes – Cilium 기본 마스커레이드](https://docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-cni.html)
- [Configure add-ons for hybrid nodes – 호환 애드온 목록](https://docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-add-ons.html)
- [Kubernetes – Services without selectors](https://kubernetes.io/docs/concepts/services-networking/service/#services-without-selectors)
- [Cilium – Egress Gateway](https://docs.cilium.io/en/stable/network/egress-gateway/egress-gateway/)
- [cert-manager – trust-manager](https://cert-manager.io/docs/trust/trust-manager/)
- [Kubernetes – Non-graceful node shutdown (out-of-service taint)](https://kubernetes.io/docs/concepts/cluster-administration/node-shutdown/#non-graceful-node-shutdown)
