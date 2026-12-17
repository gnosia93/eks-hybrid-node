# 06. 운영 (애드온, 관측성, 스토리지, 장애 대응)

## 6.1 EKS 애드온 / 주요 컴포넌트 호환성

| 컴포넌트 | 하이브리드 노드 | 비고 |
|---|---|---|
| kube-proxy | ✅ | EKS 애드온 그대로 |
| CoreDNS | ✅ | 클라우드/하이브리드 양쪽 배치 권장 |
| Amazon VPC CNI | ❌ | 하이브리드 노드 자동 제외, Cilium/Calico 사용 |
| EKS Pod Identity Agent | ✅ (구성 필요) | 하이브리드 DaemonSet 활성화 + NodeConfig `enableCredentialsFile: true` |
| CloudWatch Observability (Container Insights) | ✅ | `RUN_WITH_IRSA` env 추가 필요, 노드 레벨 메트릭 미지원(IMDS 의존), 오퍼레이터 웹훅은 Pod CIDR 라우팅 필요 |
| ADOT (OpenTelemetry) | ✅ | |
| EKS Node Monitoring Agent | ✅ | 노드 헬스 이슈 탐지 |
| AWS Load Balancer Controller | ✅ (클라우드 노드에서 실행 권장) | IP 타깃은 Pod CIDR 라우팅 필요 |
| cert-manager, external-dns, metrics-server | ✅ | 웹훅/APIService 는 라우팅 조건 확인 |
| EBS CSI / EFS CSI | ❌ | 온프레미스 스토리지 CSI 사용 |
| FSx CSI | ✅ | v1.7.0-eksbuild.1 이상 |
| Karpenter / Cluster Autoscaler | ❌ | 하이브리드 노드 자동 프로비저닝 없음 |
| GPU | ✅ | NVIDIA 드라이버 + GPU Operator 또는 device plugin |

> 정확한 지원 목록은 *Configure add-ons for hybrid nodes* 문서 확인.

## 6.2 관측성

```mermaid
flowchart LR
    subgraph HN["Hybrid Nodes"]
        CWA["CloudWatch Agent / Fluent Bit"]
        OTEL["ADOT Collector"]
        NMA["Node Monitoring Agent"]
    end
    CWA -->|443| CWL["CloudWatch Logs / Container Insights"]
    OTEL -->|443| AMP["Amazon Managed Prometheus"]
    AMP --> AMG["Amazon Managed Grafana"]
    NMA --> EV["Node Conditions / Events"]
    CP["EKS 컨트롤 플레인 로그<br/>(api, audit, authenticator)"] --> CWL
```

- **컨트롤 플레인 로그**를 활성화하세요 (`authenticator` 로그는 노드 인증 실패 분석에 필수)
- 하이브리드 노드 메트릭/로그를 CloudWatch 로 보낼 경우 AWS 문서 방식은 CloudWatch Observability 애드온에 `RUN_WITH_IRSA` 를 설정하고 **IRSA/Pod Identity 로 `CloudWatchAgentServerPolicy` 를 부여**하는 것입니다 (Hybrid Role 에 앱 권한을 붙이는 것은 지양)
- 기존 사내 모니터링(Prometheus, Zabbix, ELK)을 계속 쓰는 것도 가능 – 이 경우 리전 전송 비용 없음
- 콘솔: EKS 콘솔 → Compute 탭에서 하이브리드 노드 확인, Systems Manager → Fleet Manager 에서 `mi-` 인스턴스 확인

## 6.3 스토리지

| 요구 | 옵션 |
|---|---|
| 블록 스토리지 | 스토리지 벤더 CSI (NetApp Trident, Pure Portworx, Dell CSM, vSphere CSI 등) |
| 로컬 디스크 | local-path-provisioner, TopoLVM, OpenEBS |
| 분산 스토리지 | Rook-Ceph, Longhorn |
| 파일 공유 | NFS CSI |
| 오브젝트 | S3 (네트워크 경유), 사내 MinIO |

StatefulSet 은 노드 장애 시 다른 노드로 이동할 수 있도록 **네트워크 스토리지**를 권장합니다.

## 6.4 네트워크 단절 시 동작

