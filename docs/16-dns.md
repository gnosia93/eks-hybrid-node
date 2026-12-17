# 16. DNS 설계 – CoreDNS · Route 53 Resolver · 온프렘 DNS · NodeLocal DNSCache

하이브리드 클러스터에는 DNS 가 **세 군데** 있습니다. 클러스터 안의 **CoreDNS**, AWS VPC 의 **Route 53 Resolver**, 그리고 **온프렘(사내) DNS** 입니다. 하이브리드 노드에서 DNS 장애가 나는 원인은 대부분 다음 두 가지입니다.

- 세 DNS 사이에 **누가 누구에게 무엇을 넘기는지**가 정해져 있지 않음
- DNS 질의가 **VPN/DX 를 불필요하게 왕복**함

이 장은 각 구성요소의 역할, 질의 흐름, 권장 아키텍처, NodeLocal DNSCache 적용 시 주의점을 정리합니다.

> 📌 요약
> 1. **CoreDNS 는 클라우드·온프렘 양쪽에 최소 1개씩** 띄우고, `trafficDistribution: PreferClose` 로 가까운 쪽을 쓰게 합니다(AWS 권장).
> 2. **온프렘 → AWS 이름**(EKS 프라이빗 엔드포인트, VPC 엔드포인트, PHZ)은 **Route 53 Resolver 인바운드 엔드포인트**로 조건부 포워딩합니다.
> 3. **AWS → 사내 이름**은 **Resolver 아웃바운드 엔드포인트 + 포워딩 규칙**으로 보냅니다.
> 4. CoreDNS 는 기본적으로 **자기가 떠 있는 노드의 `/etc/resolv.conf`** 로 포워딩합니다. 그래서 EC2 에 뜬 CoreDNS 와 온프렘에 뜬 CoreDNS 의 업스트림이 달라집니다. **양쪽에서 같은 답이 나오게** 맞춰야 합니다.
> 5. NodeLocal DNSCache 는 하이브리드 노드(Cilium)에서 **AWS 문서화·지원 범위 밖**입니다. 쓰려면 반드시 PoC 로 검증하세요.

---

## 16.1 구성요소와 역할

| 구성요소 | 위치 | 담당하는 이름 | 비고 |
|---|---|---|---|
| **CoreDNS** (`kube-dns` Service) | 클러스터 내부 Pod | `*.cluster.local` (Service/Pod) | 나머지 이름은 업스트림으로 `forward` |
| **Route 53 Resolver** (VPC+2, `169.254.169.253`) | 각 VPC | 퍼블릭 DNS, VPC 에 연결된 **Private Hosted Zone**, EKS/VPC 엔드포인트 프라이빗 DNS | **VPC 안에서만** 질의 가능. 온프렘에서 직접 못 씀 |
| **Resolver Inbound Endpoint** | VPC 서브넷의 ENI(IP) | 온프렘 → VPC Resolver 입구 | 온프렘 DNS 가 조건부 포워딩할 대상 IP |
| **Resolver Outbound Endpoint + Rule** | VPC 서브넷의 ENI | VPC → 온프렘 DNS 출구 | `corp.example.com` → 사내 DNS IP 같은 FORWARD 규칙 |
| **온프렘 DNS** (AD DNS, BIND, Infoblox 등) | 사내 | 사내 도메인 | 하이브리드 **노드**의 `/etc/resolv.conf` 가 보통 이것을 가리킴 |
| **NodeLocal DNSCache** (선택) | 각 노드 DaemonSet | 캐시 | `169.254.20.10` 같은 링크로컬 주소에서 응답 |

---

## 16.2 아키텍처

### 전체 구성 (권장)

