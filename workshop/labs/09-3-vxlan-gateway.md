# Lab 09-3. VXLAN: EKS Hybrid Nodes gateway (Overlay Gateway)

## 목표
- **온프레미스 라우터에 Pod CIDR 을 전혀 등록하지 않고** 클라우드 ↔ 하이브리드 Pod 양방향 통신을 구성
- VPC 안의 게이트웨이 노드 2대와 하이브리드 노드 사이의 **VXLAN 터널(UDP 8472)** 과 Cilium VTEP 동작 이해
- 게이트웨이가 **VPC 라우트 테이블을 직접 관리**하는 방식과 Active/Standby 페일오버 확인

> 공식 문서: [Amazon EKS Hybrid Nodes gateway](https://docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-gateway-overview.html) · 소스: [aws/eks-hybrid-nodes-gateway](https://github.com/aws/eks-hybrid-nodes-gateway)

## 아키텍처

```mermaid
flowchart LR
    subgraph EKSVPC["EKS VPC 10.0.0.0/16"]
        C["cloud-client Pod / ALB / 컨트롤 플레인"]
        RT["EKS VPC RT<br/>10.85.0.0/16 → 리더 게이트웨이 ENI<br/>(gateway 가 직접 기록)"]
        G1["gateway Pod (Active)<br/>hybrid_vxlan0 · VNI 2"]
        G2["gateway Pod (Standby)"]
    end
    TGW(("TGW<br/>노드 CIDR 만 라우팅"))
    subgraph ONP["가상 온프레미스 VPC"]
        N1["onprem-node-1<br/>Cilium VTEP"]
        N2["onprem-node-2<br/>Cilium VTEP"]
    end
    C --> RT --> G1
    G1 == "VXLAN UDP 8472<br/>outer: 게이트웨이 IP ↔ 10.80.1.x" ==> TGW ==> N1 & N2
    N1 & N2 -. "VPC(10.0/16) 행 트래픽은<br/>CiliumVTEPConfig 에 따라 게이트웨이로 캡슐화" .-> G1
    G1 <-. "Lease 리더 선출<br/>페일오버 3~5초" .-> G2
```

| 동작 | 누가 | 결과 |
|---|---|---|
| VPC → 하이브리드 Pod | gateway 리더 | EKS VPC RT 에 `Pod CIDR → 자기 ENI` 생성/교체 |
| 게이트웨이 → 하이브리드 노드 | 두 gateway Pod 모두 | `CiliumNode` 를 보고 노드별 VXLAN FDB/ARP/라우트 설정 |
| 하이브리드 Pod → VPC | Cilium (VTEP) | gateway 가 만든 `CiliumVTEPConfig` 에 따라 VPC CIDR 행 패킷을 게이트웨이로 캡슐화 |
| 온프레미스 라우터 | - | **노드 IP(10.80/16)만 알면 됨**. Pod CIDR 라우트 불필요 |

## 0. 사전 확인 – Cilium 버전

VTEP 은 **EKS Cilium 1.17.13-1 / 1.18.8-1 / 1.19.2-1 이상**에서만 지원됩니다. 워크샵 기본값(1.18.5-0)은 업그레이드가 필요합니다.

```bash
helm -n kube-system list -f '^cilium$'
# 최신 패치 버전: https://gallery.ecr.aws/eks/cilium/cilium
export CILIUM_VERSION=1.18.8-1      # 1.18.8-1 이상
```

## 1. 모드 전환 (Terraform)

```bash
terraform -chdir=workshop/terraform apply -var pod_routing_mode=gateway   # gateway 노드 생성 약 3~5분
source workshop/scripts/env.sh
```

| Terraform 변경 | 이유 |
|---|---|
| **추가** gateway 노드 그룹 (t3.medium × 2, 레이블/taint `hybrid-gateway-node`) | gateway Pod 전용 노드. 서로 다른 AZ |
| **추가** 부팅 시 primary ENI `source/dest check` 해제 (user data) | 자신이 목적지가 아닌 10.85.x.x 패킷을 받아 터널로 전달 |
| **추가** IAM 정책 (`DescribeRouteTables`, `CreateRoute`, `ReplaceRoute`, `DescribeInstances`, `ModifyNetworkInterfaceAttribute`) → gateway 노드 Role | 리더가 VPC RT 를 직접 수정 |
| **추가** 노드 SG: EKS VPC 전체 → 노드 허용 | 웹훅/ALB/클라우드 Pod 트래픽이 게이트웨이 ENI 로 들어옴 |
| **삭제** EKS VPC RT `10.85/16 → TGW`, TGW `10.85/16 → onprem` | Pod CIDR 은 더 이상 TGW 로 가지 않음. EKS VPC RT 의 Pod CIDR 은 gateway 가 관리 |

> ⚠️ 이 시점부터 gateway 를 설치(4단계)할 때까지 **클라우드 → 하이브리드 Pod 통신이 끊깁니다**.

온프레미스 쪽 정적 라우트도 지웁니다 (이 모드에서는 필요 없음을 확인하기 위해):
```bash
./workshop/scripts/remove-pod-routes.sh
```

gateway 노드 확인:
```bash
kubectl get nodes -l hybrid-gateway-node=true -L topology.kubernetes.io/zone
GW_IPS=$(kubectl get nodes -l hybrid-gateway-node=true -o jsonpath='{.items[*].status.addresses[?(@.type=="InternalIP")].address}' | tr ' ' ',')
aws ec2 describe-instances --filters "Name=private-ip-address,Values=$GW_IPS" \
  --query 'Reservations[].Instances[].[PrivateIpAddress,SourceDestCheck]' --output table
# SourceDestCheck = False 여야 함
```

## 2. Cilium: VTEP 활성화 + L7 proxy 비활성화

```bash
# ⚠️ 버전을 올릴 때는 --reuse-values 가 아니라 --reset-then-reuse-values (Helm 3.14+)
helm upgrade cilium oci://public.ecr.aws/eks/cilium/cilium \
  --version $CILIUM_VERSION -n kube-system --reset-then-reuse-values \
  --set vtep.enabled=true \
  --set l7Proxy=false

kubectl -n kube-system get ds cilium -o jsonpath='{.spec.template.spec.containers[0].image}{"\n"}'
# public.ecr.aws/eks/cilium/cilium:v1.18.8-1  ← 새 버전 이미지인지 반드시 확인
kubectl -n kube-system rollout restart ds/cilium
kubectl -n kube-system rollout status ds/cilium --timeout=5m
kubectl -n kube-system get configmap cilium-config -o yaml | grep -E "enable-vtep|enable-l7-proxy"
# enable-l7-proxy: "false"
# enable-vtep: "true"
kubectl -n kube-system logs ds/cilium -c cilium-agent | grep "VTEP controller"
# ... msg="Starting VTEP controller with CiliumVTEPConfig CRD"
```

> 🚨 **실측 함정 (2026-12-17)**: `--reuse-values` 로 차트 버전을 올리면 이전 릴리스의 **계산된 값 전체**(`image.tag: v1.18.5-0` 포함)를 재사용합니다. 차트는 1.18.8-1 인데 이미지는 1.18.5-0 으로 남고, CRD 기반 VTEP 을 모르는 1.18.5 agent 가
> `Failed to validate VTEP configuration: ... (Found 0 endpoints, 0 MACs, 0 CIDR ranges)` 로 **fatal → 모든 하이브리드 노드 Cilium CrashLoopBackOff** 가 됩니다. 이 상태라면 위 명령(`--reset-then-reuse-values`)으로 다시 업그레이드하면 복구됩니다.
> `l7Proxy=false` 는 필수입니다. L7 proxy 가 켜져 있으면 VTEP 트래픽이 가로채져 버려질 수 있습니다. L7 NetworkPolicy(HTTP 규칙)를 쓰는 고객에게는 이 제약을 꼭 알려야 합니다.

## 3. VPC CNI: Pod CIDR 을 SNAT 대상에서 제외

클라우드 Pod 가 **Service(ClusterIP)** 로 하이브리드 Pod 에 접근할 때 VPC CNI 가 SNAT 하지 않고 VPC 라우팅(→ 게이트웨이 ENI)을 타게 합니다.
```bash
kubectl -n kube-system set env daemonset aws-node AWS_VPC_K8S_CNI_EXCLUDE_SNAT_CIDRS=$REMOTE_POD_CIDR
kubectl -n kube-system rollout status ds/aws-node
```
> 운영에서는 `kubectl set env` 대신 EKS 애드온 설정값(`--configuration-values '{"env":{"AWS_VPC_K8S_CNI_EXCLUDE_SNAT_CIDRS":"10.85.0.0/16"}}'`)으로 관리하세요. 애드온 업데이트 시 덮어쓰이지 않습니다.

## 4. Hybrid Nodes gateway 설치

`routeTableIDs` 는 쉼표로 구분한 **문자열**입니다. `--set` 은 쉼표에서 값을 나누므로 values 파일로 넘깁니다.
```bash
mkdir -p workshop/out
cat > workshop/out/gateway-values.yaml <<EOF
autoMode:
  enabled: false                       # 관리형 노드 그룹 사용 (Auto Mode 아님)
vpcCIDR: "$EKS_VPC_CIDR"
podCIDRs: "$REMOTE_POD_CIDR"
routeTableIDs: "$(echo $EKS_RT_IDS | tr ' ' ',')"   # EKS VPC private + public (ALB 용)
EOF
cat workshop/out/gateway-values.yaml

helm install eks-hybrid-nodes-gateway oci://public.ecr.aws/eks/eks-hybrid-nodes-gateway \
  --version 1.0.0 \
  --namespace eks-hybrid-nodes-gateway --create-namespace \
  --values workshop/out/gateway-values.yaml

kubectl -n eks-hybrid-nodes-gateway rollout status deploy/eks-hybrid-nodes-gateway
kubectl -n eks-hybrid-nodes-gateway get pods -o wide     # gateway 노드 2대에 1개씩
```

| 값 | 워크샵 | 의미 |
|---|---|---|
| `vpcCIDR` | 10.0.0.0/16 | 하이브리드 노드가 이 대역 행 트래픽을 게이트웨이로 캡슐화 (`CiliumVTEPConfig`) |
| `podCIDRs` | 10.85.0.0/16 | VPC RT 와 VXLAN 라우트에 쓸 하이브리드 Pod CIDR |
| `routeTableIDs` | EKS VPC RT 전체 | 리더가 `Pod CIDR → 리더 ENI` 를 쓸 라우트 테이블. **ALB 가 있는 public RT 도 포함** |

## 5. 동작 확인

```bash
# 리더: gateway 는 hostNetwork Pod 라 holderIdentity 가 "<노드 이름>_<uuid>" 형식
kubectl -n eks-hybrid-nodes-gateway get lease
LEADER_NODE=$(kubectl -n eks-hybrid-nodes-gateway get lease hybrid-gateway-leader -o jsonpath='{.spec.holderIdentity}' | cut -d_ -f1)
LEADER=$(kubectl -n eks-hybrid-nodes-gateway get pods --field-selector spec.nodeName=$LEADER_NODE -o jsonpath='{.items[0].metadata.name}')
echo "$LEADER_NODE -> $LEADER"

# VPC RT: 10.85/16 → 리더 노드의 ENI
aws ec2 describe-route-tables --route-table-ids $(echo $EKS_RT_IDS) \
  --query 'RouteTables[].Routes[?DestinationCidrBlock==`"'$REMOTE_POD_CIDR'"`].[DestinationCidrBlock,NetworkInterfaceId,InstanceId]' --output table

# Cilium VTEP 설정 (게이트웨이가 생성)
kubectl get ciliumvtepconfig hybrid-gateway -o yaml
#   endpoints: [{cidr: 10.0.0.0/16, mac: ..., name: vpc-gateway, tunnelEndpoint: <리더 노드 IP>}]
#   status: ... message: All endpoints synced to BPF map

# 리더 로그 (gateway 이미지에는 ip 명령이 없음)
kubectl -n eks-hybrid-nodes-gateway logs $LEADER | grep -E "Remote VTEP added|Route tables updated|Leader setup complete"
```

연결성 측정:
```bash
./workshop/scripts/test-pod-routing.sh
```
온프레미스 RT 에 Pod 라우트가 **하나도 없고**, TGW 에도 10.85 라우트가 없는데 1·2·3·7 이 ✅ 입니다. (7번 ALB 는 1~3분 뒤 반영)

트래픽이 실제로 터널을 타는지 하이브리드 노드에서 확인:
```bash
# node-1 에서 (다른 터미널에서 test-pod-routing.sh 실행)
# 'net 10.0.0.0/16' = EKS VPC(게이트웨이) 쪽 VXLAN 만. 이 필터가 없으면 하이브리드 노드끼리의
# Cilium 오버레이(health 체크 등, 10.80↔10.80, instance 4/6 같은 VNI)가 6개를 먼저 채울 수 있음
sudo tcpdump -ni ens5 'udp port 8472 and net 10.0.0.0/16' -c 6
```
실측 출력 (ALB → Pod, 바깥 헤더는 게이트웨이 10.0.1.226 ↔ 노드 10.80.1.8, VNI 2):
```
IP 10.0.1.226.19688 > 10.80.1.8.8472: OTV, flags [I] (0x08), overlay 0, instance 2
IP 10.0.101.21.35368 > 10.85.0.139.80: Flags [S], ...          ← 안쪽: ALB → Pod
IP 10.80.1.8.58810 > 10.0.1.226.8472: OTV, flags [I] (0x08), overlay 0, instance 2
IP 10.85.0.139.80 > 10.0.101.21.35368: Flags [S.], ...         ← 안쪽: Pod → ALB (VTEP 로 캡슐화)
```

## 6. 실험 – 게이트웨이 페일오버

```bash
CLIENT=$(kubectl -n demo get pod -l app=cloud-client -o jsonpath='{.items[0].metadata.name}')
# 0.5초마다 요청 (다른 터미널)
kubectl -n demo exec $CLIENT -- sh -c 'while true; do wget -qO- -T 1 http://onprem-web >/dev/null 2>&1 && echo "$(date +%T) ok" || echo "$(date +%T) FAIL"; sleep 0.5; done'
```
```bash
kubectl -n eks-hybrid-nodes-gateway delete pod $LEADER
sleep 10
kubectl -n eks-hybrid-nodes-gateway get lease      # HOLDER 가 다른 노드로 바뀜
aws ec2 describe-route-tables --route-table-ids $(echo $EKS_RT_IDS) \
  --query 'RouteTables[].Routes[?DestinationCidrBlock==`"'$REMOTE_POD_CIDR'"`].NetworkInterfaceId' --output text
# ENI 가 새 리더 노드의 것으로 바뀜
```
**관찰 (실측 2026-12-17)**: 리더 Pod 삭제 후 0.5초 간격 요청 중 **1~2개만 실패**(2회 측정, 수 초 이내)하고 회복했습니다 (공식 문서 기준 3~5초). 리더가 다른 AZ 노드로 바뀌면서 **VPC RT 두 개의 ENI 교체 + `CiliumVTEPConfig` 의 tunnelEndpoint 갱신**이 함께 일어납니다.

> 💡 MTU: VPC 는 점보 프레임(MTU 9001, MSS 8961)이고 TGW 첨부는 8500 까지라 VXLAN 50바이트가 더해지면 경계에 걸립니다. 워크샵에서 2MB 응답(Pod IP 직접, ALB 경유)은 정상 전송됐지만, 실환경 IPsec VPN(MTU≈1400) 위라면 별도 확인이 필요합니다.

> 💡 모든 VPC ↔ 하이브리드 Pod 트래픽이 **리더 1대**를 지나갑니다. 이 EC2 의 네트워크 대역폭이 전체 상한입니다. 대용량 트래픽이 있으면 게이트웨이 인스턴스 타입을 네트워크 성능 기준으로 고르거나 Direct Routing(BGP)을 쓰세요.

## 7. static 으로 원복

```bash
# 1) gateway 제거 (VPC RT 라우트는 자동으로 지워지지 않음)
helm uninstall eks-hybrid-nodes-gateway -n eks-hybrid-nodes-gateway
kubectl delete ciliumvtepconfig --all --ignore-not-found 2>/dev/null || true
kubectl delete ns eks-hybrid-nodes-gateway
for RT in $(echo $EKS_RT_IDS); do
  aws ec2 delete-route --route-table-id $RT --destination-cidr-block $REMOTE_POD_CIDR && echo "deleted $REMOTE_POD_CIDR in $RT"
done

# 2) Cilium VTEP 끄기, L7 proxy 복원 (같은 버전 유지이므로 --reuse-values 로 충분)
helm upgrade cilium oci://public.ecr.aws/eks/cilium/cilium \
  --version $CILIUM_VERSION -n kube-system --reuse-values \
  --set vtep.enabled=false --set l7Proxy=true
kubectl -n kube-system rollout restart ds/cilium
kubectl -n kube-system rollout status ds/cilium --timeout=5m

# 3) VPC CNI SNAT 예외 제거
kubectl -n kube-system set env daemonset aws-node AWS_VPC_K8S_CNI_EXCLUDE_SNAT_CIDRS-

# 4) Terraform: gateway 노드 그룹 삭제, 10.85 → TGW 라우트 복원
terraform -chdir=workshop/terraform apply -var pod_routing_mode=static
source workshop/scripts/env.sh
./workshop/scripts/add-pod-routes.sh
./workshop/scripts/test-pod-routing.sh
```
> 1)에서 VPC RT 의 `10.85/16 → 게이트웨이 ENI` 라우트를 지우지 않으면 4)의 Terraform 이 같은 목적지 라우트를 만들다 `RouteAlreadyExists` 로 실패합니다.

