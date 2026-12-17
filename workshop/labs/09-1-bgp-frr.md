# Lab 09-1. BGP: 가상 온프레미스 라우터(FRRouting) + Cilium BGP

## 목표
- 오픈소스 라우터 **FRRouting(FRR)** 을 EC2 에 올려 온프레미스 ToR/코어 라우터 역할을 맡김
- 하이브리드 노드의 **Cilium BGP Control Plane** 이 노드별 PodCIDR 을 라우터에 광고하는 것 확인
- 정적 라우트(`add-pod-routes.sh`) 없이 Pod 통신이 되는 것, 그리고 **노드 장애 시 경로가 자동으로 빠지는 것**을 확인

> 💡 FRR 의 `vtysh` CLI 는 Cisco IOS 와 문법이 거의 같습니다 (`router bgp`, `neighbor`, `show bgp summary`). 고객의 Cisco/Arista 라우터 설정과 그대로 비교할 수 있습니다.

## 아키텍처

```mermaid
flowchart LR
    subgraph EKSVPC["EKS VPC 10.0.0.0/16"]
        C["cloud-client Pod / ALB / 컨트롤 플레인"]
    end
    TGW(("TGW"))
    subgraph ONP["가상 온프레미스 VPC 10.80.1.0/24"]
        RT["VPC 라우트 테이블<br/>10.85.0.0/16 → FRR ENI"]
        R["onprem-router (FRR)<br/>10.80.1.250 · AS 65000"]
        N1["onprem-node-1 · AS 65001<br/>PodCIDR 10.85.0.0/25"]
        N2["onprem-node-2 · AS 65001<br/>PodCIDR 10.85.0.128/25"]
    end
    C -->|"10.85/16"| TGW --> RT --> R
    N1 <-. "eBGP TCP 179<br/>광고: 10.85.0.0/25" .-> R
    N2 <-. "eBGP TCP 179<br/>광고: 10.85.0.128/25" .-> R
    R -->|"10.85.0.0/25 via 10.80.1.10 (BGP)"| N1
    R -->|"10.85.0.128/25 via 10.80.1.20 (BGP)"| N2
```

VPC 라우터는 BGP 를 하지 않으므로 VPC 라우트 테이블에는 **"Pod CIDR 전체 → FRR" 한 줄**만 넣습니다. 노드별 세부 경로(/25)는 FRR 이 BGP 로 학습해 커널 라우팅 테이블에 설치합니다. 실제 DC 에서는 ToR 라우터가 이 두 역할을 함께 합니다.

| 워크샵 | 실환경 |
|---|---|
| FRR EC2 (`onprem-router`) | 고객 ToR/코어 라우터 (Cisco, Arista, Juniper 등) |
| 온프레미스 VPC RT `10.85/16 → FRR` | (불필요. 라우터가 직접 L3 게이트웨이) |
| TGW 정적 라우트 `10.85/16 → onprem` | 엣지 라우터 ↔ AWS(VPN/DX) BGP 로 광고 (이 랩의 범위 밖, 아래 참고) |

## 1. 시작 상태 확인 (static)

```bash
source workshop/scripts/env.sh
./workshop/scripts/test-pod-routing.sh      # 모두 ✅ 인지 확인
```

## 2. FRR 라우터 배포

```bash
terraform -chdir=workshop/terraform apply -var pod_routing_mode=bgp
source workshop/scripts/env.sh
# POD_ROUTING_MODE=bgp (BGP_ROUTER_IP=10.80.1.250, BGP_ROUTER_ID=i-0...)
```

Terraform 이 추가하는 것:

| 리소스 | 내용 |
|---|---|
| `aws_instance.bgp_router` | Ubuntu 22.04 + FRR. `source_dest_check = false`, IP 고정 10.80.1.250 |
| `aws_security_group.bgp_router` | TCP 179 ← 노드 대역, 전체 ← EKS VPC (전달 트래픽), SSH ← EICE |
| `aws_route.onprem_pod_via_router` | 온프레미스 VPC RT: `10.85.0.0/16 → FRR ENI` |

> 이 시점에는 static 모드의 `/25 → 노드` 라우트가 아직 남아 있습니다. **longest-prefix 매칭**으로 /25 가 /16 보다 우선하므로 트래픽은 여전히 정적 경로로 흐릅니다. BGP 가 준비된 뒤 4단계에서 /25 를 지워 전환합니다.