```mermaid
flowchart LR
    subgraph ONPREM["온프레미스 데이터센터"]
        CORPDNS["사내 DNS<br/>(AD / BIND / Infoblox)<br/>corp.example.com"]
        subgraph HN["Hybrid Node (zone=onprem)"]
            HPOD["App Pod<br/>nameserver = kube-dns IP"]
            HCDNS["CoreDNS 레플리카<br/>forward . /etc/resolv.conf<br/>→ 사내 DNS"]
            NODEH["kubelet / nodeadm<br/>(노드 resolv.conf → 사내 DNS)"]
        end
    end

    subgraph AWS["AWS Region – EKS VPC"]
        subgraph EC2N["EC2 Node (zone=ap-northeast-2a)"]
            CPOD["App Pod"]
            CCDNS["CoreDNS 레플리카<br/>forward . /etc/resolv.conf<br/>→ VPC Resolver"]
        end
        R53["Route 53 Resolver<br/>(VPC+2)"]
        INEP["Resolver<br/>Inbound Endpoint<br/>10.0.x.x / 10.0.y.y"]
        OUTEP["Resolver<br/>Outbound Endpoint"]
        RULE["Forwarding Rule<br/>corp.example.com → 사내 DNS"]
        PHZ["Private Hosted Zone<br/>(app.internal.example.com)"]
        EKSZ["EKS 엔드포인트 /<br/>VPC Endpoint 프라이빗 DNS"]
    end

    HPOD -- "① cluster.local / 기타" --> HCDNS
    HCDNS -- "② 사내·외부 이름" --> CORPDNS
    NODEH -- "노드 자체 질의" --> CORPDNS
    CORPDNS == "③ 조건부 포워딩<br/>*.eks.amazonaws.com,<br/>*.amazonaws.com, PHZ 도메인<br/>(VPN/DX)" ==> INEP
    INEP --> R53
    R53 --> PHZ
    R53 --> EKSZ

    CPOD -- "cluster.local / 기타" --> CCDNS
    CCDNS -- "AWS·퍼블릭 이름" --> R53
    R53 -- "corp.example.com" --> RULE
    RULE --> OUTEP
    OUTEP == "④ (VPN/DX)" ==> CORPDNS
```

핵심은 두 가지입니다.

- **화살표 ③**: 온프렘에서 AWS 프라이빗 이름을 푸는 경로입니다. 노드가 EKS 프라이빗 엔드포인트에 조인하고 Pod 가 VPC 엔드포인트를 쓰려면 이 경로가 필요합니다.
- **화살표 ④**: 클라우드에서 사내 이름을 푸는 경로입니다.

이 두 경로가 모두 있으면 **어느 CoreDNS 가 받더라도 같은 이름에 같은 답**이 나옵니다.

### 질의 유형별 흐름

```mermaid
sequenceDiagram
    autonumber
    participant P as Pod (Hybrid Node)
    participant C as CoreDNS (onprem 레플리카)
    participant D as 사내 DNS
    participant I as Resolver Inbound EP
    participant R as Route 53 Resolver

    Note over P,C: A. 클러스터 내부 이름 (WAN 미경유)
    P->>C: my-svc.default.svc.cluster.local
    C-->>P: ClusterIP (kubernetes 플러그인 – API 캐시로 응답)

    Note over P,D: B. 사내 이름
    P->>C: db.corp.example.com
    C->>D: forward (노드 resolv.conf)
    D-->>C: 10.20.x.x
    C-->>P: 응답 (cache 30s)

    Note over P,R: C. AWS 프라이빗 이름 (VPC 엔드포인트, EKS 엔드포인트)
    P->>C: sts.ap-northeast-2.amazonaws.com
    C->>D: forward
    D->>I: 조건부 포워딩 (VPN/DX)
    I->>R: 질의 전달
    R-->>D: VPC Endpoint ENI IP
    D-->>C: 응답 전달
    C-->>P: 응답
```

> 💡 C 경로에서 사내 DNS 가 `amazonaws.com` 을 조건부 포워딩하지 않으면, 사내 DNS 가 인터넷에서 **퍼블릭 IP** 를 받아 옵니다. 그러면 Pod 는 VPC 엔드포인트 대신 인터넷(또는 프록시)으로 나갑니다. 폐쇄망에서는 이 상태가 곧 장애입니다. 반대로 VPC 엔드포인트를 만들지 않은 서비스까지 포워딩하면 Resolver 가 퍼블릭 IP 를 돌려주므로 해롭지는 않습니다. 다만 질의량과 Resolver 비용이 늘어납니다.

---

## 16.3 CoreDNS

### 업스트림은 "자기가 떠 있는 노드"를 따라간다

EKS CoreDNS 의 기본 Corefile 은 대략 다음과 같습니다(버전에 따라 조금씩 다름).

```
.:53 {
    errors
    health { lameduck 5s }
    ready
    kubernetes cluster.local in-addr.arpa ip6.arpa {
      pods insecure
      fallthrough in-addr.arpa ip6.arpa
    }
    prometheus :9153
    forward . /etc/resolv.conf
    cache 30
    loop
    reload
    loadbalance
}
```

