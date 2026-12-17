# 07. 온프레미스 설치 체크리스트 (네트워크 · 보안 · 서버)

실제 데이터센터/엣지에 EKS Hybrid Nodes 를 도입할 때 **설계 → 구축 → 검증 → 운영 이관** 순서로 확인해야 할 항목입니다.
각 항목 옆 **[필수] / [권장]** 표시와, 확인 방법(명령)을 함께 적었습니다.

```mermaid
flowchart LR
    A["0. 사전 계획<br/>조직·요건"] --> B["1. 네트워크<br/>CIDR·회선·라우팅·방화벽·DNS·MTU"]
    B --> C["2. 보안<br/>IAM·자격증명·엔드포인트·감사"]
    C --> D["3. 서버<br/>HW·OS·커널·시간·스토리지"]
    D --> E["4. 클러스터/플랫폼<br/>CNI·애드온·LB·스토리지"]
    E --> F["5. 검증<br/>Go-Live 테스트"]
    F --> G["6. 운영<br/>패치·업그레이드·DR"]
```

---

## 0. 사전 계획 (조직 / 요건)

| # | 항목 | 구분 | 비고 |
|---|---|---|---|
| 0-1 | 리전과 **상시 연결이 보장**되는가? 단절 허용 시간(RTO)은? | 필수 | 장시간 단절이 정상 운영 시나리오라면 EKS Anywhere 검토 |
| 0-2 | 이해관계자 확정: 네트워크팀, 보안팀, 서버/가상화팀, 플랫폼팀, 애플리케이션팀 | 필수 | 방화벽·BGP·IPAM 요청에 리드타임이 김 |
| 0-3 | 대상 워크로드 분류: 온프레미스 필수(데이터 주권·저지연) vs 클라우드 가능 | 권장 | 혼합 모드 배치 기준 |
| 0-4 | 노드 규모(현재/3년 후), 사이트 수, 노드당 Pod 수 | 필수 | CIDR·라이선스·비용 산정 |
| 0-5 | 지원 OS/K8s 버전 매트릭스 확인 | 필수 | 공식 문서의 OS 호환표 |
| 0-6 | 비용: 하이브리드 노드 vCPU-시간, 클러스터, DX/VPN, 데이터 전송, SSM 고급 티어 | 권장 | vCPU 가 많은 서버일수록 비용 영향 큼 (하이퍼스레딩 포함 여부 확인) |
| 0-7 | 기술지원 범위: AWS 는 EKS/nodeadm/애드온, OS·HW·CNI(일부)·스토리지는 각 벤더 | 권장 | RACI 표 작성 |

---

## 1. 네트워크 체크리스트

### 1-1. IP 주소 계획 (IPAM)

| # | 항목 | 구분 | 확인 |
|---|---|---|---|
| 1-1-1 | VPC CIDR / Remote Node CIDR / Remote Pod CIDR / Service CIDR **4개 대역 비중첩** | 필수 | 사내 IPAM 조회 |
| 1-1-2 | 사내 기존 대역(사무망, 다른 VPC, 파트너망, Docker 기본 172.17.0.0/16)과도 비중첩 | 필수 | ⚠️ 흔한 장애 원인 |
| 1-1-3 | Remote CIDR 은 RFC1918 또는 CGNAT(100.64.0.0/10) | 필수 | 공인 IP 대역 불가 |
| 1-1-4 | Pod CIDR 크기 = 노드 수 × 노드당 블록(/24, /25 등) + 성장 여유 | 필수 | 예: 500노드 × /25 → /16 |
| 1-1-5 | 노드 IP 는 **고정 IP 또는 DHCP 예약** | 필수 | 노드 IP 변경 시 kubelet 인증서/라우팅 문제 |
| 1-1-6 | 다중 사이트면 사이트별로 Node/Pod CIDR 분리 후 모두 Remote Network 에 등록 | 권장 | 요약(Summary) 라우트 가능하게 설계 |

### 1-2. 하이브리드 회선 (VPN / Direct Connect)

