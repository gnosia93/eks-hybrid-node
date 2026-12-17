# Lab 09. Pod 네트워크 라우팅 4가지 방식 비교 (선택)

## 목표
- 하이브리드 노드 Pod CIDR 을 VPC 에 연결하는 4가지 방식을 **같은 환경에서 바꿔가며** 직접 확인
- 방식마다 **무엇이 되고 무엇이 안 되는지**를 같은 테스트 스크립트로 측정
- 고객 환경(네트워크팀 협조 가능 여부, 성능, 운영 부담)에 맞는 방식을 고르는 기준 이해

> Lab 07 까지 끝난 상태(static 모드 + 데모 앱 + ALB)에서 시작합니다. 각 서브 랩은 **static 에서 시작해 static 으로 돌아오므로** 순서와 상관없이 골라서 진행할 수 있습니다. 실습이 끝나면 [Lab 08](08-cleanup.md) 로 정리합니다.

| 서브 랩 | 방식 | README 분류 | 핵심 구성 | 소요 |
|---|---|---|---|---|
| [09-1](09-1-bgp-frr.md) | **BGP** | 1. Direct Routing | 가상 온프레미스 라우터(FRRouting EC2) ↔ Cilium BGP | 30분 |
| [09-2](09-2-static.md) | **Static** | 1. Direct Routing | VPC 라우트 테이블에 노드별 PodCIDR 정적 라우트 (Lab 04 방식) | 10분 |
| [09-3](09-3-vxlan-gateway.md) | **VXLAN (Hybrid Nodes gateway)** | 2. Overlay Gateway | VPC 안의 게이트웨이 EC2 2대 ↔ 하이브리드 노드 VXLAN 터널 | 40분 |
| [09-4](09-4-no-routing.md) | **라우팅 안 함** | 3. Node-level Masquerade | Pod CIDR 을 어디에도 등록하지 않음, Pod 트래픽은 노드 IP 로 SNAT | 15분 |

## 1. 네 방식 한눈에 보기

```mermaid
flowchart LR
    subgraph AWS["EKS VPC 10.0.0.0/16"]
        C["클라우드 Pod / 컨트롤 플레인 / ALB"]
        GW["(gateway) 게이트웨이 노드 x2"]
    end
    TGW(("TGW<br/>= VPN/DX"))
    subgraph ONP["가상 온프레미스 VPC 10.80.0.0/16"]
        R["(bgp) FRR 라우터<br/>10.80.1.250"]
        N["하이브리드 노드<br/>Pod 10.85.x.x"]
    end
    C -- "static/bgp: 10.85/16 → TGW" --> TGW
    TGW -- "static: /25 → 노드 (정적)" --> N
    TGW -- "bgp: /16 → FRR" --> R -- "BGP 로 학습한 /25 → 노드" --> N
    C -- "gateway: 10.85/16 → 게이트웨이 ENI" --> GW == "VXLAN UDP 8472<br/>(바깥 주소 = 노드 IP)" ==> N
```

| 비교 | Static | BGP | VXLAN gateway | 라우팅 안 함 |
|---|---|---|---|---|
| 온프레미스 라우터에 Pod CIDR 등록 | 정적 라우트 (노드마다) | BGP 피어링 (한 번) | **불필요** | 불필요 |
| 노드 추가/교체 시 | 라우트 수동 갱신 | **자동** | **자동** | - |
| 클라우드 → 하이브리드 Pod | ✅ | ✅ | ✅ | ❌ |
| 하이브리드 노드에서 웹훅 실행 | ✅ | ✅ | ✅ | ❌ |
| ALB/NLB IP 타깃 | ✅ | ✅ | ✅ | ❌ |
| 추가 인프라 | 없음 | 라우터 (고객 장비) | EC2 2대 (gateway) | 없음 |
| 대역폭 상한 | 회선 | 회선 | **Active 게이트웨이 1대** | 회선 |
| MTU | 그대로 | 그대로 | VXLAN 50바이트 감소 | 그대로 |
| 암호화 | 회선에 따름 | 회선에 따름 | 터널 자체는 평문 (VPN/MACsec 필요) | 회선에 따름 |
| CNI 제약 | 없음 | BGP 지원 CNI | **EKS Cilium + VTEP 만** | 없음 |