## 트러블슈팅

| 증상 | 확인 |
|---|---|
| Cilium 업그레이드 후 `CrashLoopBackOff`, 로그에 `Failed to validate VTEP configuration` | `--reuse-values` 로 버전을 올려 이미지가 구버전으로 남음. `--reset-then-reuse-values` 로 재업그레이드 (2단계) |
| gateway Pod `Pending` | gateway 노드 레이블 `hybrid-gateway-node=true`, `autoMode.enabled=false` (true 면 Auto Mode 노드 셀렉터가 붙음) |
| VPC RT 에 라우트가 안 생김 | gateway 노드 Role 의 IAM 정책, `routeTableIDs` 값, 리더 Pod 로그 `kubectl -n eks-hybrid-nodes-gateway logs $LEADER` |
| 클라우드 → Pod IP 는 되는데 Service 는 실패 | 3단계 `AWS_VPC_K8S_CNI_EXCLUDE_SNAT_CIDRS` |
| 모두 타임아웃 | gateway 노드 `SourceDestCheck=False`, UDP 8472 (노드 SG ← 10.80/16, 하이브리드 SG ← 10.0/16), `enable-vtep: "true"` |
| 큰 응답만 끊김 | VXLAN 50바이트 오버헤드. 실환경 IPsec VPN(MTU≈1400) 위라면 Pod MTU 를 더 낮춰야 함 ([docs/11 MTU](../../docs/11-cilium-deep-dive.md)) |

---
이전: [Lab 09-2. Static](09-2-static.md) · 다음: [Lab 09-4. 라우팅 안 함](09-4-no-routing.md)