`forward . /etc/resolv.conf` 의 `/etc/resolv.conf` 는 **CoreDNS Pod 자신의** resolv.conf 입니다. CoreDNS 는 `dnsPolicy: Default` 라서 **노드의 resolv.conf 를 물려받습니다**. 그래서 업스트림이 노드 위치에 따라 달라집니다.

| CoreDNS 위치 | 업스트림 | 풀 수 있는 이름 |
|---|---|---|
| EC2 노드 | VPC Resolver (VPC+2) | 퍼블릭, PHZ, VPC 엔드포인트, (아웃바운드 규칙이 있으면) 사내 |
| 하이브리드 노드 | 사내 DNS | 사내, 퍼블릭, (인바운드 포워딩이 있으면) AWS 프라이빗 |

**16.2 의 ③·④ 경로를 둘 다 만들지 않으면** 같은 Pod 가 질의할 때마다 다른 결과를 받는 **간헐 장애**가 생깁니다. 질의가 어느 레플리카로 가느냐에 따라 답이 갈리기 때문입니다. 양방향 경로를 만들 수 없다면 Corefile 에 **조건부 forward 블록을 명시**해서 위치와 상관없이 같은 곳으로 보내세요.

```
corp.example.com:53 {
    errors
    cache 30
    forward . 10.20.0.53 10.20.0.54     # 사내 DNS
}
```

> ⚠️ 위 블록이 EC2 쪽 CoreDNS 에서도 동작하려면, EC2 에서 사내 DNS IP 로 **UDP/TCP 53 이 VPN/DX 를 통해 열려 있어야** 합니다. 사내 DNS 를 직접 찌르기 어렵다면 Resolver 아웃바운드 규칙(④)을 쓰는 편이 깔끔합니다.

### Corefile 수정 방법

CoreDNS 를 **누가 관리하느냐**에 따라 수정 방법이 다릅니다. 먼저 내 클러스터가 어느 쪽인지 확인하세요.

```bash
aws eks describe-addon --cluster-name my-cluster --addon-name coredns \
  --query 'addon.addonVersion' --output text
# 버전이 나오면           → EKS 애드온 (방법 A)
# ResourceNotFoundException → Self-managed (방법 B)
```

| | A. EKS 애드온 | B. Self-managed |
|---|---|---|
| 언제 | 콘솔/CLI/Terraform 으로 `coredns` 애드온을 설치한 경우 | 클러스터를 API 로 만들고 애드온을 따로 설치하지 않은 경우(**하이브리드 클러스터의 기본값**) |
| 설정 위치 | 애드온의 **configuration values** | `kube-system/coredns` ConfigMap |
| ConfigMap 을 직접 고치면 | 다음 애드온 업데이트 때 **원래대로 덮어써질 수 있음** | 그대로 유지됨 |
| 업그레이드 | `aws eks update-addon` | 매니페스트를 직접 갱신 |

#### A. EKS 애드온: configuration values 로 넣기

애드온 버전마다 넣을 수 있는 키가 다릅니다. 그래서 **① 버전 확인 → ② 그 버전의 키 확인 → ③ 적용** 순서로 진행합니다.

```bash
# ① 클러스터 K8s 버전에 맞는 애드온 버전
aws eks describe-addon-versions --addon-name coredns --kubernetes-version 1.33 \
  --query 'addons[0].addonVersions[0].addonVersion' --output text
# → v1.13.2-eksbuild.84

# ② 그 버전에서 설정 가능한 키 목록
#    (스키마는 definitions.Coredns 아래에 키가 들어 있는 구조)
aws eks describe-addon-configuration --addon-name coredns \
  --addon-version v1.13.2-eksbuild.84 --query configurationSchema --output text \
  | jq -c '.definitions.Coredns.properties | keys'
```

②의 실행 결과입니다(2026-12, ap-northeast-2, `v1.13.2-eksbuild.84`).

```
["affinity","annotationTopologyMode","autoScaling","computeType","corefile",
 "nodeSelector","podAnnotations","podDisruptionBudget","podLabels","replicaCount",
 "resources","tolerations","topologySpreadConstraints","trafficDistribution"]
```

이 장에서 쓰는 키는 다음과 같습니다.