| 항목 | 단절 중 동작 |
|---|---|
| 실행 중 Pod | **계속 실행** (kubelet 이 로컬 상태 유지) |
| 새 Pod 스케줄링/스케일링 | 불가 (API 서버 접근 불가) |
| 노드 상태 | 일정 시간 후 `NotReady/Unknown` 로 표시 |
| Pod 축출(eviction) | 노드 Unknown 이 지속되면 컨트롤 플레인이 Pod 을 다른 노드로 재스케줄 시도 (taint `node.kubernetes.io/unreachable`, 기본 300초 toleration) |
| Service 엔드포인트 | 해당 노드 Pod 이 엔드포인트에서 제외될 수 있음 |
| 재연결 후 | kubelet 이 상태 재동기화, 자격증명 자동 갱신 |

**대비책**
- 단절에 민감한 워크로드는 `tolerationSeconds` 를 늘려 불필요한 축출 방지
- 사이트 내 트래픽은 사이트 내 처리 (Topology Aware Routing, `trafficDistribution: PreferClose`)
- 이미지 Pull 실패 방지: `imagePullPolicy: IfNotPresent`, 사내 레지스트리 미러
- 회선 이중화 (DX + VPN), 연결 상태 알람

## 6.5 트러블슈팅

| 증상 | 확인 사항 |
|---|---|
| `nodeadm init` 실패: 자격증명 | SSM 활성화 만료/등록 수 초과, Role 신뢰 정책, 시계 동기화(NTP) |
| `AccessDenied: eks:DescribeCluster` / `eks:ListAccessEntries` | Hybrid Role 권한(두 액션 모두 필요), 리소스 ARN, 리전. 정책 수정 직후엔 **IAM 전파에 ~1분** 걸릴 수 있음 |
| 노드가 `kubectl get nodes` 에 안 보임 | Access Entry(HYBRID_LINUX) 누락, 노드 → API 443 경로, `journalctl -u kubelet` |
| 노드 `NotReady` | **CNI 미설치**(정상 단계), Cilium Pod 상태, Pod CIDR 설정 불일치 |
| `kubectl logs/exec` 타임아웃 | **컨트롤 플레인 → 노드 10250** 라우팅/방화벽, VPC 라우트 테이블에 Remote Node CIDR |
| 웹훅 타임아웃 (`failed calling webhook`) | Pod CIDR 라우팅, 웹훅을 클라우드 노드로 이동 |
| 이미지 Pull 실패 | ECR/S3 엔드포인트 443, 프록시 설정(containerd), DNS |
| DNS 실패 | CoreDNS 위치/도달성, 노드 resolv.conf, 53 포트 |
| ALB 타깃 unhealthy | Pod CIDR → TGW/VGW 라우트, 온프레미스 방화벽, LB 보안그룹 |

유용한 명령:
```bash
sudo nodeadm debug -c file://nodeConfig.yaml
sudo journalctl -u kubelet -f
sudo journalctl -u containerd --since "10 min ago"
sudo systemctl status amazon-ssm-agent
kubectl -n kube-system exec ds/cilium -- cilium status --verbose
kubectl get ciliumnodes -o wide
```

## 6.6 Best Practices 요약

1. **혼합 모드로 시작**: 시스템 컴포넌트는 클라우드 노드, 업무 워크로드는 하이브리드 노드
2. **Pod CIDR 은 BGP 로 라우팅 가능하게** 설계 (장기적으로 제약이 가장 적음)
3. **CIDR 은 넉넉하게**, 사내 IPAM 에 등록
4. **골든 이미지 + 자동화**(Packer/Ansible/Terraform)로 노드 조인 반복 가능하게
5. **레이블/테인트로 사이트·하드웨어 구분** (`topology.kubernetes.io/zone`, GPU taint)
6. **PDB + drain 기반 패치 프로세스**
7. **회선 이중화 + 단절 시나리오 테스트(Game Day)**
8. 애플리케이션 권한은 **Pod Identity/IRSA**, 노드 Role 은 최소 권한
9. 관측성: 컨트롤 플레인 로그 + 노드/Pod 메트릭 + 회선 메트릭(VPN 터널 상태, DX)

---
이전: [05. nodeadm](05-nodeadm-lifecycle.md) · 다음: [07. 온프레미스 설치 체크리스트](07-onprem-checklist.md)