## 2. 모드 전환 방법

모드는 Terraform 변수 하나로 바꿉니다. 기본값은 `static` 이라 기존 Lab 01~08 은 그대로 동작합니다.

```bash
terraform -chdir=workshop/terraform apply -var pod_routing_mode=<static|bgp|gateway|none>
source workshop/scripts/env.sh     # POD_ROUTING_MODE 등 환경 변수 갱신
```

| 모드 | Terraform 이 바꾸는 것 | 사람이 할 것 |
|---|---|---|
| `static` | TGW 10.85/16 → onprem 첨부, EKS RT 10.85/16 → TGW | `add-pod-routes.sh` (온프레미스 RT 에 /25 → 노드) |
| `bgp` | static 과 같음 + **FRR 라우터 EC2** + 온프레미스 RT 10.85/16 → FRR | Cilium BGP 활성화, `remove-pod-routes.sh` |
| `gateway` | TGW·EKS RT 의 10.85 라우트 **삭제** + **gateway 노드 그룹 2대** + IAM 정책 | Cilium VTEP, gateway Helm 설치, `remove-pod-routes.sh` |
| `none` | TGW·EKS RT 의 10.85 라우트 **삭제** | `remove-pod-routes.sh` |

> ⚠️ `-var pod_routing_mode=...` 없이 `terraform apply` 를 다시 실행하면 **static 으로 되돌아갑니다**. 한 모드에 오래 머물 거라면 `export TF_VAR_pod_routing_mode=bgp` 처럼 환경 변수로 고정하세요.

> 💡 `add-pod-routes.sh` 는 static 모드에서만 동작합니다. 다른 모드에서 /25 라우트를 넣으면 longest-prefix 매칭으로 BGP/gateway 경로보다 우선해 실험 결과가 틀어지기 때문입니다.

## 3. 공통 측정 도구

모든 서브 랩에서 같은 스크립트로 결과를 측정합니다.

```bash
source workshop/scripts/env.sh
./workshop/scripts/test-pod-routing.sh
```
```
POD_ROUTING_MODE=static  (cloud-client=10.0.1.57, onprem-web=10.85.0.12 @ node 10.80.1.10)

| #  | 경로                                          | 의미                               | 결과 |
| -- | --------------------------------------------- | ---------------------------------- | ---- |
| 1  | 클라우드 Pod -> Service(onprem-web)            | Service 엔드포인트가 하이브리드 Pod | ✅ |
| 2  | 클라우드 Pod -> 하이브리드 Pod IP               | Pod CIDR 이 VPC 에서 라우팅되는가   | ✅ |
| 3  | 컨트롤 플레인 -> 하이브리드 Pod IP              | 하이브리드 노드에서 웹훅 실행 가능? | ✅ |
| 4  | 컨트롤 플레인 -> kubelet (exec/logs)           | 노드 IP 경로 (모든 모드에서 필요)   | ✅ |
| 5  | 하이브리드 Pod -> 클라우드 Pod IP               | 아웃바운드 (SNAT 또는 터널)         | ✅ (refused=도달) |
| 6  | 클라우드 Pod -> 노드 IP:NodePort               | (onprem-web-np Service 없음)       | - |
| 7  | ALB -> 하이브리드 Pod IP (IP 타깃)             | 타깃 상태 반영까지 1~3분 걸릴 수 있음 | ✅ |
```

- 3번은 `kubectl get --raw .../pods/<pod>:80/proxy/` 로 **API 서버가 Pod IP 로 직접 접속**하는지 봅니다. 웹훅, `metrics-server` 같은 API Aggregation 이 같은 경로를 씁니다.
- 7번(ALB)은 타깃 헬스체크가 반영되기까지 1~3분 걸립니다. 모드를 바꾼 직후에는 잠시 기다렸다 다시 측정하세요.

### 결과 매트릭스 (실측 2026-12-17, ap-northeast-2, EKS 1.35)

