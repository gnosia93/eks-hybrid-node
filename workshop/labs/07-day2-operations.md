# Lab 07. Day-2 운영: 관측 · 장애 실험 · 노드 교체

## 목표
- 하이브리드 노드 상태 진단 방법 익히기
- **라우팅 누락**과 **회선 단절** 상황이 어떻게 보이는지 직접 경험
- drain → 제거 → 재조인(교체) 절차와 업그레이드 절차 이해

## 1. 진단 도구

로컬:
```bash
kubectl get nodes -o wide -L eks.amazonaws.com/compute-type,topology.kubernetes.io/zone
HN=$(kubectl get nodes -l eks.amazonaws.com/compute-type=hybrid -o jsonpath='{.items[0].metadata.name}')
kubectl describe node $HN | sed -n '/Conditions/,/Addresses/p'
kubectl -n kube-system exec ds/cilium -- cilium status --brief
aws ssm describe-instance-information --filters Key=ResourceType,Values=ManagedInstance \
  --query 'InstanceInformationList[].{Id:InstanceId,Ping:PingStatus,Agent:AgentVersion}' --output table
```

하이브리드 노드:
```bash
sudo nodeadm debug -c file://nodeConfig.yaml
sudo journalctl -u kubelet --since "5 min ago" --no-pager | tail -30
sudo ctr -n k8s.io containers ls     # 컨테이너 런타임 관점 (nodeadm 은 crictl 을 설치하지 않음, ctr 사용)
sudo systemctl cat kubelet          # nodeadm 이 구성한 kubelet 유닛/플래그 확인
```

## 2. 장애 실험 ① – Pod CIDR 라우트 누락

```bash
source workshop/scripts/env.sh
./workshop/scripts/remove-pod-routes.sh

CLIENT=$(kubectl -n demo get pod -l app=cloud-client -o jsonpath='{.items[0].metadata.name}')
kubectl -n demo exec $CLIENT -- wget -qO- -T 3 http://onprem-web || echo "❌ 실패"
curl -s -m 5 http://$(kubectl -n demo get ingress onprem-web -o jsonpath='{.status.loadBalancer.ingress[0].hostname}') || echo "❌ ALB 실패"
kubectl exec hyb-test -- hostname   # ✅ 성공 - 왜? (kubelet 10250 은 노드 IP 경로)
```
관찰:
- 클라우드 → 온프레미스 Pod, ALB → Pod: **실패** (몇 분 후 ALB 타깃 unhealthy)
- `kubectl exec/logs`: **성공** – 컨트롤 플레인은 노드 IP(10.80.x.x)의 kubelet 으로 접속하기 때문
- 웹훅을 하이브리드 노드에서 운영 중이었다면 이 시점에 **`failed calling webhook`** 오류 발생

복구:
```bash
./workshop/scripts/add-pod-routes.sh
```

## 3. 장애 실험 ② – 회선 단절 시뮬레이션

노드 1대에서 **컨트롤 플레인 방향 통신을 차단**합니다. (SSH 세션은 유지됨)

하이브리드 노드(node-1)에서:
```bash
# EKS 퍼블릭 엔드포인트(443) + EKS VPC(TGW) 방향 차단
sudo iptables -I OUTPUT 1 -p tcp --dport 443 -j DROP
sudo iptables -I OUTPUT 1 -d 10.0.0.0/16 -j DROP
date
```

로컬에서 관찰 (약 1~2분 후):
```bash
kubectl get nodes -w
kubectl -n demo get pods -o wide
```
| 시점 | 관찰 |
|---|---|
| ~40~50초 이후 | 노드 `NotReady` (워크샵 실측: 48초) |
| 즉시~ | 노드의 Pod 은 **계속 실행 중** (`sudo ctr -n k8s.io containers ls` 로 노드에서 확인) |
| 5분 이후 | `node.kubernetes.io/unreachable` toleration 만료 → Pod 이 다른 노드로 재스케줄 시도 |

노드에서 로컬 서비스가 계속 동작하는지 확인 (단절 **전에** `kubectl -n demo get pods -o wide` 로 이 노드의 onprem-web Pod IP 를 메모해 두세요):
```bash
sudo ctr -n k8s.io containers ls | grep nginx
curl -s http://<메모한 onprem-web Pod IP>     # 컨트롤 플레인과 단절돼도 응답
```

**3분 이내에** 복구:
```bash
sudo iptables -D OUTPUT -p tcp --dport 443 -j DROP
sudo iptables -D OUTPUT -d 10.0.0.0/16 -j DROP
```
노드가 다시 `Ready` 로 돌아오고(워크샵 실측: 복구 후 약 11초), 자격증명·상태가 자동 재동기화됩니다. 5분 이내에 복구했다면 Pod 축출도 일어나지 않습니다.

> 💡 **설계 시사점**: 단절이 잦은 엣지라면 중요 워크로드에 `tolerationSeconds` 를 늘려 불필요한 축출을 막고, 회선을 이중화하세요. ([docs/06 6.4](../../docs/06-operations.md#64-네트워크-단절-시-동작))

## 4. 노드 교체 (drain → uninstall → 재조인)

```bash
kubectl delete pod hyb-test --ignore-not-found   # 컨트롤러가 없는 Pod 은 drain 을 막음
NODE=$(kubectl get nodes -l eks.amazonaws.com/compute-type=hybrid -o jsonpath='{.items[1].metadata.name}')
kubectl drain $NODE --ignore-daemonsets --delete-emptydir-data
```

해당 하이브리드 노드에서:
```bash
sudo nodeadm uninstall
```
로컬:
```bash
kubectl delete node $NODE
aws ssm describe-instance-information --filters Key=ResourceType,Values=ManagedInstance \
  --query 'InstanceInformationList[].InstanceId'    # 해당 mi- 가 사라짐
```

재조인 (같은 노드에서 – Activation 등록 수가 남아 있어야 함):
```bash
sudo ./join-node.sh <클러스터버전> ./nodeConfig.yaml
```
로컬:
```bash
kubectl get nodes -L eks.amazonaws.com/compute-type   # 새 mi- ID 로 등록됨
# 새 노드에 PodCIDR 이 새로 할당될 수 있으므로 라우트 갱신
./workshop/scripts/remove-pod-routes.sh && ./workshop/scripts/add-pod-routes.sh
```

## 5. (설명) 인플레이스 업그레이드 절차

EKS 컨트롤 플레인을 업그레이드한 다음, 노드를 하나씩:
```bash
kubectl drain <node> --ignore-daemonsets --delete-emptydir-data
sudo nodeadm upgrade <새 K8s 버전> -c file://nodeConfig.yaml     # 노드에서
kubectl uncordon <node>
```
> 직접 해보려면: 컨트롤 플레인을 한 단계 올리거나(`aws eks update-cluster-version`, 약 10분 소요), Lab 03 에서 노드를 **클러스터보다 한 단계 낮은 버전**으로 조인한 뒤 `nodeadm upgrade` 로 맞춰 보세요.

## ✅ 체크포인트
- [ ] Pod CIDR 라우트 누락 시 영향 범위 이해 (Pod 경로 ✗ / kubelet 경로 ✓)
- [ ] 회선 단절 중에도 실행 중 Pod 이 유지됨을 확인
- [ ] 노드 제거 후 재조인 성공

---
다음: [Lab 08. 정리](08-cleanup.md) · (선택) 정리 전에 [Lab 09. Pod 네트워크 라우팅 4가지 방식 비교](09-routing-modes.md)
