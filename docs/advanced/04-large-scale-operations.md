# A4. 대규모 · 멀티 사이트 운영

노드 수십 대·사이트 1곳의 PoC 와, 노드 수백 대·사이트 수십 곳의 운영은 설계 기준이 다릅니다. 이 문서는 규모가 커질 때 먼저 부딪히는 결정들을 정리합니다.

## A4.1 클러스터를 몇 개로 나눌까

| 전략 | 구성 | 장점 | 단점 |
|---|---|---|---|
| **사이트 여러 곳 → 클러스터 1개** | 공장 A·B·C 노드가 한 클러스터 | 관리 대상 하나, 워크로드 이동 쉬움 | 장애·업그레이드 영향 범위(blast radius) 큼, 사이트별 Pod 대역 분리 어려움 |
| **사이트별 클러스터** | 공장마다 클러스터 | 장애 격리, 사이트 단위 업그레이드, 사이트별 CIDR·요약 경로 쉬움 | 클러스터 수만큼 관리 (GitOps·자동화 필수), 클러스터 시간 요금 증가 |
| **사이트 그룹별 클러스터** | 지역·규모별로 묶음 | 위 두 방식의 절충 | 그룹 기준 설계 필요 |

**판단 기준**

- **Pod 대역 요약이 필요한가?** AWS 지원 IPAM 은 클러스터 단위 풀(cluster-pool)이라, 한 클러스터 안에서 사이트별로 연속된 Pod 대역을 보장하기 어렵습니다. 사이트별 BGP 요약([A2.3](02-bgp-operations.md))이 필요하면 **사이트별 클러스터**가 단순합니다.
- **사이트 간 워크로드 이동이 잦은가?** 잦다면 하나의 클러스터가 편합니다.
- **사이트별 회선 단절이 흔한가?** 흔하다면 한 사이트 문제(예: 노드 대량 Unknown)가 클러스터 전체 운영에 영향을 주지 않게 분리합니다.

## A4.2 한 클러스터 안의 멀티 사이트 구성

| 항목 | 설정 |
|---|---|
| 사이트 식별 | 노드 레이블 `topology.kubernetes.io/zone=site-a` (NodeConfig 의 kubelet 플래그로 지정) |
| 스케줄링 | `topologySpreadConstraints`, nodeAffinity 로 사이트 고정·분산 |
| 사이트 내 트래픽 | Service 에 `trafficDistribution: PreferClose` – 같은 사이트 백엔드 우선 |
| DNS | 사이트마다 CoreDNS 레플리카 (사이트 단절 시에도 사이트 내 이름 해석) |
| BGP | `CiliumBGPClusterConfig` 를 사이트별 nodeSelector 로 나눠 사이트 라우터와만 피어링 |
| 방화벽 | 사이트별 Remote Node CIDR 을 모두 등록, 방화벽 매트릭스도 사이트별 |

## A4.3 업그레이드 전략

### 순서

```
① EKS 컨트롤 플레인 업그레이드 (한 번에 마이너 1단계)
② 애드온 (CoreDNS, kube-proxy, Pod Identity Agent 등) 호환 버전으로
③ Cilium (AWS 지원 버전 범위 안에서, 마이너 1단계씩, preflight 확인)
④ 하이브리드 노드 (사이트·노드 그룹 단위로 웨이브)
```

- **버전 차이 허용 범위:** Kubernetes 1.28 부터 kubelet 은 API 서버보다 **최대 3 마이너 버전 낮아도** 됩니다. 그래서 컨트롤 플레인을 먼저 올리고 노드는 일정 기간에 걸쳐 따라가는 운영이 가능합니다. 다만 EKS 지원 기간과 애드온 호환성은 별도로 확인합니다.
- **Cilium 과 Kubernetes 호환:** Cilium 버전별 지원 Kubernetes 범위와 AWS 지원 Cilium 버전(v1.17.x/v1.18.x 등)을 동시에 만족해야 합니다.

### 노드 업그레이드 방식

| 방식 | 절차 | 적합 |
|---|---|---|
| **In-place** | `kubectl cordon/drain` → `nodeadm upgrade <버전> -c file://nodeConfig.yaml` → uncordon | 물리 서버, 재설치가 부담될 때 |
| **교체 (rolling replace)** | 새 OS 이미지로 새 노드 조인 → 기존 노드 drain → `nodeadm uninstall` → `kubectl delete node` | VM 환경, 이미지 기반 운영 |

**웨이브 운영**

1. 카나리 노드 1~2대 → 하루 관찰
2. 사이트 하나 전체 → 관찰
3. 나머지 사이트를 그룹으로

- 워크로드에 **PodDisruptionBudget** 을 설정해 drain 이 서비스를 한꺼번에 내리지 않게 합니다.
- BGP 를 쓰면 drain 후 정상 종료로 경로가 바로 빠지는지, Graceful Restart 가 동작하는지 확인합니다([A2.4](02-bgp-operations.md)).

## A4.4 용량 계획

| 영역 | 규모가 커질 때 문제 | 대응 |
|---|---|---|
| **Pod IP 풀** | 풀 소진 시 새 노드가 PodCIDR 을 못 받음 | `노드 수 × 블록 크기` 로 여유 있게. AWS 는 배포 후 풀·마스크 변경을 권장하지 않음 |
| **회선 대역폭** | 이미지 Pull·로그·메트릭이 VPN/DX 를 채움 | 사내 레지스트리 미러 또는 ECR Pull Through Cache, 로그 필터링·샘플링 |
| **AWS 경로 한도** | 노드별 /25 재광고 시 DX/VPN 한도 초과 | 요약 경로 ([A2.3](02-bgp-operations.md)) |
| **컨트롤 플레인 부하** | 노드·Pod 증가 → watch 트래픽 증가 (Cilium 의 CiliumEndpoint 등 CRD 포함) | 불필요한 컨트롤러 정리, Cilium 의 확장성 관련 옵션은 버전 문서 확인 |
| **관측성** | 메트릭 카디널리티·전송량 폭증 | 사이트별 수집 에이전트 + `remote_write`, 레이블 정리, 수집 주기 조정 |
| **SSM 하이브리드 활성화** | 관리형 인스턴스 1,000대 초과 | 고급 인스턴스 티어(유료) 또는 IAM Roles Anywhere |

## A4.5 회선 단절을 전제로 한 설계

사이트가 많아지면 **어딘가는 항상 끊겨 있다**고 가정해야 합니다.

| 항목 | 설계 |
|---|---|
| 축출 | 단절에 민감한 워크로드는 `tolerationSeconds`(unreachable) 상향 |
| 이미지 | `imagePullPolicy: IfNotPresent` + 사이트 내 미러 |
| 인증서·자격증명 | 만료 전 충분한 갱신 여유 (단절 중 갱신 불가) |
| 배포 | 단절 중에는 배포·스케일 불가 → 피크 대비 레플리카 여유 |
| 복구 | 재연결 후 상태 재동기화 확인 절차, Game Day 로 정기 연습 |

## A4.6 운영 자동화 – 사이트가 늘면 필수

- **[GitOps**(Argo CD, Flux)](https://wikidocs.net/298486): 클러스터·사이트별 설정을 Git 으로 관리하고 차이를 자동 감지
- **노드 조인 자동화**: OS 이미지 + NodeConfig 템플릿 + 자격증명(SSM 활성화 코드 / 인증서) 배포 자동화
- **정책 일괄 적용**: NetworkPolicy·Pod Security 기준을 모든 클러스터에 동일하게
- **인벤토리**: 노드별 사이트·랙·PodCIDR·OS·nodeadm 버전을 한 곳에서 조회