| # | 경로 | static | bgp | gateway | none |
|---|---|---|---|---|---|
| 1 | 클라우드 Pod → Service | ✅ | ✅ | ✅ ¹ | ❌ |
| 2 | 클라우드 Pod → 하이브리드 Pod IP | ✅ | ✅ | ✅ | ❌ |
| 3 | 컨트롤 플레인 → 하이브리드 Pod IP (웹훅) | ✅ | ✅ | ✅ | ❌ |
| 4 | 컨트롤 플레인 → kubelet | ✅ | ✅ | ✅ | ✅ |
| 5 | 하이브리드 Pod → 클라우드 Pod | ✅ | ✅ | ✅ | ✅ (노드 IP 로 SNAT) |
| 6 | 클라우드 Pod → 노드 IP:NodePort | ✅ | ✅ | ✅ | ✅ |
| 7 | ALB → 하이브리드 Pod IP | ✅ | ✅ | ✅ | ❌ |

¹ gateway 모드에서는 VPC CNI 의 `AWS_VPC_K8S_CNI_EXCLUDE_SNAT_CIDRS` 에 Pod CIDR 을 넣은 상태로 측정했습니다 (09-3 에서 설정).

- 측정 환경: EKS Cilium 1.18.5-0 (static/bgp/none), 1.18.8-1 + VTEP (gateway), FRRouting 8.1, Hybrid Nodes gateway 차트 1.0.0
- 6번(NodePort)은 09-4 에서 `onprem-web-np` Service 를 만든 상태에서만 측정했습니다. 노드 IP 는 모든 모드에서 라우팅되므로 다른 모드에서도 동작합니다.

| 실험 | 측정값 |
|---|---|
| BGP: 노드 장애(TCP 179 차단) → 라우터에서 경로 철회 | 약 7~8초 (hold 9초) |
| BGP: Cilium agent 재시작 중 요청 실패 (0.5초 간격 150회) | dynamic neighbor 6회 (약 9초) / 고정 neighbor 0회 |
| gateway: 리더 Pod 삭제 → 페일오버 중 요청 실패 (0.5초 간격 80회) | 1회 (약 1~2초) |
| gateway: 2MB 응답 (Pod IP 직접 / ALB) | 정상 |

> 각 서브 랩 끝에서 측정 결과를 이 표와 비교해 보세요. 다르면 해당 랩의 트러블슈팅 표를 확인합니다.

## 4. 어떤 방식을 고를까

```mermaid
flowchart TD
    Q1{"클라우드/컨트롤 플레인 →<br/>하이브리드 Pod 인바운드가 필요한가?<br/>(웹훅, ALB IP 타깃, 크로스 Pod 호출)"}
    Q1 -- 아니오 --> NONE["라우팅 안 함<br/>(웹훅은 클라우드 노드에서 실행)"]
    Q1 -- 예 --> Q2{"네트워크팀이 Pod CIDR 을<br/>온프레미스 라우터에 넣어 줄 수 있나?"}
    Q2 -- 아니오 --> GW["VXLAN gateway<br/>(EC2 2대, 대역폭 = gateway 1대)"]
    Q2 -- 예 --> Q3{"노드가 자주 늘고 줄거나<br/>규모가 큰가?"}
    Q3 -- 예 --> BGP["BGP (Cilium BGP ↔ ToR)<br/>AWS 권장"]
    Q3 -- "아니오 (소규모·고정)" --> STATIC["Static route"]
```

- GPU 클러스터처럼 클라우드 ↔ 온프레미스 Pod 사이에 대용량 트래픽이 많으면 **BGP/Static(Direct Routing)** 이 유리합니다. gateway 는 모든 트래픽이 Active 게이트웨이 1대를 지나갑니다.
- PoC 는 **라우팅 안 함** 또는 **gateway** 로 네트워크팀 작업 없이 시작하고, 운영 전환 때 BGP 로 옮기는 단계적 접근이 흔합니다 ([network-requirements-specification.md](../../network-requirements-specification.md)).

## 5. 비용 (추가분, 대략)

| 모드 | 추가 리소스 | 시간당 |
|---|---|---|
| bgp | FRR 라우터 t3.small × 1 | ≈ USD 0.03 |
| gateway | gateway 노드 t3.medium × 2 | ≈ USD 0.11 |
| static / none | 없음 | 0 |

---
시작: [Lab 09-1. BGP (FRRouting 라우터 + Cilium BGP)](09-1-bgp-frr.md)