| 키 | 용도 | 주의 |
|---|---|---|
| `corefile` | 사내 도메인 forward 블록 추가 | Corefile **전체**를 넣는 키입니다. 추가할 블록만 넣으면 기본 블록(`.:53`)이 사라지므로 **기본 블록까지 함께** 넣어야 합니다 |
| `trafficDistribution` | 아래 "배치" 절의 PreferClose | `kubectl patch` 대신 이 키로 넣으면 업데이트 때 유지됩니다 |
| `affinity` / `replicaCount` | podAntiAffinity, 레플리카 수 | 같은 이유로 애드온 설정에 넣습니다 |

③ 적용합니다. Corefile 을 JSON 문자열로 이스케이프하기 번거로우므로 YAML 파일로 작성하는 편이 쉽습니다.

```yaml
# coredns-values.yaml
replicaCount: 3
trafficDistribution: PreferClose
corefile: |
  .:53 {
      errors
      health {
          lameduck 5s
      }
      ready
      kubernetes cluster.local in-addr.arpa ip6.arpa {
          pods insecure
          fallthrough in-addr.arpa ip6.arpa
      }
      prometheus :9153
      forward . /etc/resolv.conf
      cache 30
      loop
      reload
      loadbalance
  }
  corp.example.com:53 {
      errors
      cache 30
      forward . 10.20.0.53 10.20.0.54
  }
```

```bash
aws eks update-addon --cluster-name my-cluster --addon-name coredns \
  --configuration-values file://coredns-values.yaml

# 반영 확인
aws eks describe-addon --cluster-name my-cluster --addon-name coredns \
  --query 'addon.[status,configurationValues]'
kubectl -n kube-system get cm coredns -o jsonpath='{.data.Corefile}'
```

> 💡 기본 블록의 내용은 애드온 버전마다 조금씩 다를 수 있습니다. 위 예시를 그대로 붙이지 말고, **현재 ConfigMap 의 Corefile 을 복사한 뒤** 사내 블록만 덧붙이세요(`kubectl -n kube-system get cm coredns -o jsonpath='{.data.Corefile}'`).

#### B. Self-managed: ConfigMap 직접 수정

```bash
kubectl -n kube-system edit configmap coredns
# Corefile 끝에 corp.example.com:53 { ... } 블록 추가 후 저장
```

- Corefile 에 `reload` 플러그인이 있으므로 **CoreDNS 재시작 없이** 수십 초 안에 반영됩니다. 로그에 `Reloading complete` 가 찍히면 반영된 것입니다.
  ```bash
  kubectl -n kube-system logs -l k8s-app=kube-dns --tail=20 | grep -i reload
  ```
- PreferClose 와 podAntiAffinity 도 `kubectl patch`/`edit` 로 직접 넣습니다(아래 "배치" 절).
- 나중에 EKS 애드온으로 전환하면 직접 넣은 설정이 덮어써질 수 있습니다. 전환할 때 같은 내용을 configuration values 로 옮기세요.

### 배치: 양쪽에 최소 1개씩 + 가까운 쪽 우선

AWS 문서는 혼합 모드 클러스터에서 **하이브리드 노드와 AWS 클라우드 노드에 각각 최소 1개의 CoreDNS 레플리카**를 두고, **Service Traffic Distribution** 으로 가까운 레플리카를 쓰도록 권장합니다. EKS 에서는 Kubernetes 1.31 이상에서 쓸 수 있습니다. 설정 순서는 다음과 같습니다.

1. **Cilium 에서 서비스 토폴로지 활성화**(필수). 설정을 바꾼 뒤 각 노드의 cilium-agent 를 재시작해야 합니다.
   ```bash
   # 신규 설치
   helm ... --set loadBalancer.serviceTopology=true
   # 기존 설치
   cilium config set enable-service-topology true
   ```
2. **하이브리드 노드에 zone 라벨** 붙이기. EC2 노드에는 AZ 라벨이 자동으로 붙습니다.
   ```yaml
   # NodeConfig (nodeadm init 시)
   spec:
     kubelet:
       flags:
         - --node-labels=topology.kubernetes.io/zone=onprem
   ```
