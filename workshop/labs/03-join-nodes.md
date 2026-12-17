# Lab 03. nodeadm 으로 온프레미스 서버 조인

## 목표
- `nodeadm install` / `nodeadm init` 동작 이해
- 하이브리드 노드 2대를 클러스터에 조인 (CNI 설치 전이므로 `NotReady`)

## 1. 파일 복사 (로컬 터미널)

```bash
source workshop/scripts/env.sh
cd workshop/terraform

for ID in $(echo $HYBRID_INSTANCE_IDS); do   # $(echo) 는 zsh 에서도 단어 분리됨
  scp -i hybrid-node-key.pem -o StrictHostKeyChecking=accept-new \
    -o ProxyCommand="aws ec2-instance-connect open-tunnel --region $AWS_REGION --instance-id %h" \
    ../out/nodeConfig.yaml ../scripts/join-node.sh ubuntu@${ID}:~/
done
cd ../..
```

## 2. 노드 조인 (각 하이브리드 노드에서)

각 노드에 SSH 접속 후:

```bash
# 사전 점검 (docs/07 체크리스트의 일부)
swapon --show; timedatectl | grep synchronized; uname -r

# 조인 (클러스터 버전과 동일하게. 예: 1.35)
sudo ./join-node.sh 1.35 ./nodeConfig.yaml
```

> 클러스터 버전은 로컬에서 `echo $CLUSTER_VERSION` 으로 확인하세요.

### 스크립트가 하는 일 (직접 한 단계씩 실행해 봐도 좋습니다)

```bash
# 1) nodeadm 다운로드
curl -OL https://hybrid-assets.eks.amazonaws.com/releases/latest/bin/linux/amd64/nodeadm
chmod +x nodeadm

# 2) 구성요소 설치: containerd, kubelet, kubectl, CNI plugins, SSM agent,
#    aws-iam-authenticator, ecr-credential-provider
sudo ./nodeadm install 1.35 --credential-provider ssm

# 3) 초기화 및 조인
sudo ./nodeadm init -c file://nodeConfig.yaml
```

`nodeadm init` 중 일어나는 일:
1. SSM Agent 를 Activation 으로 등록 → `mi-xxxxxxxx` 발급
2. Hybrid Nodes Role 임시 자격증명 획득 (`/root/.aws/credentials` 자동 갱신)
3. 사전 검증: `eks:ListAccessEntries` 로 HYBRID_LINUX Access Entry 확인, 노드 → API 엔드포인트 연결 확인
4. `eks:DescribeCluster` 로 API 엔드포인트, CA, Service CIDR 조회
5. kubelet 구성 생성 및 시작 → API 서버에 Node 등록

## 3. 노드에서 확인

```bash
sudo systemctl status kubelet --no-pager | head -5
sudo systemctl status amazon-ssm-agent --no-pager | head -5
sudo cat /var/lib/amazon/ssm/registration 2>/dev/null; echo
sudo journalctl -u kubelet --no-pager | tail -20
```
> kubelet 로그에 `network plugin is not ready: cni config uninitialized` 가 보이면 **정상**입니다 (Lab 04 에서 해결).

## 4. 클러스터에서 확인 (로컬 터미널)

```bash
kubectl get nodes -o wide -L eks.amazonaws.com/compute-type
```
```
NAME                   STATUS     ROLES  ...  INTERNAL-IP  ...  COMPUTE-TYPE
ip-10-0-1-xx...        Ready      <none>      10.0.1.xx
ip-10-0-2-xx...        Ready      <none>      10.0.2.xx
mi-0a1b2c3d4e5f6a7b8   NotReady   <none>      10.80.1.xx        hybrid
mi-0f9e8d7c6b5a4f3e2   NotReady   <none>      10.80.1.yy        hybrid
```

SSM 콘솔(Fleet Manager) 또는 CLI 에서 관리형 인스턴스 확인 (조인 직후에는 목록이 비어 있을 수 있음. 1~2분 뒤 다시 실행):
```bash
aws ssm describe-instance-information --filters Key=ResourceType,Values=ManagedInstance \
  --query 'InstanceInformationList[].{Id:InstanceId,Name:Name,IP:IPAddress,Ping:PingStatus}' --output table
```

EKS 콘솔 → 클러스터 → **Compute** 탭에서도 하이브리드 노드를 볼 수 있습니다.

### kubelet ↔ 컨트롤 플레인 경로 확인
```bash
# 컨트롤 플레인 → kubelet(10250) 이 TGW 경유로 동작하는지 확인
kubectl -n kube-system get pods -o wide --field-selector spec.nodeName=$(kubectl get nodes -l eks.amazonaws.com/compute-type=hybrid -o jsonpath='{.items[0].metadata.name}')
```
kube-proxy Pod 이 하이브리드 노드에 생성되어 있을 것입니다 (hostNetwork 이므로 CNI 없이도 실행).
```bash
KP=$(kubectl -n kube-system get pods -l k8s-app=kube-proxy -o wide | awk '/mi-/{print $1; exit}')
kubectl -n kube-system logs $KP | tail -3      # 성공하면 10250 경로 OK
```

## 💥 트러블슈팅

| 증상 | 확인 |
|---|---|
| `nodeadm init` 이 SSM 등록에서 실패 | Activation 만료/등록 수, 노드 → `ssm.<region>.amazonaws.com` 443, 시간 동기화 |
| `AccessDeniedException ... eks:DescribeCluster` / `eks:ListAccessEntries` | Role 정책 (`terraform/iam.tf`). 정책을 막 고쳤다면 1분 후 `sudo nodeadm init -c file://nodeConfig.yaml` 재실행 (install 은 다시 할 필요 없음) |
| 노드가 `kubectl get nodes` 에 안 보임 | Access Entry, `journalctl -u kubelet` 의 `Unauthorized` |
| `kubectl logs` 타임아웃 | EKS VPC 라우트 테이블의 10.80/16 → TGW, 온프레미스 SG 10250 |

진단 도구:
```bash
sudo nodeadm debug -c file://nodeConfig.yaml     # join-node.sh 가 /usr/local/bin 에 설치
```

## ✅ 체크포인트
- [ ] 하이브리드 노드 2대가 `NotReady` 로 등록
- [ ] 노드 이름이 `mi-` 로 시작, 레이블 `compute-type=hybrid`
- [ ] 하이브리드 노드의 kube-proxy 로그 조회 성공 (컨트롤 플레인 → kubelet 경로)

---
다음: [Lab 04. Cilium 설치](04-cni-cilium.md)
