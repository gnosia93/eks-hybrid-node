# Lab 05. 하이브리드 / 클라우드 워크로드 배치와 크로스 환경 통신

## 목표
- 레이블·어피니티로 워크로드를 온프레미스/클라우드에 배치
- 클라우드 Pod ↔ 온프레미스 Pod 통신 경로 이해

## 1. 데모 앱 배포

```bash
kubectl apply -f workshop/manifests/demo-app.yaml
kubectl -n demo rollout status deploy/onprem-web
kubectl -n demo rollout status deploy/cloud-client
kubectl -n demo get pods -o wide
```
| Deployment | 배치 | 방법 |
|---|---|---|
| `onprem-web` (nginx ×2) | 하이브리드 노드 | `nodeSelector: eks.amazonaws.com/compute-type: hybrid` + topologySpread |
| `cloud-client` (busybox) | 클라우드 노드 | `nodeAffinity NotIn [hybrid]` |

## 2. 클라우드 → 온프레미스 (Service 경유)

```bash
CLIENT=$(kubectl -n demo get pod -l app=cloud-client -o jsonpath='{.items[0].metadata.name}')
for i in $(seq 1 6); do kubectl -n demo exec $CLIENT -- wget -qO- http://onprem-web; done
```
```
Hello from ON-PREM | node=mi-0a1b... pod=10.85.0.12
Hello from ON-PREM | node=mi-0f9e... pod=10.85.0.140
...
```

### 트래픽 경로
```mermaid
sequenceDiagram
    participant C as cloud-client Pod<br/>10.0.x.x (VPC CNI)
    participant KP as kube-proxy (클라우드 노드)
    participant TGW as Transit Gateway
    participant RT as 온프레미스 라우터<br/>(VPC RT)
    participant W as onprem-web Pod<br/>10.85.0.x (Cilium)
    C->>KP: ClusterIP:80
    KP->>TGW: DNAT → 10.85.0.x:80
    TGW->>RT: 10.85/16 → onprem
    RT->>W: 10.85.0.0/25 → node-1
    W-->>C: 응답 (10.0/16 → TGW)
```

## 3. 클라우드 → 온프레미스 Pod IP 직접 호출

```bash
WEB_IP=$(kubectl -n demo get pod -l app=onprem-web -o jsonpath='{.items[0].status.podIP}')
kubectl -n demo exec $CLIENT -- wget -qO- http://$WEB_IP
```
> Pod CIDR 이 **라우팅 가능**하기 때문에 가능합니다. Lab 04 의 라우트를 지우면 실패합니다 (Lab 07 에서 실험).

## 4. 온프레미스 → 클라우드

```bash
CLIENT_IP=$(kubectl -n demo get pod $CLIENT -o jsonpath='{.status.podIP}')
WEB=$(kubectl -n demo get pod -l app=onprem-web -o jsonpath='{.items[0].metadata.name}')
kubectl -n demo exec $WEB -- curl -s -m 3 -o /dev/null -w '%{http_code}\n' http://$CLIENT_IP:80; echo "exit=$?"
```
| 결과 | 의미 |
|---|---|
| `000` + **exit=7** (connection refused) | ✅ 패킷이 클라우드 Pod 까지 **도달**함 (busybox 가 80 포트를 열지 않았을 뿐) |
| `000` + **exit=28** (timeout) | ❌ 라우팅/보안그룹 문제 (TGW 라우트, 클라우드 노드 SG 의 Remote CIDR 허용 확인) |
> 하이브리드 Pod 에서 VPC 로 나가는 트래픽은 Cilium 이 기본적으로 **노드 IP(10.80.x.x)로 SNAT** 합니다.

## 5. 스케줄링 패턴 실습

### (a) 사이트 레이블 추가 – 다중 사이트 시뮬레이션
```bash
# bash/zsh 모두 동작하도록 배열 대신 jsonpath 인덱스 사용 (zsh 배열은 1부터 시작)
HN1=$(kubectl get nodes -l eks.amazonaws.com/compute-type=hybrid -o jsonpath='{.items[0].metadata.name}')
HN2=$(kubectl get nodes -l eks.amazonaws.com/compute-type=hybrid -o jsonpath='{.items[1].metadata.name}')
kubectl label node $HN1 topology.kubernetes.io/zone=site-seoul --overwrite
kubectl label node $HN2 topology.kubernetes.io/zone=site-busan --overwrite
kubectl get nodes -L topology.kubernetes.io/zone,eks.amazonaws.com/compute-type
```

### (b) 특정 사이트에만 배치
```bash
kubectl -n demo patch deploy onprem-web --type merge -p \
 '{"spec":{"template":{"spec":{"nodeSelector":{"eks.amazonaws.com/compute-type":"hybrid","topology.kubernetes.io/zone":"site-seoul"}}}}}'
kubectl -n demo get pods -o wide -l app=onprem-web
```

### (c) 온프레미스 우선, 부족하면 클라우드로 버스트
```bash
kubectl apply -f workshop/manifests/burst.yaml
kubectl -n demo get pods -l app=burst -o wide

# 하이브리드 노드 용량이 찰 때까지 늘려 보기
kubectl -n demo scale deploy burst --replicas=10
kubectl -n demo get pods -l app=burst -o wide --sort-by=.spec.nodeName
```
`preferred` 어피니티이므로 하이브리드 노드에 먼저 배치되고, CPU 요청이 차면 클라우드 노드로 넘어갑니다.
> ⚠️ 하이브리드 노드에는 오토스케일링이 없으므로, 클라우드 쪽(Managed Node Group/Karpenter/Auto Mode)으로 버스트하는 패턴이 유용합니다.

### 원복
```bash
kubectl -n demo delete deploy burst
# (b) 에서 patch 로 추가한 사이트 셀렉터 제거 (kubectl apply 만으로는 지워지지 않음)
kubectl -n demo patch deploy onprem-web --type json \
  -p '[{"op":"remove","path":"/spec/template/spec/nodeSelector/topology.kubernetes.io~1zone"}]'
kubectl apply -f workshop/manifests/demo-app.yaml
kubectl -n demo rollout status deploy/onprem-web
kubectl -n demo get pods -o wide -l app=onprem-web    # 다시 두 노드에 1개씩
```

## ✅ 체크포인트
- [ ] onprem-web 이 하이브리드 노드에만 배치
- [ ] 클라우드 Pod → Service / Pod IP 로 온프레미스 앱 호출 성공
- [ ] 레이블 기반 사이트 배치 실습

---
다음: [Lab 06. 로드밸런싱](06-load-balancing.md)
