# Lab 09-4. 라우팅 안 함 (Node-level Masquerade)

## 목표
- Pod CIDR 을 **어디에도 등록하지 않은** 상태에서 무엇이 되고 무엇이 안 되는지 확인
- 아웃바운드는 왜 되는지(노드 IP 로 SNAT), 인바운드는 왜 안 되는지 이해
- 이 모드에서 서비스를 외부에 노출하는 대안(NodePort/노드 IP)과 **웹훅을 클라우드 노드에서 실행**해야 하는 이유 이해

> 네트워크팀 작업이 가장 적은 방식이라 PoC 시작점으로 많이 씁니다. 하지만 컨트롤 플레인 → 하이브리드 Pod 경로가 없기 때문에 **웹훅·API Aggregation 이 있는 애드온은 반드시 클라우드 노드에서** 실행해야 합니다.

## 아키텍처

```mermaid
flowchart LR
    subgraph EKSVPC["EKS VPC 10.0.0.0/16"]
        C["cloud-client Pod<br/>10.0.x.x"]
        CP["컨트롤 플레인"]
    end
    TGW(("TGW<br/>10.80/16 만 라우팅"))
    subgraph ONP["가상 온프레미스 VPC"]
        N["하이브리드 노드 10.80.1.x<br/>Pod 10.85.x.x"]
    end
    N -- "✅ Pod → VPC: 출발지를 노드 IP 로 SNAT" --> TGW --> C
    CP -- "✅ kubelet 10250 (노드 IP)" --> N
    C -. "❌ 10.85.x.x 로 갈 경로 없음" .-x TGW
    C -- "✅ 노드 IP:NodePort" --> N
```

## 1. 모드 전환

```bash
terraform -chdir=workshop/terraform apply -var pod_routing_mode=none
source workshop/scripts/env.sh
./workshop/scripts/remove-pod-routes.sh
```
Terraform 이 EKS VPC RT 의 `10.85/16 → TGW` 와 TGW 의 `10.85/16 → onprem` 을 삭제합니다. 이제 Pod CIDR 은 **노드 바깥 어디에도** 경로가 없습니다.

> 💡 EKS 클러스터의 `remote_pod_networks` 설정은 그대로 둡니다. 라우팅하지 않는 Pod CIDR 은 필수는 아니지만, 등록해 두면 나중에 라우팅 모드로 바꿀 때 클러스터 설정을 다시 바꿀 필요가 없습니다.

## 2. 측정

비교용으로 NodePort Service 를 하나 만듭니다 (6번 테스트).
```bash
kubectl -n demo expose deployment onprem-web --name onprem-web-np --type NodePort --port 80
./workshop/scripts/test-pod-routing.sh
```

| # | 경로 | 결과 | 이유 |
|---|---|---|---|
| 1 | 클라우드 Pod → Service | ❌ | kube-proxy 가 10.85.x.x 로 DNAT 하지만 VPC 에 경로 없음 |
| 2 | 클라우드 Pod → Pod IP | ❌ | 같은 이유 |
| 3 | 컨트롤 플레인 → Pod IP | ❌ | **웹훅이 하이브리드 노드에 있으면 `failed calling webhook`** |
| 4 | 컨트롤 플레인 → kubelet | ✅ | 노드 IP 경로 (logs/exec/port-forward) |
| 5 | 하이브리드 Pod → 클라우드 Pod | ✅ | Cilium 이 출발지를 **노드 IP 로 SNAT** → 응답은 노드 IP 로 돌아옴 |
| 6 | 클라우드 Pod → 노드 IP:NodePort | ✅ | 노드 IP 는 라우팅됨 |
| 7 | ALB → Pod IP 타깃 | ❌ | 1~3분 뒤 타깃 `unhealthy` |