| # | 항목 | 구분 | 비고 |
|---|---|---|---|
| 1-2-1 | 대역폭 **≥ 100 Mbps**, RTT **≤ 200 ms** (AWS 권장치, 엄격한 필수 요건은 아님) | 권장 | 이미지 Pull·로그 전송량 고려해 상향 |
| 1-2-2 | **이중화**: DX 2회선(다른 로케이션) 또는 DX + VPN 백업, VPN 은 터널 2개 모두 Up | 필수 | 단일 회선 = 클러스터 관리 단절 |
| 1-2-3 | DX 사용 시 구간 암호화 필요 여부 (MACsec / DX 위 IPsec VPN) | 보안 | 규제 요건 확인 |
| 1-2-4 | BGP 사용 시 ASN 계획, 광고/수신 프리픽스 필터, 경로 우선순위(DX > VPN) | 권장 | |
| 1-2-5 | 회선 모니터링: VPN `TunnelState`, DX `ConnectionState`, BGP 세션 알람 | 권장 | CloudWatch 알람 |

### 1-3. 라우팅

| # | 항목 | 구분 | 확인 방법 |
|---|---|---|---|
| 1-3-1 | **EKS VPC 라우트 테이블**: Remote Node/Pod CIDR → TGW/VGW (클러스터 ENI 서브넷 필수, ALB 서브넷 포함) | 필수 | `aws ec2 describe-route-tables` |
| 1-3-2 | **TGW 라우트 테이블**: Remote CIDR → VPN/DX 첨부, VPC CIDR → VPC 첨부 | 필수 | [08. TGW](08-transit-gateway.md) |
| 1-3-3 | **온프레미스 라우터**: VPC CIDR → AWS 방향 | 필수 | `traceroute <클러스터 ENI IP>` |
| 1-3-4 | **Pod CIDR 라우팅** 방식 결정: BGP(권장) / 정적 / 비라우팅(NAT) | 필수 | 비라우팅이면 웹훅·ALB IP 타깃 불가 → 혼합 모드 필수 |
| 1-3-5 | BGP 시 ToR/코어 라우터 피어링 설정, 노드 수만큼 피어 허용, 최대 프리픽스 수 | 권장 | |
| 1-3-6 | 비대칭 라우팅 없음 (방화벽이 세션 드롭) | 필수 | 왕복 경로 동일 확인 |
| 1-3-7 | uRPF/안티스푸핑이 Pod IP 소스 트래픽을 막지 않는지 | 주의 | 노드 포트에서 Pod CIDR 소스 허용 |

### 1-4. 방화벽 / 보안그룹 (포트 매트릭스)

**온프레미스 방화벽**