라우터 접속용 함수를 만듭니다 (bash/zsh 공용):
```bash
rtr() {
  (cd workshop/terraform && ssh -i hybrid-node-key.pem -o StrictHostKeyChecking=accept-new \
    -o ProxyCommand="aws ec2-instance-connect open-tunnel --region $AWS_REGION --instance-id %h" \
    ubuntu@$BGP_ROUTER_ID "$@")
}

rtr "cloud-init status --wait"                 # FRR 설치 완료 대기 (1~3분)
rtr "sudo vtysh -c 'show running-config'"
```
```
router bgp 65000
 bgp router-id 10.80.1.250
 no bgp ebgp-requires-policy
 neighbor CILIUM peer-group
 neighbor CILIUM remote-as 65001
 neighbor CILIUM timers 3 9
 bgp listen range 10.80.1.0/24 peer-group CILIUM
 !
 address-family ipv4 unicast
  neighbor CILIUM prefix-list HYBRID-POD-IN in
  neighbor CILIUM prefix-list DENY-ALL out
 exit-address-family
```

| 설정 | 의미 | 실환경 체크 |
|---|---|---|
| `bgp listen range 10.80.1.0/24` | 노드 서브넷의 **아무 노드나** 동적 피어로 수용. 노드를 추가할 때 라우터 설정을 바꾸지 않아도 됨 | 고객 라우터가 dynamic neighbor 를 지원하는지 (Cisco `bgp listen range`, Arista `bgp listen range`, Juniper `allow`) |
| `prefix-list HYBRID-POD-IN in` | Pod CIDR 범위만 수용 | 네트워크팀이 반드시 요구하는 항목. 엉뚱한 경로 유입 차단 |
| `DENY-ALL out` | 노드에는 아무 경로도 광고하지 않음 | Cilium 은 받은 경로를 커널에 설치하지 않음 |
| `timers 3 9` | keepalive 3초 / hold 9초 | 기본값(60/180)이면 노드 장애 감지에 최대 3분 |
| (dynamic neighbor 의 한계) | Cilium agent 재시작 시 Graceful Restart 가 경로를 유지하지 못함 | 실험 ③ 참고. 무중단이 중요하면 노드별 고정 neighbor |

Cisco IOS 로 같은 설정을 하면:
```
router bgp 65000
 bgp router-id 10.80.1.250
 bgp listen range 10.80.1.0/24 peer-group CILIUM
 neighbor CILIUM peer-group
 neighbor CILIUM remote-as 65001
 neighbor CILIUM timers 3 9
 address-family ipv4
  neighbor CILIUM activate
  neighbor CILIUM prefix-list HYBRID-POD-IN in
  neighbor CILIUM prefix-list DENY-ALL out
!
ip prefix-list HYBRID-POD-IN seq 10 permit 10.85.0.0/16 le 28
ip prefix-list DENY-ALL seq 10 deny 0.0.0.0/0 le 32
```

## 3. Cilium BGP Control Plane 활성화

```bash
export CILIUM_VERSION=$(helm -n kube-system list -f '^cilium$' -o json | jq -r '.[0].chart' | sed 's/^cilium-//')
echo $CILIUM_VERSION

helm upgrade cilium oci://public.ecr.aws/eks/cilium/cilium \
  --version $CILIUM_VERSION -n kube-system --reuse-values \
  --set bgpControlPlane.enabled=true

kubectl -n kube-system rollout restart deploy/cilium-operator ds/cilium
kubectl -n kube-system rollout status ds/cilium --timeout=5m
kubectl api-resources | grep -i ciliumbgp       # BGP CRD 가 생겼는지
```

BGP 리소스 적용 (라우터 IP/ASN 은 Terraform 기본값 기준):
```bash
cat workshop/manifests/cilium-bgp.yaml
kubectl apply -f workshop/manifests/cilium-bgp.yaml
```

| 리소스 | 역할 |
|---|---|
| `CiliumBGPClusterConfig` | `compute-type=hybrid` 노드가 AS 65001 로 10.80.1.250(AS 65000)과 피어링 |
| `CiliumBGPPeerConfig` | 타이머 3/9초, Graceful Restart, `advertise: pod-cidr` 광고 선택 |
| `CiliumBGPAdvertisement` | 각 노드의 **PodCIDR** 광고 |

## 4. 피어링·경로 확인

