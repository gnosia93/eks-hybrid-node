# EKS Hybrid Nodes 핸즈온 워크샵

이 워크샵에서는 **AWS 계정 하나만으로** EKS Hybrid Nodes 의 전체 흐름을 직접 구성해 봅니다.
실제 온프레미스 대신 **별도 VPC 를 "가상 데이터센터"**로 쓰고, **Transit Gateway 를 VPN/Direct Connect 대용**으로 씁니다.

> ⚠️ 하이브리드 노드로 EC2 를 사용하는 것은 **학습용**입니다. 프로덕션에서는 실제 온프레미스/엣지 서버를 사용하세요.

## 실습 아키텍처

```mermaid
flowchart LR
    U["실습자 터미널<br/>terraform · kubectl · helm · aws"]
    subgraph EKSVPC["EKS VPC 10.0.0.0/16"]
        CP["EKS 컨트롤 플레인<br/>(Public 엔드포인트)"]
        MNG["클라우드 노드 x2<br/>VPC CNI · CoreDNS · LBC"]
        ALB["ALB (Lab 06)"]
    end
    TGW(("Transit Gateway<br/>= VPN/DX"))
    subgraph ONP["가상 온프레미스 VPC 10.80.0.0/16"]
        N1["onprem-node-1<br/>Ubuntu 22.04"]
        N2["onprem-node-2<br/>Ubuntu 22.04"]
        EICE["EC2 Instance Connect<br/>Endpoint"]
    end
    U -->|kubectl| CP
    U -->|SSH tunnel| EICE --> N1 & N2
    EKSVPC --- TGW --- ONP
    NAT["NAT GW (EKS VPC)"]
    ONP -->|"0.0.0.0/0 via TGW<br/>(중앙 집중 egress)"| NAT -->|"443: EKS API, SSM, ECR"| CP
```

| 항목 | 값 |
|---|---|
| 리전 | `ap-northeast-2` (변수로 변경 가능) |
| EKS VPC | 10.0.0.0/16 |
| Remote Node Network | 10.80.0.0/16 |
| Remote Pod Network | 10.85.0.0/16 (Cilium cluster-pool, 노드당 /25) |
| 하이브리드 노드 | Ubuntu 22.04, t3.large × 2, IAM 프로파일 없음 / 퍼블릭 IP 없음 |
| 자격증명 | SSM 하이브리드 활성화 |
| CNI | Cilium (하이브리드), VPC CNI (클라우드) |

## ⚠️ 이 워크샵에서 테스트할 수 없는 부분

실제 온프레미스 장비와 WAN 회선이 없기 때문에 아래 항목은 **구조만 같고 동작은 검증되지 않습니다**:

- **Site-to-Site VPN / Direct Connect 첨부** → TGW **VPC 첨부**로 대체
- **엣지 라우터 ↔ AWS 구간 BGP** (VPN/DX 위 BGP) → TGW **정적 라우트**로 대체
  - 노드 ↔ 온프레미스 라우터 구간의 **Cilium BGP Control Plane** 은 [Lab 09-1](labs/09-1-bgp-frr.md) 에서 오픈소스 라우터(FRRouting)로 테스트할 수 있습니다
- **DX ↔ VPN 페일오버, ECMP**
- **실제 WAN 특성**: 지연, 대역폭 제한, IPsec MTU(≈1400)
- **Private 엔드포인트 + 사내 DNS 포워딩**, 사내 방화벽/프록시/SSL Inspection
- **온프레미스 LB** (Cilium LB IPAM L2, MetalLB), **IAM Roles Anywhere**