3. **CoreDNS Deployment 에 podAntiAffinity** 추가. `kubernetes.io/hostname`(weight 100) 과 `topology.kubernetes.io/zone`(weight 50) 두 키를 넣어 레플리카를 노드와 zone 에 분산시킵니다.
4. **`kube-dns` Service 에 PreferClose** 적용
   ```bash
   kubectl patch svc kube-dns -n kube-system --type=merge \
     -p '{"spec":{"trafficDistribution":"PreferClose"}}'
   ```
5. **확인**: EndpointSlice 의 각 endpoint 에 `hints.forZones` 가 있어야 합니다.
   ```bash
   kubectl get endpointslice -n kube-system -l kubernetes.io/service-name=kube-dns -o yaml | grep -A3 hints
   ```

> ⚠️ **PreferClose 의 폴백**: 어떤 zone 에 CoreDNS endpoint 가 하나도 없으면, 그 zone 의 클라이언트는 **전체 endpoint** 로 분산됩니다. 그래서 레플리카 수는 **zone 수 이상**으로 잡으세요. 온프렘 zone 이 여러 개(`onprem-dc1`, `onprem-dc2`)라면 그만큼 더 필요합니다.

### SNAT(마스커레이드) 모드라면

Pod CIDR 을 라우팅하지 않는 SNAT 모드에서는 **클라우드 쪽이 온프렘 CoreDNS Pod IP 로 갈 수 없습니다**([14장](14-snat-masquerade-guide.md)). 그래서 위 폴백이 일어나는 순간 클라우드 Pod 의 DNS 가 실패합니다. SNAT 모드에서는 다음을 지키세요.

- 클라우드 **모든 AZ** 에 CoreDNS 를 두어 폴백이 일어나지 않게 합니다.
- 또는 CoreDNS 를 클라우드에만 둡니다. 온프렘 → 클라우드 방향은 되므로 동작은 하지만, 온프렘 Pod 의 모든 DNS 질의가 WAN 을 탑니다.

---

## 16.4 Route 53 Resolver 엔드포인트와 규칙

### 인바운드 엔드포인트 (온프렘 → AWS)

- VPC 서브넷 **2개 이상(서로 다른 AZ)** 에 ENI 를 만들고, 그 IP 를 사내 DNS 의 **조건부 포워더** 대상으로 등록합니다.
- 보안그룹: 온프렘 DNS 서버 IP 에서 **UDP/TCP 53 인바운드**를 허용합니다.
- 보통 포워딩하는 도메인은 다음과 같습니다.

| 도메인 | 용도 |
|---|---|
| `<cluster-id>.<suffix>.<region>.eks.amazonaws.com` (또는 `eks.amazonaws.com`) | EKS **프라이빗** 엔드포인트. 노드 조인과 kubectl |
| `<service>.<region>.amazonaws.com` (STS, ECR, S3, SSM, logs 등) | **Interface VPC Endpoint** 의 프라이빗 DNS |
| PHZ 도메인 (`internal.example.com`) | 사내 앱이 AWS 서비스 이름을 풀 때 |

> 💡 엔드포인트가 Public+Private 인 클러스터는 VPC 안에서 프라이빗 IP 를, 밖에서는 퍼블릭 IP 를 받습니다. 하이브리드 노드가 **프라이빗 경로(VPN/DX)로 API 서버에 붙게 하려면** 사내 DNS 가 인바운드 엔드포인트로 포워딩해야 합니다. 클러스터 엔드포인트 설정은 [03장](03-networking.md) 을 참고하세요.

### 아웃바운드 엔드포인트 + 포워딩 규칙 (AWS → 온프렘)

```bash
# 1) 아웃바운드 엔드포인트 (서브넷 2개, 보안그룹은 사내 DNS 53 아웃바운드 허용)
aws route53resolver create-resolver-endpoint --direction OUTBOUND \
  --name to-onprem --security-group-ids sg-xxx \
  --ip-addresses SubnetId=subnet-a SubnetId=subnet-b --creator-request-id $(date +%s)

# 2) FORWARD 규칙
aws route53resolver create-resolver-rule --rule-type FORWARD \
  --domain-name corp.example.com --resolver-endpoint-id rslvr-out-xxx \
  --target-ips Ip=10.20.0.53,Port=53 Ip=10.20.0.54,Port=53 --creator-request-id $(date +%s)

# 3) EKS VPC 에 연결
aws route53resolver associate-resolver-rule --resolver-rule-id rslvr-rr-xxx --vpc-id vpc-xxx
```