Cilium 쪽 (리소스를 적용하고 10초쯤 지나야 `established` 가 됩니다. 바로 실행하면 `No resources found` / `active` 로 보일 수 있음):
```bash
kubectl get ciliumbgpnodeconfigs
for p in $(kubectl -n kube-system get pods -l k8s-app=cilium -o name); do
  kubectl -n kube-system exec $p -c cilium-agent -- cilium-dbg bgp peers
done
```
```
Local AS   Peer AS   Peer Address      Session       Uptime   Family         Received   Advertised
65001      65000     10.80.1.250:179   established   6s       ipv4/unicast   0          2
```
실제로 광고 중인 prefix 는 아래 명령으로 봅니다 (노드마다 자기 PodCIDR 1개):
```bash
kubectl -n kube-system exec ds/cilium -c cilium-agent -- cilium-dbg bgp routes advertised ipv4 unicast
```
```
VRouter   Peer          Prefix         NextHop      Age   Attrs
65001     10.80.1.250   10.85.0.0/25   10.80.1.56   20s   [{Origin: i} {AsPath: 65001} {Nexthop: 10.80.1.56}]
```

라우터 쪽:
```bash
rtr "sudo vtysh -c 'show bgp summary'"
rtr "sudo vtysh -c 'show ip route bgp'"
```
```
Neighbor        V         AS   MsgRcvd   MsgSent   TblVer  InQ OutQ  Up/Down State/PfxRcd   PfxSnt Desc
*10.80.1.8      4      65001         7         6        0    0    0 00:00:11            1        0 N/A
*10.80.1.56     4      65001         7         6        0    0    0 00:00:11            1        0 N/A
* - dynamic neighbor
2 dynamic neighbor(s), limit 100

B>* 10.85.0.0/25 [20/0] via 10.80.1.56, ens5, weight 1, 00:00:11
B>* 10.85.0.128/25 [20/0] via 10.80.1.8, ens5, weight 1, 00:00:12
```
- `*` 는 `listen range` 로 들어온 **동적 피어**입니다.
- `B>*` 는 BGP 로 학습해 **커널에 설치된** 경로입니다 (`rtr "ip route"` 로도 확인 가능).

## 5. 정적 라우트 제거 → BGP 경로로 전환

```bash
./workshop/scripts/remove-pod-routes.sh      # /25 → 노드 정적 라우트 삭제 (/16 → FRR 은 남김)

aws ec2 describe-route-tables --route-table-ids $(echo $ONPREM_RT_IDS) \
  --query 'RouteTables[].Routes[?starts_with(DestinationCidrBlock, `"10.85"`)].[DestinationCidrBlock,NetworkInterfaceId,InstanceId]' --output table
# 10.85.0.0/16 → eni-... (FRR) 한 줄만 남아야 함

./workshop/scripts/test-pod-routing.sh
```
1~7번이 static 과 같이 모두 ✅ 이면 성공입니다. 이제 Pod 트래픽은 **FRR 을 거쳐** 노드로 갑니다.

경로에 라우터가 끼어 있는지 직접 확인:
```bash
CLIENT=$(kubectl -n demo get pod -l app=cloud-client -o jsonpath='{.items[0].metadata.name}')
WEB_IP=$(kubectl -n demo get pod -l app=onprem-web -o jsonpath='{.items[0].status.podIP}')
kubectl -n demo exec $CLIENT -- traceroute -n -w 1 -m 5 $WEB_IP
```
```
 1  10.0.2.190  0.009 ms ...     ← 클라우드 노드 (VPC CNI)
 2  *  *  *                       ← TGW (응답 안 함)
 3  10.80.1.250  1.637 ms ...    ← FRR 라우터
 4  10.80.1.8  13.423 ms ...     ← 하이브리드 노드 (이후 Pod 까지)
```

## 6. 실험 ① – 광고 철회

```bash
kubectl delete ciliumbgpadvertisement pod-cidr
sleep 5
rtr "sudo vtysh -c 'show ip route bgp'"     # 경로가 사라짐
./workshop/scripts/test-pod-routing.sh      # 1·2·3·7 ❌, 4·5 ✅

kubectl apply -f workshop/manifests/cilium-bgp.yaml
sleep 5
./workshop/scripts/test-pod-routing.sh      # 다시 모두 ✅
```
**관찰**: Lab 07 의 "라우트 누락" 실험과 증상이 같습니다. kubelet(노드 IP) 경로는 살아 있고 Pod CIDR 경로만 끊깁니다. 실환경에서 "BGP 세션은 Up 인데 Pod 통신이 안 된다"면 **광고(Advertisement) 셀렉터**와 **라우터의 prefix-list** 를 먼저 보세요.