항목별 이유와 실환경 검증 방법: [docs/08 8.9](../docs/08-transit-gateway.md#89-워크샵에서-테스트할-수-없는-부분), 연결 방식 비교: [docs/09](../docs/09-connectivity-vpn-vs-dx.md)

## ✅ 테스트 결과 (2026-12-15, ap-northeast-2)

Lab 00~08 전체를 실제 AWS 계정에서 처음부터 끝까지 실행해 검증했습니다.

| 구성요소 | 버전 |
|---|---|
| EKS | 1.35 (kubelet v1.35.11-eks) |
| 하이브리드 노드 OS | Ubuntu 22.04.5 (커널 6.8), containerd 2.2.1 |
| nodeadm | latest (2026-12-15 시점) |
| Cilium | AWS 빌드 차트 1.18.5-0 |
| AWS Load Balancer Controller | v3.8.0 |

| 검증 항목 | 결과 |
|---|---|
| TGW 라우팅 (propagated/static), 중앙 집중 egress | ✅ |
| SSM 하이브리드 활성화 → nodeadm 조인 | ✅ |
| 컨트롤 플레인 → kubelet(10250) via TGW (logs/exec) | ✅ |
| Cilium 설치 → 노드 Ready, 노드별 PodCIDR | ✅ |
| 클라우드 ↔ 온프레미스 Pod 통신 (Service / Pod IP) | ✅ |
| ALB → 온프레미스 Pod IP 타깃 (AZ=all) | ✅ |
| Pod CIDR 라우트 누락 실험 | ✅ (Pod 경로 실패, kubelet 경로 유지) |
| 회선 단절 실험 | ✅ (48초 후 NotReady, Pod 은 계속 응답, 복구 11초) |
| drain → uninstall(SSM 등록 해제) → 재조인 | ✅ |
| 리소스 정리 | ✅ |

### ✅ Lab 09 테스트 결과 (2026-12-17, ap-northeast-2)

| 모드 | 전환 → 측정 → static 원복 | 결과 |
|---|---|---|
| ① BGP (FRRouting 8.1 ↔ Cilium BGP, `cilium.io/v2`) | ✅ | 1~7 ✅, 광고 철회·노드 장애 철회(약 8초) 확인 |
| ② Static | ✅ | 1~7 ✅ (기준선) |
| ③ VXLAN gateway (차트 1.0.0, Cilium 1.18.8-1 VTEP) | ✅ | 1~7 ✅, 페일오버 약 1~2초 |
| ④ 라우팅 안 함 | ✅ | 1·2·3·7 ❌ / 4·5·6 ✅ (예상과 일치) |

2차 전체 재실행 (2026-12-17, Lab 00 → 09 → 08, 문서 코드 블록을 그대로 zsh 에서 실행): 위 결과 재현. 추가로 수정한 사항: Lab 03 scp 호스트 키 프롬프트(`StrictHostKeyChecking=accept-new`), Lab 05 원복이 patch 한 사이트 셀렉터를 지우지 못함, Lab 07 진단 블록의 `<mi-...>` placeholder 가 zsh 문법 오류, Lab 01 IMDS 확인 줄이 아무것도 출력하지 않음, 09-1 고정 neighbor 블록에 노드 IP 하드코딩, 09-4 SNAT 확인 블록이 한 터미널에서 순서대로 실행되지 않음. Lab 08 의 gateway 모드 정리 분기도 검증.

3차 전체 재실행 (2026-12-17, 단일 러너 스크립트로 Lab 00 → 07 → 09-1~4 → 08 을 무수정 실행): 4개 모드 결과 매트릭스, BGP 광고 철회/복구·노드 장애(약 4~8초)·dynamic vs static neighbor(7/150 vs 0/150 실패), 게이트웨이 페일오버(52회 중 2회 실패) 모두 재현. 추가로 수정한 사항: 이전 destroy 로 `deleted` 상태인 TGW 가 같은 Name 태그로 남아 있으면 TGW 라우트 테이블 조회(Lab 01·09-2, docs/08)가 삭제된 TGW 를 집어 실패 → `Name=state,Values=available` 필터 추가. 09-3 tcpdump 가 하이브리드 노드 간 Cilium 오버레이 패킷으로 채워져 게이트웨이(VNI 2) 패킷이 안 보일 수 있음 → `net 10.0.0.0/16` 필터 추가.

테스트 중 발견해 수정한 사항: Cilium 버전 업그레이드 시 `--reuse-values` 가 구버전 이미지 태그를 유지해 VTEP fatal(CrashLoop) → `--reset-then-reuse-values` 로 변경, gateway Lease holder 가 Pod 가 아닌 노드 이름, gateway 이미지에 `ip` 명령 없음, JMESPath 백틱 리터럴(`` `10.85` `` 이 숫자로 해석) 수정, dynamic BGP neighbor 는 Graceful Restart 로 경로가 유지되지 않음(고정 neighbor 비교 실험 추가), nginx 이미지에 `nc` 없음.

테스트 중 발견해 수정한 사항: Hybrid Role 에 `eks:ListAccessEntries` 추가(최신 nodeadm 사전 검증), Service CIDR 명시(172.16.0.0/16), AWS 빌드 Cilium 차트로 변경, NAT 를 EKS VPC 하나로 통합(EIP 한도 대응), zsh 호환 명령(단어 분리·배열 인덱스), `crictl` → `ctr`, busybox TLS 한계 → `nc` 사용.

## 랩 구성 (약 2.5 ~ 3시간)

| Lab | 내용 | 소요 |
|---|---|---|
| [Lab 00](labs/00-prerequisites.md) | 사전 준비 (도구, 권한) | 10분 |
| [Lab 01](labs/01-deploy-infra.md) | Terraform 으로 EKS + 가상 온프레미스 + TGW 배포, 네트워크 확인 | 30분 |
| [Lab 02](labs/02-credentials.md) | Hybrid Nodes IAM Role · Access Entry 확인, SSM 하이브리드 활성화 생성 | 10분 |
| [Lab 03](labs/03-join-nodes.md) | nodeadm 으로 온프레미스 서버를 클러스터에 조인 | 20분 |
| [Lab 04](labs/04-cni-cilium.md) | Cilium 설치, Pod CIDR 라우팅 구성 → 노드 Ready | 20분 |
| [Lab 05](labs/05-workloads.md) | 하이브리드/클라우드 워크로드 배치, 크로스 환경 통신 | 20분 |
| [Lab 06](labs/06-load-balancing.md) | AWS Load Balancer Controller + ALB → 온프레미스 Pod | 25분 |
| [Lab 07](labs/07-day2-operations.md) | Day-2: 관측·트러블슈팅, drain/업그레이드, 노드 제거·재조인, 단절 시뮬레이션 | 25분 |
| [Lab 09](labs/09-routing-modes.md) | (선택, Lab 08 전에) **Pod 네트워크 라우팅 4가지 방식 비교**: [① BGP(FRR)](labs/09-1-bgp-frr.md) · [② Static](labs/09-2-static.md) · [③ VXLAN gateway](labs/09-3-vxlan-gateway.md) · [④ 라우팅 안 함](labs/09-4-no-routing.md) | 90분 |
| [Lab 08](labs/08-cleanup.md) | 리소스 정리 | 15분 |

## 예상 비용

시간당 대략 **USD 0.5 ~ 0.8** (EKS 클러스터, TGW 첨부 2개, NAT GW 1개, EC2 4대, 하이브리드 노드 vCPU 요금, ALB 포함 / 리전·시점에 따라 다름).
Lab 09 의 추가 리소스는 모드를 켠 동안만 과금됩니다: bgp 모드 FRR 라우터 t3.small(≈ USD 0.03/h), gateway 모드 게이트웨이 노드 t3.medium × 2(≈ USD 0.11/h).
**실습이 끝나면 반드시 [Lab 08](labs/08-cleanup.md) 로 정리**하세요.

## 디렉터리

```
workshop/
├── terraform/       # 인프라 코드 (VPC x2, TGW, EKS, IAM, 가상 온프레미스 서버)
│                    #   routing-modes.tf: pod_routing_mode 별 리소스 (FRR 라우터, gateway IAM)
├── scripts/         # env.sh, SSM 활성화, 노드 조인, Pod 라우트, 연결성 테스트, 정리 스크립트
├── manifests/       # Cilium values/BGP, 데모 앱, ALB Ingress
└── labs/            # 단계별 실습 가이드
```

이론 자료는 [../docs](../docs) 를 참고하세요.
