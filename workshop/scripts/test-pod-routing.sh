#!/usr/bin/env bash
# Pod CIDR 라우팅 모드(static / bgp / gateway / none)별 연결성 매트릭스를 측정합니다.
# 모든 모드에서 같은 테스트를 실행해 결과를 비교하세요 (Lab 09).
#
# 사전: Lab 05 데모 앱(demo 네임스페이스), source workshop/scripts/env.sh
# 선택: Lab 06 ALB Ingress 가 있으면 ALB 경로도 측정
set -uo pipefail

NS=demo
T=5 # 각 테스트 타임아웃(초)

CLIENT=$(kubectl -n $NS get pod -l app=cloud-client -o jsonpath='{.items[0].metadata.name}' 2>/dev/null)
WEB=$(kubectl -n $NS get pod -l app=onprem-web -o jsonpath='{.items[0].metadata.name}' 2>/dev/null)
if [ -z "$CLIENT" ] || [ -z "$WEB" ]; then
  echo "demo 앱이 없습니다. 먼저 kubectl apply -f workshop/manifests/demo-app.yaml (Lab 05)" >&2
  exit 1
fi
WEB_IP=$(kubectl -n $NS get pod "$WEB" -o jsonpath='{.status.podIP}')
WEB_NODE_IP=$(kubectl -n $NS get pod "$WEB" -o jsonpath='{.status.hostIP}')
CLIENT_IP=$(kubectl -n $NS get pod "$CLIENT" -o jsonpath='{.status.podIP}')

PASS="✅"
FAIL="❌"
row() { printf '| %-2s | %-44s | %-34s | %s |\n' "$1" "$2" "$3" "$4"; }

echo
echo "POD_ROUTING_MODE=${POD_ROUTING_MODE:-unknown}  (cloud-client=$CLIENT_IP, onprem-web=$WEB_IP @ node $WEB_NODE_IP)"
echo
row "#" "경로" "의미" "결과"
row "--" "--------------------------------------------" "----------------------------------" "----"

# 1) 클라우드 Pod -> 하이브리드 Pod (Service ClusterIP, kube-proxy DNAT -> 10.85.x.x)
if kubectl -n $NS exec "$CLIENT" -- wget -qO- -T $T http://onprem-web >/dev/null 2>&1; then R=$PASS; else R=$FAIL; fi
row 1 "클라우드 Pod -> Service(onprem-web)" "Service 엔드포인트가 하이브리드 Pod" "$R"

# 2) 클라우드 Pod -> 하이브리드 Pod IP 직접
if kubectl -n $NS exec "$CLIENT" -- wget -qO- -T $T "http://$WEB_IP" >/dev/null 2>&1; then R=$PASS; else R=$FAIL; fi
row 2 "클라우드 Pod -> 하이브리드 Pod IP" "Pod CIDR 이 VPC 에서 라우팅되는가" "$R"

# 3) 컨트롤 플레인 -> 하이브리드 Pod IP (API 서버 프록시 = 웹훅/API Aggregation 과 같은 경로)
if kubectl get --request-timeout=${T}s --raw "/api/v1/namespaces/$NS/pods/$WEB:80/proxy/" >/dev/null 2>&1; then R=$PASS; else R=$FAIL; fi
row 3 "컨트롤 플레인 -> 하이브리드 Pod IP" "하이브리드 노드에서 웹훅 실행 가능?" "$R"

# 4) 컨트롤 플레인 -> kubelet (노드 IP:10250, logs/exec)
if kubectl -n $NS exec "$WEB" -- true >/dev/null 2>&1; then R=$PASS; else R=$FAIL; fi
row 4 "컨트롤 플레인 -> kubelet (exec/logs)" "노드 IP 경로 (모든 모드에서 필요)" "$R"

# 5) 하이브리드 Pod -> 클라우드 Pod (busybox 는 80 미개방: exit 7 = 도달, 28 = 타임아웃)
kubectl -n $NS exec "$WEB" -- curl -s -m $T -o /dev/null "http://$CLIENT_IP:80" >/dev/null 2>&1
RC=$?
case $RC in
  7) R="$PASS (refused=도달)" ;;
  0) R=$PASS ;;
  *) R="$FAIL (exit=$RC)" ;;
esac
row 5 "하이브리드 Pod -> 클라우드 Pod IP" "아웃바운드 (SNAT 또는 터널)" "$R"

# 6) 클라우드 Pod -> 하이브리드 노드 IP:NodePort (none 모드의 대안 경로)
NP=$(kubectl -n $NS get svc onprem-web-np -o jsonpath='{.spec.ports[0].nodePort}' 2>/dev/null)
if [ -n "$NP" ]; then
  if kubectl -n $NS exec "$CLIENT" -- wget -qO- -T $T "http://$WEB_NODE_IP:$NP" >/dev/null 2>&1; then R=$PASS; else R=$FAIL; fi
  row 6 "클라우드 Pod -> 노드 IP:NodePort" "Pod CIDR 없이 노드 IP 로 노출" "$R"
else
  row 6 "클라우드 Pod -> 노드 IP:NodePort" "(onprem-web-np Service 없음)" "-"
fi

# 7) ALB -> 하이브리드 Pod IP 타깃 (Lab 06)
ALB=$(kubectl -n $NS get ingress onprem-web -o jsonpath='{.status.loadBalancer.ingress[0].hostname}' 2>/dev/null)
if [ -n "$ALB" ]; then
  if curl -s -m $T -o /dev/null -w '%{http_code}' "http://$ALB" 2>/dev/null | grep -q '^2'; then R=$PASS; else R=$FAIL; fi
  row 7 "ALB -> 하이브리드 Pod IP (IP 타깃)" "타깃 상태 반영까지 1~3분 걸릴 수 있음" "$R"
else
  row 7 "ALB -> 하이브리드 Pod IP (IP 타깃)" "(Ingress 없음 - Lab 06)" "-"
fi
echo