- 멀티 계정이나 멀티 VPC 환경에서는 규칙을 **RAM 으로 공유**하고 각 VPC 에 연결합니다. 흔한 패턴은 인바운드/아웃바운드 엔드포인트를 네트워크 허브 VPC 에 한 번만 두는 것입니다.
- **비용**: 엔드포인트 ENI 시간당 요금과 질의량 요금이 붙습니다. 최신 단가는 [Route 53 요금](https://aws.amazon.com/route53/pricing/) 페이지에서 확인하세요. NodeLocal DNSCache 나 CoreDNS `cache` 를 쓰면 질의량이 줄어듭니다.

### 사내에서 클러스터 서비스 이름을 풀어야 할 때

`*.cluster.local` 은 클러스터 밖에 노출하지 않는 것이 원칙입니다. 사내 클라이언트가 클러스터 서비스를 이름으로 찾아야 한다면 다음 중 하나를 씁니다.

- **ExternalDNS → Route 53 PHZ**: LB 나 Ingress 이름을 PHZ 에 등록하고, 사내 DNS 는 인바운드 엔드포인트로 포워딩합니다.
- **ExternalDNS → 사내 DNS**(RFC2136 / Infoblox provider): 사내 DNS 에 직접 레코드를 씁니다. 온프렘 Ingress([10장](10-onprem-ingress.md))와 잘 맞습니다.

---

## 16.5 자주 겪는 문제

| 증상 | 원인 | 대응 |
|---|---|---|
| 하이브리드 Pod 의 외부 이름 해석이 느림 (수백 ms~초) | `ndots:5` + search 도메인 확장. 사내 search 도메인(`corp.example.com`)까지 붙어서 **질의 하나가 4~6개로 늘고**, 각각이 사내 DNS 나 WAN 을 왕복 | 외부 호출은 FQDN 끝에 `.` 붙이기, Pod `dnsConfig.options: ndots: "2"`, 하이브리드 노드 resolv.conf 의 search 줄이기 |
| 가끔 정확히 **5초** 지연 | UDP conntrack 레이스(A/AAAA 동시 질의) | `options single-request-reopen`(glibc), NodeLocal DNSCache(업스트림을 TCP 로) |
| 어떤 때는 되고 어떤 때는 NXDOMAIN | CoreDNS 레플리카마다 업스트림이 다름(16.3) | ③·④ 양방향 포워딩, 또는 Corefile 조건부 forward |
| 노드 조인 실패, `dial tcp: lookup ...eks.amazonaws.com` | 사내 DNS 가 EKS 프라이빗 엔드포인트를 못 풂 | 인바운드 엔드포인트로 조건부 포워딩 |
| ECR pull 이나 STS 가 인터넷으로 나감 | 사내 DNS 가 `*.amazonaws.com` 을 퍼블릭으로 해석 | 해당 서비스 도메인을 인바운드 엔드포인트로 포워딩 |
| EC2 쪽 CoreDNS 에서 `SERVFAIL`/드롭 (트래픽 폭증 시) | VPC 링크로컬 서비스(Resolver DNS + IMDS + NTP 합계)의 **ENI 당 1024 PPS 제한** | CoreDNS 레플리카를 여러 노드에 분산, `cache` 늘리기, NodeLocal DNSCache |
| CoreDNS `loop` 플러그인이 CrashLoop | 노드 resolv.conf 가 `127.0.0.53`(systemd-resolved stub) 을 가리킴 | kubelet `resolvConf` 를 `/run/systemd/resolve/resolv.conf` 로 지정 (노드 OS/nodeadm 설정 확인) |
| SNAT 모드에서 클라우드 Pod DNS 간헐 실패 | 폴백으로 온프렘 CoreDNS Pod IP 가 선택됨 | 16.3 "SNAT 모드라면" |

---

## 16.6 NodeLocal DNSCache

### 개념

각 노드에 DaemonSet 으로 캐시 DNS(CoreDNS 기반 `node-cache`)를 띄웁니다. Pod 는 **같은 노드의 캐시**에 먼저 묻습니다. 캐시에 없으면 `cluster.local` 은 CoreDNS 로, 나머지는 노드 업스트림으로 넘어갑니다.

```mermaid
flowchart LR
    subgraph NODE["노드 (EC2 또는 Hybrid)"]
        POD["Pod<br/>nameserver 169.254.20.10"]
        NLC["node-local-dns<br/>(hostNetwork DaemonSet)<br/>listen 169.254.20.10"]
    end
    CDNS["CoreDNS<br/>(kube-dns-upstream Service)"]
    UP["노드 업스트림<br/>(VPC Resolver / 사내 DNS)"]

    POD -- "UDP 53 (같은 노드)" --> NLC
    NLC -- "cluster.local (TCP)" --> CDNS
    NLC -- "그 외" --> UP
```

| 장점 | 하이브리드에서의 의미 |
|---|---|
| 노드 내부에서 캐시 히트 | 온프렘 Pod 의 반복 질의가 **WAN 을 타지 않음** |
| 업스트림을 TCP 로 | conntrack 레이스(5초 지연) 회피 |
| CoreDNS·VPC Resolver 질의량 감소 | 1024 PPS 제한과 Resolver 요금에 여유 |

### EC2 노드 (VPC CNI + kube-proxy)

Kubernetes 업스트림 매니페스트(`nodelocaldns.yaml`)를 그대로 쓸 수 있습니다. 기본 모드는 kube-proxy(iptables) 환경에서 다음처럼 동작합니다.

- 노드에 dummy 인터페이스를 만들고 `169.254.20.10` 과 **kube-dns ClusterIP** 를 둘 다 바인딩합니다.
- `NOTRACK` iptables 규칙으로 kube-dns IP 로 가는 트래픽을 **가로챕니다**.
- 그래서 kubelet `clusterDNS` 를 바꾸지 않아도 됩니다.

### 하이브리드 노드 (Cilium) – ⚠️ AWS 문서화 범위 밖

| 방식 | 동작 | 하이브리드에서 |
|---|---|---|
| **① kube-dns IP 가로채기** (업스트림 기본) | iptables 로 ClusterIP 를 가로챔 | **기대대로 동작하지 않을 가능성이 높음**. Cilium 은 KPR=false 에서도 Pod 에서 나가는 ClusterIP 트래픽을 **lxc TC 단계에서 eBPF 로 DNAT** 합니다([Advanced 03](advanced/03-ebpf-internals.md) 실측). 그래서 노드 iptables 에 닿기 전에 이미 CoreDNS Pod IP 로 바뀝니다. |
| **② 링크로컬 전용 + kubelet `clusterDNS` 변경** | node-cache 는 `169.254.20.10` 에서만 listen. kubelet 이 Pod resolv.conf 에 그 주소를 넣음 | 가장 단순한 후보. Pod → 링크로컬 → 호스트로 전달되는지 **PoC 필요** |
| **③ Cilium Local Redirect Policy** | Cilium 이 kube-dns 트래픽을 같은 노드의 node-cache Pod 로 eBPF 리다이렉트 | Cilium 공식 가이드 방식. 하지만 LRP 기능 활성화와 KPR 관련 설정이 필요하고, 이는 **AWS Cilium 지원 범위에 없음** |

방식 ② 를 쓸 때 NodeConfig 예시입니다(미검증).

```yaml
apiVersion: node.eks.aws/v1alpha1
kind: NodeConfig
spec:
  cluster:
    name: my-cluster
    region: ap-northeast-2
  kubelet:
    config:
      clusterDNS:
        - 169.254.20.10
  hybrid:
    ssm:
      activationCode: <code>
      activationId: <id>
```

> 주의
> - `clusterDNS` 를 바꾸면 **node-local-dns 가 죽은 노드에서는 Pod DNS 가 전부 실패**합니다. kube-dns IP 로 폴백하지 않습니다. DaemonSet 의 PriorityClass(`system-node-critical`)와 업그레이드 전략을 꼭 챙기세요.
> - node-cache 가 `cluster.local` 을 넘길 때 쓰는 **`kube-dns-upstream` Service 에도 `trafficDistribution: PreferClose`** 를 거세요. 그렇지 않으면 캐시 미스 때 WAN 너머 CoreDNS 로 갈 수 있습니다.
> - EC2 노드 그룹과 하이브리드 노드의 `clusterDNS` 를 **같은 방식으로 통일**해야 운영이 단순해집니다.
> - 하이브리드 노드에서 NodeLocal DNSCache 는 **AWS 문서에 없는 구성**입니다. 이 문서의 하이브리드 관련 내용은 Cilium 동작에서 추론한 것이며 실측하지 않았습니다. 도입 전에 PoC 로 검증하세요.

### 꼭 필요한가?

대부분은 **CoreDNS 양쪽 배치 + PreferClose + `cache` 튜닝 + ndots 조정**만으로 충분합니다. NodeLocal DNSCache 는 다음 경우에만 검토하세요.

- 노드당 Pod 와 QPS 가 높아 conntrack 레이스나 1024 PPS 제한이 실제로 관측될 때
- 온프렘 zone 의 CoreDNS 레플리카가 부족해서 캐시 미스가 WAN 을 타는 일이 잦을 때

---

## 16.7 설계 체크리스트

- [ ] 하이브리드 노드 resolv.conf 가 사내 DNS 를 가리키고, 사내 DNS 가 **EKS 엔드포인트, 사용 중인 VPC 엔드포인트, PHZ 도메인**을 인바운드 엔드포인트로 포워딩하는가
- [ ] EKS VPC 에 사내 도메인용 **아웃바운드 FORWARD 규칙**이 연결되어 있는가 (또는 Corefile 조건부 forward)
- [ ] 같은 이름을 EC2 CoreDNS 와 온프렘 CoreDNS 에 각각 물었을 때 **같은 답**이 나오는가
- [ ] CoreDNS 레플리카 ≥ zone 수, podAntiAffinity(hostname/zone) 적용
- [ ] Cilium `enable-service-topology=true`, 하이브리드 노드 zone 라벨, `kube-dns` PreferClose, EndpointSlice hints 확인
- [ ] SNAT 모드라면 클라우드 모든 AZ 에 CoreDNS
- [ ] 방화벽: 사내 DNS ↔ 인바운드/아웃바운드 엔드포인트 UDP/TCP 53, (Pod CIDR 라우팅 시) 클라우드 ↔ 온프렘 CoreDNS Pod UDP/TCP 53
- [ ] 대용량 응답을 고려해 **TCP 53** 도 허용하고 VPN MTU/MSS 를 점검했는가

## 16.8 점검 명령

```bash
# Pod 의 resolv.conf (nameserver/search/ndots)
kubectl exec -it <pod> -- cat /etc/resolv.conf

# 노드 위치별 CoreDNS 확인
kubectl get pod -n kube-system -l k8s-app=kube-dns -o wide

# 특정 CoreDNS 레플리카에 직접 질의 → 레플리카 간 답 비교
kubectl run dnsutil --rm -it --image=registry.k8s.io/e2e-test-images/agnhost:2.39 \
  --overrides='{"spec":{"nodeSelector":{"eks.amazonaws.com/compute-type":"hybrid"}}}' -- \
  sh -c 'for ip in <coredns-pod-ip-1> <coredns-pod-ip-2>; do nslookup sts.ap-northeast-2.amazonaws.com $ip; done'

# CoreDNS 로그에 질의 기록 (Corefile 에 log 플러그인 임시 추가 후)
kubectl logs -n kube-system -l k8s-app=kube-dns -f

# Hubble 로 DNS 흐름 확인 (DNS visibility 정책이 있을 때 – Advanced 01 참고)
kubectl -n kube-system exec ds/cilium -- hubble observe --protocol dns --last 50

# 하이브리드 노드에서 사내 DNS → EKS 엔드포인트 해석 확인 (프라이빗 IP 가 나와야 함)
dig +short <cluster-endpoint-host>
```

## 참고

- [Configure add-ons for hybrid nodes – CoreDNS replicas / Service Traffic Distribution](https://docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-webhooks.html)
- [Route 53 Resolver – 온프렘과 VPC 간 DNS 질의 해석](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/resolver.html)
- [VPC DNS 할당량 (1024 PPS)](https://docs.aws.amazon.com/vpc/latest/userguide/AmazonDNS-concepts.html)
- [Kubernetes – NodeLocal DNSCache](https://kubernetes.io/docs/tasks/administer-cluster/nodelocaldns/)
- [Cilium – Local Redirect Policy (node-local DNS 예시)](https://docs.cilium.io/en/stable/network/kubernetes/local-redirect-policy/)
- [Kubernetes – Service Traffic Distribution](https://kubernetes.io/docs/concepts/services-networking/service/#traffic-distribution)