## 7. 실험 ② – 노드 장애 시 경로 자동 철회

정적 라우트는 노드가 죽어도 그대로 남아 트래픽을 블랙홀로 보냅니다. BGP 는 hold timer 가 끝나면 경로를 뺍니다.

하이브리드 노드 1(node-1)에서 BGP 만 차단합니다 (SSH·kubelet 은 유지):
```bash
# node-1 에서
sudo iptables -I OUTPUT 1 -p tcp --dport 179 -j DROP
sudo iptables -I INPUT  1 -p tcp --sport 179 -j DROP
date
```
로컬에서 라우터를 관찰합니다:
```bash
for i in $(seq 1 15); do date +%T; rtr "sudo vtysh -c 'show ip route bgp'" | grep '^B'; sleep 3; done
```
측정 결과 (2026-12-17): 차단 후 **약 7~8초**(hold time 9초) 만에 node-1 의 /25 가 사라졌고, node-2 경로는 영향이 없었습니다.
```
03:02:55 차단
03:02:59 2 routes
03:03:03 1 routes     ← node-1 경로 철회
```

복구:
```bash
# node-1 에서
sudo iptables -D OUTPUT -p tcp --dport 179 -j DROP
sudo iptables -D INPUT  -p tcp --sport 179 -j DROP
```
약 5~8초 안에 세션이 다시 `established` 되고 경로가 돌아옵니다.

## 7-1. 실험 ③ – Cilium agent 재시작과 Graceful Restart (dynamic vs 고정 neighbor)

Cilium agent 를 재시작(업그레이드)하면 BGP 세션이 잠깐 끊깁니다. Graceful Restart(GR)는 이때 라우터가 경로를 **stale 로 유지**하게 해 주는 기능입니다. 그런데 라우터의 neighbor 설정 방식에 따라 결과가 다릅니다.

트래픽을 0.5초 간격으로 보내면서 agent 를 재시작해 봅니다:
```bash
CLIENT=$(kubectl -n demo get pod -l app=cloud-client -o jsonpath='{.items[0].metadata.name}')
WEB_IP=$(kubectl -n demo get pod -l app=onprem-web -o jsonpath='{.items[0].status.podIP}')
kubectl -n demo exec $CLIENT -- sh -c "i=0; while [ \$i -lt 150 ]; do wget -qO- -T 1 http://$WEB_IP >/dev/null 2>&1 && echo ok || echo FAIL; i=\$((i+1)); sleep 0.5; done" > /tmp/gr.log &
sleep 5; kubectl -n kube-system rollout restart ds/cilium; kubectl -n kube-system rollout status ds/cilium; wait
echo "ok=$(grep -c ok /tmp/gr.log) FAIL=$(grep -c FAIL /tmp/gr.log)"
rtr "sudo journalctl -u frr --since '3 min ago' --no-pager | grep ADJCHANGE"
```

측정 결과 (2026-12-17, FRR 8.1):

| 라우터 neighbor 방식 | agent 재시작 중 요청 실패 | 라우터 로그 | 노드 장애(hold 만료) 시 |
|---|---|---|---|
| dynamic (`bgp listen range`, 기본 구성) | **150개 중 6개 (약 9초)** | `Down Neighbor deleted` → 경로 즉시 삭제 | 약 7~8초 후 철회 |
| 고정 (`neighbor 10.80.1.8 peer-group CILIUM`) | **150개 중 0개** | `Down NSF peer closed the session` → GR 로 경로 유지 | 약 7초 후 철회 (stale 유지 안 함) |

GR 협상 자체는 두 방식 모두 됩니다 (`show bgp neighbors <IP>` → `Graceful Restart Capability: advertised and received`). 하지만 **dynamic neighbor 는 세션이 끊기면 피어 자체가 삭제되므로 stale 경로를 붙잡을 대상이 없습니다.**