SNAT 를 눈으로 확인:
```bash
CLIENT=$(kubectl -n demo get pod -l app=cloud-client -o jsonpath='{.items[0].metadata.name}')
CLIENT_IP=$(kubectl -n demo get pod $CLIENT -o jsonpath='{.status.podIP}')
WEB=$(kubectl -n demo get pod -l app=onprem-web -o jsonpath='{.items[0].metadata.name}')

# 클라우드 Pod(busybox)에서 1234 포트로 받기 (백그라운드)
kubectl -n demo exec $CLIENT -- nc -lp 1234 -w 10 -v &
sleep 3
# 하이브리드 Pod(nginx 이미지에는 nc 가 없으므로 curl)로 접속
kubectl -n demo exec $WEB -- curl -s -m 3 http://$CLIENT_IP:1234/
wait
```
실측 출력 (클라우드 쪽):
```
connect to [::ffff:10.0.2.212]:1234 from 10-80-1-8.hubble-peer.kube-system.svc.cluster.local:34686 ([::ffff:10.80.1.8]:34686)
GET / HTTP/1.1
```
출발지가 Pod IP(10.85.0.139)가 아니라 **노드 IP(10.80.1.8)** 입니다.

> 외부 서버 로그·방화벽에는 **노드 IP 만** 찍힙니다. Pod 단위 접근 제어나 추적이 필요하면 이 모드는 맞지 않습니다.

## 3. 이 모드에서 꼭 지켜야 할 것

### 웹훅·API Aggregation 은 클라우드 노드에
```bash
kubectl get validatingwebhookconfigurations,mutatingwebhookconfigurations
kubectl get apiservices | grep -v Local
# 각 웹훅 Service 의 엔드포인트가 클라우드 노드(10.0.x.x)에 있는지 확인
kubectl -n kube-system get pods -o wide -l app.kubernetes.io/name=aws-load-balancer-controller
```
| 애드온 | 이유 |
|---|---|
| AWS Load Balancer Controller, cert-manager, Kyverno/Gatekeeper | 웹훅 |
| metrics-server, prometheus-adapter | API Aggregation (`kubectl top`, HPA) |
| CoreDNS | 하이브리드 Pod → CoreDNS 는 아웃바운드라 동작. 클라우드 노드에 둬도 됨 |

### 서비스 노출은 노드 IP 로
- 온프레미스 사용자 대상: NodePort, 또는 온프레미스 LB(MetalLB/Cilium LB IPAM L2)가 **노드 IP** 로 보냄 ([docs/10](../../docs/10-onprem-ingress.md))
- AWS ALB/NLB 를 써야 한다면: IP 타깃을 **노드 IP:NodePort** 로 등록 (TargetGroupBinding 또는 수동 등록). Pod IP 타깃은 불가

## 4. static 으로 원복

```bash
kubectl -n demo delete svc onprem-web-np
terraform -chdir=workshop/terraform apply -var pod_routing_mode=static
source workshop/scripts/env.sh
./workshop/scripts/add-pod-routes.sh
./workshop/scripts/test-pod-routing.sh      # 모두 ✅ (ALB 는 1~3분 뒤)
```

## 5. 정리 – 4가지 방식 측정 결과 기록

각 서브 랩에서 측정한 결과를 채워 보세요 ([예상 결과](09-routing-modes.md#예상-결과-매트릭스)).

| # | 경로 | static | bgp | gateway | none |
|---|---|---|---|---|---|
| 1 | 클라우드 Pod → Service | | | | |
| 2 | 클라우드 Pod → Pod IP | | | | |
| 3 | 컨트롤 플레인 → Pod IP | | | | |
| 4 | 컨트롤 플레인 → kubelet | | | | |
| 5 | 하이브리드 Pod → 클라우드 Pod | | | | |
| 6 | 클라우드 Pod → 노드 IP:NodePort | | | | |
| 7 | ALB → Pod IP | | | | |

---
이전: [Lab 09-3. VXLAN gateway](09-3-vxlan-gateway.md) · 다음: [Lab 08. 리소스 정리](08-cleanup.md)
