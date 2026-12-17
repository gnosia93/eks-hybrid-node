# Lab 09-2. Static: 노드별 PodCIDR 정적 라우트 (기본 모드)

## 목표
- Lab 04 에서 구성한 **정적 라우트 방식**을 다른 방식과 비교할 기준선(baseline)으로 측정
- 정적 라우트가 등록돼야 하는 **세 곳**(EKS VPC, TGW, 온프레미스 라우터)을 직접 확인
- 정적 방식의 운영 부담(노드 변경 시 수동 갱신)을 이해

> 이 모드가 워크샵 기본값입니다 (`pod_routing_mode = "static"`). Lab 04 를 끝냈다면 이미 이 상태입니다.

## 아키텍처

```mermaid
flowchart LR
    C["클라우드 Pod / ALB / 컨트롤 플레인<br/>EKS VPC"] -->|"① EKS VPC RT<br/>10.85.0.0/16 → TGW"| TGW(("TGW"))
    TGW -->|"② TGW RT<br/>10.85.0.0/16 → onprem 첨부 (static)"| RT["③ 온프레미스 VPC RT<br/>10.85.0.0/25 → node-1<br/>10.85.0.128/25 → node-2"]
    RT --> N1["onprem-node-1"]
    RT --> N2["onprem-node-2"]
```

| 구간 | 워크샵 | 실환경 | 누가 |
|---|---|---|---|
| ① EKS VPC RT | Terraform (`aws_route.eks_to_remote`) | 같음 | 플랫폼/클라우드팀 |
| ② TGW/VGW | Terraform 정적 라우트 (`remote_pod`) | VPN/DX BGP 광고 또는 정적 라우트 | 네트워크팀 |
| ③ 온프레미스 라우터 | `add-pod-routes.sh` → VPC RT `/25 → 노드` | `ip route 10.85.0.0 255.255.255.128 10.80.1.10` | 네트워크팀 |

## 1. (다른 모드에서 왔다면) static 으로 전환

```bash
terraform -chdir=workshop/terraform apply -var pod_routing_mode=static
source workshop/scripts/env.sh
./workshop/scripts/add-pod-routes.sh
```

## 2. 세 곳의 라우트 확인

```bash
source workshop/scripts/env.sh

# ① EKS VPC 라우트 테이블 (private + public)
aws ec2 describe-route-tables --route-table-ids $(echo $EKS_RT_IDS) \
  --query 'RouteTables[].{RT:RouteTableId,Routes:Routes[?starts_with(DestinationCidrBlock, `"10.8"`)].[DestinationCidrBlock,TransitGatewayId]}' --output json

# ② TGW 라우트 테이블
TGW_RT=$(aws ec2 describe-transit-gateways --filters Name=tag:Name,Values=${CLUSTER_NAME}-tgw Name=state,Values=available \
  --query 'TransitGateways[0].Options.AssociationDefaultRouteTableId' --output text)
aws ec2 search-transit-gateway-routes --transit-gateway-route-table-id $TGW_RT \
  --filters Name=type,Values=static,propagated \
  --query 'Routes[].[DestinationCidrBlock,Type,TransitGatewayAttachments[0].ResourceId]' --output table

# ③ 온프레미스 VPC 라우트 테이블
aws ec2 describe-route-tables --route-table-ids $(echo $ONPREM_RT_IDS) \
  --query 'RouteTables[].Routes[?starts_with(DestinationCidrBlock, `"10.85"`)].[DestinationCidrBlock,InstanceId]' --output table
```

## 3. 기준선 측정

```bash
./workshop/scripts/test-pod-routing.sh
```
1~7번이 모두 ✅ 여야 합니다 (6번은 09-4 에서 NodePort Service 를 만들기 전까지 `-`). 이 결과를 다른 모드와 비교합니다.

## 4. 정적 방식의 한계 체험 – 노드가 바뀌면?

정적 라우트는 **노드 IP 와 PodCIDR 의 짝**을 사람이 맞춰 줘야 합니다. 노드 교체로 PodCIDR 이 다시 할당되면 라우트가 엉뚱한 노드를 가리키거나 비게 됩니다 (Lab 07 의 노드 교체 절차에서 `remove-pod-routes.sh && add-pod-routes.sh` 를 다시 실행한 이유).

```bash
# 현재 짝 확인
kubectl get ciliumnodes -o custom-columns='NODE:.metadata.name,IP:.spec.addresses[?(@.type=="InternalIP")].ip,PODCIDR:.spec.ipam.podCIDRs[0]'
```

| 질문 | Static | BGP (09-1) |
|---|---|---|
| 노드 추가 | 네트워크팀에 라우트 추가 요청 | 자동 (동적 피어 + 광고) |
| 노드 장애 | 라우트가 죽은 노드를 계속 가리킴 (블랙홀) | hold timer 후 경로 철회 |
| PodCIDR 재할당 | 라우트 갱신 필요 | 자동 |
| 라우터 요구사항 | 정적 라우트만 | BGP, dynamic neighbor, prefix-list |
| 적합한 환경 | 노드 수가 적고 거의 바뀌지 않는 엣지/소규모 | 일반적인 DC, 노드 증감이 잦은 환경 |

> 💡 노드당 PodCIDR 크기를 크게 잡고(`clusterPoolIPv4MaskSize`) 노드 IP 를 고정하면 정적 라우트 갱신 빈도를 줄일 수 있습니다. 그래도 노드 교체 시 PodCIDR 이 같다는 보장은 없습니다.

---
이전: [Lab 09-1. BGP](09-1-bgp-frr.md) · 다음: [Lab 09-3. VXLAN gateway](09-3-vxlan-gateway.md)