고정 neighbor 로 바꿔 보려면 (`listen range` 를 먼저 지워야 같은 IP 로 고정 neighbor 를 만들 수 있음):
```bash
# 하이브리드 노드 IP 로 고정 neighbor 생성 (노드 IP 는 환경마다 다르므로 kubectl 로 조회)
HN_IPS=$(kubectl get nodes -l eks.amazonaws.com/compute-type=hybrid \
  -o jsonpath='{.items[*].status.addresses[?(@.type=="InternalIP")].address}')
NB=""; for ip in $(echo $HN_IPS); do NB="$NB -c 'neighbor $ip peer-group CILIUM'"; done
echo "$NB"
rtr "sudo vtysh -c 'conf t' -c 'router bgp 65000' \
  -c 'no bgp listen range 10.80.1.0/24 peer-group CILIUM' $NB -c 'end'"
sleep 15
rtr "sudo vtysh -c 'show bgp summary'" | grep 10.80.1     # '*' 표시(dynamic) 없이 Established + PfxRcd 1
```

> 💡 **실환경 권장**: 노드 업그레이드·Cilium 업그레이드가 잦은 운영 환경이라면 라우터에 **노드별 고정 neighbor** 를 두는 편이 무중단입니다. 대신 노드를 추가할 때마다 네트워크팀이 neighbor 를 추가해야 합니다. 노드 증감이 잦아 dynamic neighbor 를 쓴다면, Cilium 업그레이드 시 수 초 단절을 감안하고 노드를 하나씩(`maxUnavailable: 1`) 롤링하세요.

## 8. static 으로 원복

```bash
kubectl delete -f workshop/manifests/cilium-bgp.yaml

# FRR 라우터와 /16 → FRR 라우트 삭제 (이 순간부터 /25 를 넣기 전까지 Pod 경로 단절)
terraform -chdir=workshop/terraform apply -var pod_routing_mode=static
source workshop/scripts/env.sh
./workshop/scripts/add-pod-routes.sh
./workshop/scripts/test-pod-routing.sh
```
`bgpControlPlane.enabled=true` 는 그대로 둬도 BGP 리소스가 없으면 아무 동작도 하지 않습니다.

## 트러블슈팅

| 증상 | 확인 |
|---|---|
| `cilium-dbg bgp peers` 가 비어 있음 | `bgpControlPlane.enabled` 적용 후 operator·agent 재시작 여부, 노드에 `eks.amazonaws.com/compute-type=hybrid` 레이블 |
| 세션이 `active`/`connect` 에서 멈춤 | 라우터 SG 의 TCP 179 ← 10.80.0.0/16, `rtr "sudo systemctl status frr"`, `cloud-init status` (FRR 설치 실패 시 `/var/log/cloud-init-output.log`) |
| 세션은 `established` 인데 `PfxRcd` 가 0 | `CiliumBGPAdvertisement` 레이블과 PeerConfig 의 `matchLabels` 일치 여부, 라우터 prefix-list 범위 |
| 경로는 있는데 Pod 통신 실패 | 온프레미스 RT 에 `/16 → FRR` 존재, FRR `source_dest_check=false`, 라우터 `sysctl net.ipv4.ip_forward=1` |
| 정적 라우트를 지우기 전과 결과가 같음 | 아직 /25 정적 라우트가 남아 있어 그쪽으로 흐르는 중 (`remove-pod-routes.sh`) |

## (심화) TGW 구간까지 BGP 로 – TGW Connect

이 랩은 **노드 ↔ 온프레미스 라우터** 구간(README ④)만 BGP 로 바꿨고, **온프레미스 ↔ AWS** 구간(README ①)은 여전히 TGW 정적 라우트(`10.85/16 → onprem`)입니다. 이 구간까지 BGP 로 바꾸려면:

- **TGW Connect 첨부**: 기존 VPC 첨부를 전송로로 GRE 터널을 만들고, 그 위에서 FRR ↔ TGW 가 BGP 로 경로를 주고받습니다. FRR 이 Pod CIDR 을 광고하면 TGW 정적 라우트가 필요 없어집니다. SD-WAN 장비 연동과 같은 구조입니다 ([docs/08 8.5 (5)](../../docs/08-transit-gateway.md)).
- **Site-to-Site VPN**: strongSwan + FRR, 또는 VyOS 로 Customer Gateway 를 만들어 IPsec 터널 위 BGP 를 테스트합니다.

---
이전: [Lab 09. 개요](09-routing-modes.md) · 다음: [Lab 09-2. Static](09-2-static.md)