| 방향 | 출발 → 도착 | 프로토콜/포트 | 용도 | 구분 |
|---|---|---|---|---|
| OUT | 노드 → EKS API (클러스터 ENI IP 또는 퍼블릭 엔드포인트) | TCP 443 | kubelet/kube-proxy/CNI | 필수 |
| OUT | Pod CIDR → EKS API | TCP 443 | in-cluster API 호출 | 필수 |
| IN | **EKS VPC 서브넷(클러스터 ENI)** → 노드 | **TCP 10250** | logs/exec/port-forward | 필수 |
| IN | EKS VPC 서브넷 → Pod CIDR | 웹훅 포트 | Admission Webhook | 웹훅을 하이브리드에서 운영 시 |
| IN | ALB/NLB 서브넷 → Pod CIDR | 앱 포트 | LB IP 타깃 | 사용 시 |
| OUT | 노드 → AWS 서비스 엔드포인트 | TCP 443 | SSM/Roles Anywhere/STS/ECR/S3/EKS/CloudWatch | 필수 ([목록](03-networking.md#36-방화벽-포트--엔드포인트-요구사항)) |
| OUT | 노드 → `hybrid-assets.eks.amazonaws.com` | TCP 443 | nodeadm 아티팩트 | 설치·업그레이드 시 |
| 내부 | 노드 ↔ 노드 | Cilium: UDP 8472(VXLAN), TCP 4240, ICMP / Calico: TCP 179, UDP 4789 | CNI | 필수 |
| 내부 | 노드/Pod ↔ CoreDNS | UDP/TCP 53 | DNS | 필수 |
| 내부 | 노드 ↔ 노드 | TCP 10250, NodePort 30000-32767 | kubelet, NodePort | 권장 |
| OUT | 노드 → NTP | UDP 123 | 시간 동기화 | 필수 |

**AWS 측 보안그룹**

| 대상 | 규칙 | 구분 |
|---|---|---|
| EKS 클러스터 보안그룹 | IN TCP 443 from Remote Node CIDR, Remote Pod CIDR | 필수 |
| EKS 클러스터 보안그룹 | OUT to Remote Node CIDR(10250), Remote Pod CIDR(웹훅) | 필수 |
| 클라우드 노드 보안그룹 | IN from Remote CIDR (CoreDNS 53, 크로스 Pod 통신) | 혼합 모드 시 |
| ALB 보안그룹 | OUT to Remote Pod CIDR 앱 포트 | 사용 시 |

> ⚠️ **주의**: 차세대 방화벽(NGFW)의 **TLS 복호화(SSL Inspection)** 는 EKS API/STS/SSM 통신을 깨뜨립니다. 해당 도메인은 **복호화 예외** 처리하세요.
> ⚠️ **주의**: 방화벽 세션 타임아웃이 짧으면 kubelet watch / `kubectl logs -f` 연결이 끊깁니다. 유휴 타임아웃 ≥ 1시간 권장.

### 1-5. DNS

| # | 항목 | 구분 |
|---|---|---|
| 1-5-1 | 노드가 AWS 퍼블릭 도메인(`*.amazonaws.com`, `*.api.aws`) 해석 가능 | 필수 |
| 1-5-2 | Private 엔드포인트: 사내 DNS → **Route 53 Resolver 인바운드 엔드포인트**로 EKS 엔드포인트 도메인 조건부 포워딩 | Private 시 필수 |
| 1-5-3 | 폐쇄망 + VPC 엔드포인트(PrivateLink) 사용 시 각 서비스 도메인을 VPC 엔드포인트 IP 로 해석 | 폐쇄망 필수 |
| 1-5-4 | 클러스터 내부에서 사내 도메인 해석 필요 시 CoreDNS `forward` 구성 | 권장 |
| 1-5-5 | 노드 `/etc/resolv.conf` 에 `search` 도메인 과다 / ndots 문제 없음 | 주의 |

### 1-6. MTU (자주 놓치는 항목)

| # | 항목 | 구분 |
|---|---|---|
| 1-6-1 | 경로 MTU 확인: IPsec VPN ≈ 1400~1436, DX 1500(점보 9001 은 VPC 내부만) | 필수 |
| 1-6-2 | CNI 오버레이 오버헤드: VXLAN ≈ 50바이트, Geneve ≈ 50+ → Pod MTU 를 회선 MTU 에 맞춰 조정 | 필수 |
| 1-6-3 | **ICMP Type 3 Code 4 (Fragmentation Needed) 차단 금지** – PMTUD 동작 | 필수 |
| 1-6-4 | 증상: 작은 요청은 되는데 큰 응답(이미지 Pull, 큰 JSON)만 멈춤 → MTU 의심 | 진단 |

```bash
# 경로 MTU 측정 (Linux): DF 비트로 크기를 줄여가며 테스트
ping -M do -s 1372 <클러스터 ENI IP>   # 1372 + 28 = 1400
```

### 1-7. 프록시 환경

| # | 항목 | 구분 |
|---|---|---|
| 1-7-1 | 프록시 필수 환경이면 **containerd, kubelet, SSM agent** 각각 systemd drop-in 으로 `HTTP(S)_PROXY`, `NO_PROXY` 설정 | 필수 |
| 1-7-2 | `NO_PROXY` 에 **Service CIDR, Pod CIDR, Node CIDR, VPC CIDR, `.svc`, `.cluster.local`, localhost**, (Private 시) EKS 엔드포인트 포함 | 필수 |
| 1-7-3 | nodeadm install 단계(패키지 다운로드)에도 프록시 적용 (`apt`/`dnf` 프록시) | 필수 |

```ini
# /etc/systemd/system/containerd.service.d/http-proxy.conf (kubelet, amazon-ssm-agent 도 동일)
[Service]
Environment="HTTP_PROXY=http://proxy.example.com:3128"
Environment="HTTPS_PROXY=http://proxy.example.com:3128"
Environment="NO_PROXY=localhost,127.0.0.1,10.0.0.0/16,10.80.0.0/16,10.85.0.0/16,172.16.0.0/16,.svc,.cluster.local"
```

---

## 2. 보안 체크리스트

### 2-1. 신원 / 자격증명

| # | 항목 | 구분 |
|---|---|---|
| 2-1-1 | 자격증명 방식 결정: **SSM**(PKI 없음, 빠름) vs **IAM Roles Anywhere**(사내 PKI 활용) | 필수 |
| 2-1-2 | Hybrid Nodes Role **클러스터별 분리**, 최소 권한 (`eks:DescribeCluster`, `eks:ListAccessEntries` 를 해당 클러스터 ARN 으로 한정) | 필수 |
| 2-1-3 | Role 신뢰 정책에 `aws:SourceAccount` / `aws:SourceArn` 조건 (Confused Deputy 방지) | 필수 |
| 2-1-4 | Roles Anywhere: `sts:RoleSessionName = 인증서 CN` 조건 → 노드 이름 사칭 방지 | 필수 |
| 2-1-5 | SSM Activation Code: **짧은 만료, 등록 수 제한, 사용 후 삭제**, 평문 저장 금지(Vault/Secrets Manager) | 필수 |
| 2-1-6 | Roles Anywhere 인증서: 수명/자동 갱신, CRL 등록, 개인키 `0600` 및 TPM/HSM 보관 검토 | 필수 |
| 2-1-7 | 노드 Role 에 애플리케이션 권한 금지 → **Pod Identity / IRSA** | 필수 |
| 2-1-8 | Access Entry 는 `HYBRID_LINUX` 타입만, 관리자 접근은 별도 Access Entry + Access Policy | 필수 |

### 2-2. 컨트롤 플레인 노출

| # | 항목 | 구분 |
|---|---|---|
| 2-2-1 | Public 엔드포인트 시 `publicAccessCidrs` 를 DC 출구 IP / 관리자 IP 로 제한 | 필수 |
| 2-2-2 | 규제 환경은 **Private 엔드포인트** + Resolver 포워딩 | 권장 |
| 2-2-3 | Secrets KMS 봉투 암호화 활성화 | 권장 |
| 2-2-4 | 컨트롤 플레인 로깅(api, audit, authenticator) 활성화 | 필수 |

### 2-3. 네트워크 보안

| # | 항목 | 구분 |
|---|---|---|
| 2-3-1 | 하이브리드 노드 망을 사내 일반망과 **세그먼트 분리**(VLAN/VRF/방화벽 존) | 권장 |
| 2-3-2 | kubelet 10250 은 EKS VPC 서브넷에서만 인바운드 허용 | 필수 |
| 2-3-3 | NetworkPolicy/CiliumNetworkPolicy 로 **기본 거부(default deny)** + 필요한 흐름만 허용 | 권장 |
| 2-3-4 | 노드 → 인터넷 egress 는 화이트리스트(FQDN) 기반 | 권장 |
| 2-3-5 | 회선 구간 암호화(VPN 은 기본 IPsec, DX 는 MACsec/VPN) | 규제 시 필수 |

### 2-4. 감사 / 탐지

| # | 항목 | 구분 |
|---|---|---|
| 2-4-1 | CloudTrail: `CreateActivation`, `CreateSession`(Roles Anywhere), `CreateAccessEntry`, `AssumeRole` 모니터링 | 필수 |
| 2-4-2 | SSM Fleet Manager 에 **예상치 못한 `mi-` 등록** 알람 | 권장 |
| 2-4-3 | K8s Audit 로그 → SIEM 연동 | 권장 |
| 2-4-4 | 런타임 위협 탐지(Falco 등) 및 이미지 취약점 스캔(ECR 스캔/사내 도구) | 권장 |

### 2-5. 워크로드 보안

| # | 항목 | 구분 |
|---|---|---|
| 2-5-1 | Pod Security Admission (`baseline`/`restricted`) | 필수 |
| 2-5-2 | `hostPath`, `privileged`, `hostNetwork` 사용 통제 (Kyverno/Gatekeeper) – 노드 자격증명 파일 보호 | 필수 |
| 2-5-3 | 이미지 출처 제한 (사내 레지스트리/ECR 만 허용), 서명 검증 | 권장 |

---

## 3. 서버 (하드웨어 / OS) 체크리스트

### 3-1. 하드웨어 / 가상화

| # | 항목 | 구분 | 비고 |
|---|---|---|---|
| 3-1-1 | 최소 사양: **1 vCPU / 1 GiB 이상**(공식 권장치, 엄격한 최소 요건은 없음) – 실무는 **4 vCPU / 8 GiB 이상** 권장 | 필수 | 시스템 DaemonSet(Cilium, kube-proxy, 모니터링) 오버헤드 |
| 3-1-2 | 디스크: OS + containerd 이미지 영역(`/var/lib/containerd`) **최소 50 GiB**, SSD 권장, 별도 파티션 권장 | 권장 | 디스크 압박 시 이미지 GC/Pod 축출 |
| 3-1-3 | x86_64 또는 ARM64 | 필수 | |
| 3-1-4 | VM 템플릿 복제 시 **`/etc/machine-id`, hostname, MAC, product_uuid 고유** | 필수 | ⚠️ 복제 VM 의 machine-id 중복 → 식별 충돌 |
| 3-1-5 | 하이퍼바이저 HA/DRS 정책: 동일 서비스 노드가 한 호스트에 몰리지 않게 Anti-Affinity | 권장 | |
| 3-1-6 | GPU 서버: 드라이버/CUDA/NVIDIA Container Toolkit 버전 매트릭스 | GPU 시 | |
| 3-1-7 | NIC 이중화(본딩), 랙/전원 분산 | 권장 | |

### 3-2. 운영체제

| # | 항목 | 구분 | 확인 명령 |
|---|---|---|---|
| 3-2-1 | **지원 OS** (Ubuntu 20.04/22.04/24.04, RHEL 8/9, AL2023 온프레미스 이미지, Bottlerocket on VMware 등) | 필수 | `cat /etc/os-release` |
| 3-2-2 | RHEL: 구독 등록(패키지 설치용), containerd 는 Docker 저장소 사용 (`--containerd-source docker`) | RHEL 필수 | `subscription-manager status` |
| 3-2-3 | **swap 비활성화** (`/etc/fstab` 에서도 제거) | 필수 | `swapon --show` (출력 없어야 함) |
| 3-2-4 | **시간 동기화(chrony/NTP)** – SigV4 서명은 시계 오차 5분 초과 시 실패 | 필수 | `chronyc tracking`, `timedatectl` |
| 3-2-5 | 고유 hostname, 소문자 / DNS-1123 규칙 준수 | 필수 | `hostnamectl` |
| 3-2-6 | 커널 모듈 `overlay`, `br_netfilter` 로드 | 필수 | `lsmod \| grep -E 'overlay\|br_netfilter'` |
| 3-2-7 | sysctl `net.ipv4.ip_forward=1`, `net.bridge.bridge-nf-call-iptables=1` | 필수 | `sysctl net.ipv4.ip_forward` |
| 3-2-8 | Cilium eBPF 요구 커널 버전 충족 (Cilium v1.18 은 5.10 이상 필수, RHEL 8.10 예외. Cilium 문서 확인) | 필수 | `uname -r` |
| 3-2-9 | 호스트 방화벽(`firewalld`/`ufw`): 필요한 포트 개방 또는 CNI 와 충돌하지 않게 정책 수립 | 필수 | `firewall-cmd --list-all`, `ufw status` |
| 3-2-10 | SELinux/AppArmor 정책 – Enforcing 유지 시 사전 검증 | 권장 | `getenforce` |
| 3-2-11 | 기존 Docker / containerd / kubelet / 다른 K8s 배포판 잔재 **제거** | 필수 | `which docker kubelet` |
| 3-2-12 | nodeadm 이전에 **별도로 설치된** SSM Agent 가 있으면 충돌 확인 후 제거 (Ubuntu 에서는 nodeadm 이 snap 으로 SSM Agent 를 직접 설치하므로, nodeadm 이 설치한 것은 제거 대상 아님) | SSM 시 | `snap list \| grep ssm` |
| 3-2-13 | `iptables` 백엔드 일관성 (nft vs legacy) | 주의 | `iptables --version` |
| 3-2-14 | ulimit / `fs.inotify.max_user_instances` 등 커널 파라미터 상향 | 권장 | |
| 3-2-15 | OS 하드닝(CIS) 적용 후에도 kubelet/containerd 동작 검증 | 권장 | |
| 3-2-16 | NetworkManager/cloud-init 등이 CNI 인터페이스(`cilium_*`, `lxc*`)를 건드리지 않도록 설정 | 주의 | NM `unmanaged-devices` |

**서버 사전 점검 스크립트 예시**
```bash
#!/usr/bin/env bash
echo "== OS ==";        . /etc/os-release; echo "$PRETTY_NAME / kernel $(uname -r) / $(uname -m)"
echo "== CPU/MEM ==";   nproc; free -g | awk '/Mem/{print $2" GiB"}'
echo "== DISK ==";      df -h / /var 2>/dev/null
echo "== SWAP ==";      swapon --show || true
echo "== TIME ==";      timedatectl | grep -E 'synchronized|NTP'
echo "== MACHINE-ID =="; cat /etc/machine-id
echo "== MODULES ==";   lsmod | grep -E 'overlay|br_netfilter' || echo "missing modules"
echo "== SYSCTL ==";    sysctl net.ipv4.ip_forward
echo "== CONFLICTS =="; for b in docker kubelet containerd amazon-ssm-agent; do command -v $b && echo "  -> $b exists"; done
echo "== DNS ==";       for h in eks.ap-northeast-2.amazonaws.com ssm.ap-northeast-2.amazonaws.com hybrid-assets.eks.amazonaws.com; do getent hosts $h >/dev/null && echo "ok  $h" || echo "FAIL $h"; done
echo "== HTTPS ==";     for h in eks.ap-northeast-2.amazonaws.com ssm.ap-northeast-2.amazonaws.com hybrid-assets.eks.amazonaws.com; do curl -s -o /dev/null -m 5 -w "%{http_code} $h\n" https://$h || echo "FAIL $h"; done
```

### 3-3. 프로비저닝 자동화

| # | 항목 | 구분 |
|---|---|---|
| 3-3-1 | **골든 이미지**(Packer) – OS 하드닝 + `nodeadm install` 까지 사전 수행 | 권장 |
| 3-3-2 | 조인 자동화(Ansible/cloud-init/PXE) – Activation Code / 인증서 주입은 비밀 관리 도구 경유 | 권장 |
| 3-3-3 | 노드 레이블 표준: `topology.kubernetes.io/zone`(사이트), `node.kubernetes.io/instance-type`(HW 모델), 용도 | 권장 |
| 3-3-4 | 자산관리(CMDB) 에 `mi-` ID / nodeName ↔ 서버 시리얼 매핑 | 권장 |

---

## 4. 클러스터 / 플랫폼 체크리스트

| # | 항목 | 구분 |
|---|---|---|
| 4-1 | EKS 가 지원하는 K8s 버전(표준/연장 지원), 인증 모드 `API` 또는 `API_AND_CONFIG_MAP` | 필수 |
| 4-2 | `remoteNetworkConfig` 의 Node/Pod CIDR 등록 | 필수 |
| 4-3 | CNI(Cilium/Calico) **하이브리드 노드 전용 어피니티**, IPAM 풀 = Remote Pod CIDR | 필수 |
| 4-4 | Cilium MTU / 터널 모드 / BGP 설정이 네트워크 설계와 일치 | 필수 |
| 4-5 | 웹훅 보유 컴포넌트(LBC, cert-manager, Kyverno 등)의 배치 위치 결정 (Pod CIDR 비라우팅이면 클라우드 노드) | 필수 |
| 4-6 | CoreDNS 를 하이브리드 노드에도 배치 (DNS 가 회선을 타지 않도록) | 권장 |
| 4-7 | 온프레미스 LoadBalancer: Cilium LB IPAM/BGP, MetalLB, 또는 하드웨어 LB 연동 | 필요 시 |
| 4-8 | 스토리지 CSI 선정 및 StorageClass 기본값 | 필요 시 |
| 4-9 | 이미지 레지스트리 전략: ECR(+ Pull Through Cache) / 사내 미러, 회선 대역폭 고려 | 권장 |
| 4-10 | 사이트 장애·단절 대비 `tolerationSeconds`, PDB, Topology Spread | 권장 |
| 4-11 | 관측성: Container Insights/ADOT/사내 Prometheus, Node Monitoring Agent | 권장 |

---

## 5. Go-Live 검증 테스트

| # | 테스트 | 기대 결과 | 명령 |
|---|---|---|---|
| T1 | 노드 조인 | `Ready`, 레이블 `compute-type=hybrid` | `kubectl get nodes -L eks.amazonaws.com/compute-type` |
| T2 | 컨트롤 플레인 → kubelet | 로그/exec 성공 | `kubectl logs`, `kubectl exec` |
| T3 | Pod ↔ Pod (노드 간, 클라우드 ↔ 하이브리드) | 통신 성공 | `kubectl exec ... -- wget -qO- <pod-ip>` |
| T4 | DNS | Service/외부 도메인 해석 | `nslookup kubernetes.default` |
| T5 | 웹훅 | 웹훅 대상 리소스 생성 성공 | 예: cert-manager Certificate 생성 |
| T6 | 이미지 Pull (ECR/사내) | 성공, 소요시간 측정 | |
| T7 | LB / Ingress | 외부 → 하이브리드 Pod 응답 | `curl` |
| T8 | 큰 패킷 (MTU) | 대용량 응답 정상 | `curl` 로 수 MB 파일 다운로드 |
| T9 | 노드 재부팅 | 자동 복구, 자격증명 갱신 | `sudo reboot` |
| T10 | **회선 단절(Game Day)** | 실행 중 Pod 유지, 복구 후 재동기화 | VPN 터널 다운 / 라우트 철회 |
| T11 | 회선 페일오버 (DX → VPN) | 관리 기능 유지 | |
| T12 | drain → upgrade → uncordon | 무중단 (PDB 준수) | `nodeadm upgrade` |
| T13 | 노드 제거 → 재조인 | 깨끗이 제거, 재등록 성공 | `nodeadm uninstall` |

---

## 6. 운영 이관 체크리스트

| # | 항목 |
|---|---|
| 6-1 | OS 패치 주기·절차 (drain 기반), 커널 업데이트 시 Cilium 호환성 검증 |
| 6-2 | EKS 버전 업그레이드 절차 (컨트롤 플레인 → 애드온 → 하이브리드 노드), 버전 스큐 관리 |
| 6-3 | Roles Anywhere 인증서 갱신 / SSM 등록 정리 절차 |
| 6-4 | 회선·노드·Pod 알람 및 온콜 런북 |
| 6-5 | 용량 계획 – 오토스케일링 없음, 리소스 사용률 기반 서버 증설 프로세스 |
| 6-6 | 백업: 애플리케이션 데이터(PV) 백업 (Velero 등), GitOps 로 매니페스트 관리 |
| 6-7 | 비용 모니터링: 하이브리드 노드 vCPU-시간, 데이터 전송 |

---

## 7. 흔한 실수 TOP 10

1. **CIDR 중첩** (특히 Docker 기본 대역, 다른 VPC, 사무망)
2. **VPC 라우트 테이블에 Remote CIDR 누락** → `kubectl logs/exec` 타임아웃
3. **10250 인바운드 미개방** → 노드는 Ready 인데 logs/exec 안 됨
4. **Pod CIDR 비라우팅 상태로 웹훅을 하이브리드 노드에 배치** → `failed calling webhook`
5. **MTU/PMTUD** – ICMP 차단으로 큰 패킷만 블랙홀
6. **시계 오차** → `SignatureDoesNotMatch`, 인증 실패
7. **방화벽 SSL Inspection** 으로 AWS 엔드포인트 TLS 실패
8. **복제 VM 의 machine-id/hostname 중복**
9. **NO_PROXY 누락** → 클러스터 내부 통신이 프록시로 빠짐
10. **SSM Activation 만료/등록 수 초과** → 신규 노드 조인 실패

---
이전: [06. 운영](06-operations.md) · 다음: [08. Transit Gateway](08-transit-gateway.md)
