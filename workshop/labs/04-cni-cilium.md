# Lab 04. Cilium 설치와 Pod 네트워크 라우팅

## 목표
- 하이브리드 노드 전용 Cilium 설치 → 노드 `Ready`
- Remote Pod Network 를 **라우팅 가능(routable)** 하게 구성 (웹훅·ALB·크로스 환경 통신의 전제)

## 1. Cilium values 확인

```bash
cat workshop/manifests/cilium-values.yaml
```
| 설정 | 의미 |
|---|---|
| `affinity ... compute-type In [hybrid]` | Cilium 은 **하이브리드 노드에만** 배포 (클라우드 노드는 VPC CNI) |
| `ipam.mode: cluster-pool` | Cilium Operator 가 노드별 PodCIDR 블록 할당 |
| `clusterPoolIPv4PodCIDRList: 10.85.0.0/16` | **Remote Pod Network 와 동일해야 함** |
| `clusterPoolIPv4MaskSize: 25` | 노드당 /25 (최대 128 IP) |
| `kubeProxyReplacement: "false"` | EKS kube-proxy 애드온 그대로 사용 |

## 2. Cilium 설치

```bash
# AWS 가 빌드·지원하는 Cilium 차트 (ECR Public). 지원 버전: v1.17.x, v1.18.x
# 최신 패치 버전은 AWS 문서 "Configure CNI for hybrid nodes" 확인
export CILIUM_VERSION=1.18.5-0

helm install cilium oci://public.ecr.aws/eks/cilium/cilium \
  --version $CILIUM_VERSION \
  --namespace kube-system \
  --values workshop/manifests/cilium-values.yaml

kubectl -n kube-system rollout status ds/cilium --timeout=5m
kubectl get nodes -L eks.amazonaws.com/compute-type
```
하이브리드 노드가 **`Ready`** 로 바뀌면 성공입니다. 🎉

```bash
# Cilium 이 하이브리드 노드에만 떠 있는지
kubectl -n kube-system get pods -l k8s-app=cilium -o wide
# VPC CNI(aws-node) 는 클라우드 노드에만
kubectl -n kube-system get pods -l k8s-app=aws-node -o wide
```

## 3. 노드별 PodCIDR 확인

```bash
kubectl get ciliumnodes -o custom-columns='NODE:.metadata.name,NODE_IP:.spec.addresses[?(@.type=="InternalIP")].ip,POD_CIDRS:.spec.ipam.podCIDRs'
```
```
NODE                   NODE_IP       POD_CIDRS
mi-0a1b2c3d4e5f6a7b8   10.80.1.10    [10.85.0.0/25]
mi-0f9e8d7c6b5a4f3e2   10.80.1.20    [10.85.0.128/25]
```

## 4. Pod CIDR 라우팅 구성

현재 경로 상태:

```mermaid
flowchart LR
    A["EKS VPC<br/>(컨트롤 플레인/ALB/클라우드 Pod)"] -->|"10.85/16 → TGW ✅"| T(("TGW"))
    T -->|"10.85/16 → onprem 첨부 ✅"| B["온프레미스 VPC 라우트 테이블"]
    B -->|"10.85.0.0/25 → node-1 ❓<br/>10.85.0.128/25 → node-2 ❓"| N["Hybrid Nodes"]
```

마지막 구간(온프레미스 라우터 → 노드)이 비어 있습니다. 실환경에서는 **Cilium BGP** 로 노드가 직접 라우터에 PodCIDR 을 광고하지만, 실습에서는 VPC 라우트 테이블에 정적 라우트를 넣습니다.

```bash
source workshop/scripts/env.sh
./workshop/scripts/add-pod-routes.sh
```
```
added   10.85.0.0/25 -> i-0aaa... (mi-0a1b.../10.80.1.10) in rtb-...
added   10.85.0.128/25 -> i-0bbb... (mi-0f9e.../10.80.1.20) in rtb-...
```

> 💡 하이브리드 노드 EC2 의 `source_dest_check = false` 가 이 라우팅을 가능하게 합니다. (실제 서버에서는 필요 없는 AWS VPC 고유 설정)

### (참고) 실환경: Cilium BGP 로 PodCIDR 광고
```bash
helm upgrade cilium oci://public.ecr.aws/eks/cilium/cilium --version $CILIUM_VERSION -n kube-system --reuse-values --set bgpControlPlane.enabled=true
# 이후 CiliumBGPClusterConfig / PeerConfig / Advertisement 적용 (docs/03-networking.md 3.4 참고)
```
> 🧪 이 워크샵에서도 직접 해 볼 수 있습니다. [Lab 09](09-routing-modes.md) 에서 **BGP(FRRouting 라우터) · Static · VXLAN gateway · 라우팅 안 함** 4가지 방식을 바꿔가며 비교합니다.

## 5. 연결성 테스트

```bash
# 하이브리드 노드에 테스트 Pod
kubectl run hyb-test --image=public.ecr.aws/docker/library/busybox:stable \
  --overrides='{"spec":{"nodeSelector":{"eks.amazonaws.com/compute-type":"hybrid"}}}' -- sleep 3600
kubectl wait --for=condition=Ready pod/hyb-test --timeout=120s
kubectl get pod hyb-test -o wide          # IP 가 10.85.x.x

# DNS (CoreDNS 는 클라우드 노드에 있을 수 있음 → TGW 경유)
kubectl exec hyb-test -- nslookup kubernetes.default.svc.cluster.local

# 하이브리드 Pod → API 서버
kubectl exec hyb-test -- nc -zv -w 3 kubernetes.default.svc 443
# kubernetes.default.svc (172.16.0.1:443) open  -> 연결 성공
# (참고: busybox wget 은 TLS 구현 한계로 API 서버와 TLS 핸드셰이크가 실패할 수 있음 - 네트워크 문제 아님)

# 컨트롤 플레인 → 하이브리드 Pod (logs/exec)
kubectl exec hyb-test -- hostname
```

Cilium 상태:
```bash
kubectl -n kube-system exec ds/cilium -- cilium status --brief
kubectl -n kube-system exec ds/cilium -- cilium-health status
```

## ✅ 체크포인트
- [ ] 하이브리드 노드 `Ready`
- [ ] Cilium 은 하이브리드 노드에만, aws-node 는 클라우드 노드에만
- [ ] 노드별 PodCIDR 라우트 추가
- [ ] 하이브리드 Pod 에서 DNS/API 접근 성공

---
다음: [Lab 05. 워크로드 배치](05-workloads.md)
