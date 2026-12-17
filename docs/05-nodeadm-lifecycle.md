# 05. nodeadm 과 노드 수명주기

## 5.1 nodeadm 이란?

`nodeadm` 은 AWS 가 제공하는 **하이브리드 노드 설치·조인·업그레이드·제거 CLI** 입니다.

| 명령 | 설명 |
|---|---|
| `nodeadm install <k8s-version> --credential-provider <ssm\|iam-ra>` | containerd, kubelet, kubectl, CNI 플러그인, aws-iam-authenticator, ecr-credential-provider, SSM agent 또는 signing helper 설치 |
| `nodeadm init -c file://nodeConfig.yaml` | 자격증명 구성 → 클러스터 정보 조회 → kubelet 구성·시작 → 클러스터 조인 |
| `nodeadm upgrade <k8s-version> -c file://nodeConfig.yaml` | 노드 구성요소를 새 K8s 버전으로 교체 |
| `nodeadm uninstall` | 구성요소 제거 + (SSM) 관리형 인스턴스 등록 해제 |
| `nodeadm debug -c file://nodeConfig.yaml` | 네트워크·자격증명·엔드포인트 연결성 진단 |
| `nodeadm config check -c file://nodeConfig.yaml` | NodeConfig 검증 |

다운로드:
```bash
# x86_64
curl -OL 'https://hybrid-assets.eks.amazonaws.com/releases/latest/bin/linux/amd64/nodeadm'
# arm64
curl -OL 'https://hybrid-assets.eks.amazonaws.com/releases/latest/bin/linux/arm64/nodeadm'
chmod +x nodeadm
```

> 폐쇄망: `nodeadm install` 이 받아오는 아티팩트를 사전 다운로드해 사내 저장소에 미러링하거나, 미리 설치된 **골든 이미지**(Packer 로 빌드)를 사용합니다. AWS 는 하이브리드 노드용 OS 이미지 빌드 템플릿을 공개하고 있습니다 (`eks-hybrid` 이미지 빌더 – 최신 문서 확인).

## 5.2 NodeConfig

### SSM
```yaml
apiVersion: node.eks.aws/v1alpha1
kind: NodeConfig
spec:
  cluster:
    name: my-cluster
    region: ap-northeast-2
  hybrid:
    ssm:
      activationCode: <ACTIVATION_CODE>
      activationId: <ACTIVATION_ID>
```

### IAM Roles Anywhere
```yaml
apiVersion: node.eks.aws/v1alpha1
kind: NodeConfig
spec:
  cluster:
    name: my-cluster
    region: ap-northeast-2
  hybrid:
    iamRolesAnywhere:
      nodeName: factory-a-node-01          # 인증서 CN 과 일치 (필수, 최대 64자, Profile 에 acceptRoleSessionName 활성화 필요)
      trustAnchorArn: arn:aws:rolesanywhere:ap-northeast-2:111122223333:trust-anchor/...
      profileArn: arn:aws:rolesanywhere:ap-northeast-2:111122223333:profile/...
      roleArn: arn:aws:iam::111122223333:role/AmazonEKSHybridNodesRole
      certificatePath: /etc/iam/pki/server.pem
      privateKeyPath: /etc/iam/pki/server.key
```

### kubelet / containerd 커스터마이즈 (예)
```yaml
spec:
  kubelet:
    config:
      maxPods: 110
      shutdownGracePeriod: 30s
    flags:
      - --node-labels=topology.kubernetes.io/zone=site-a,workload=edge
      - --register-with-taints=dedicated=gpu:NoSchedule
  containerd:
    config: |
      [plugins."io.containerd.grpc.v1.cri".registry.mirrors."docker.io"]
        endpoint = ["https://registry.internal.example.com"]
```

## 5.3 수명주기 전체 흐름

```mermaid
stateDiagram-v2
    [*] --> Provisioned: 서버/VM 준비 (OS 설치)
    Provisioned --> Installed: nodeadm install
    Installed --> Joined: nodeadm init
    Joined --> Ready: CNI 동작
    Ready --> Cordoned: kubectl cordon / drain
    Cordoned --> Upgraded: nodeadm upgrade
    Upgraded --> Ready: kubectl uncordon
    Cordoned --> Removed: nodeadm uninstall + kubectl delete node
    Removed --> [*]
```

## 5.4 업그레이드 전략

**순서: 컨트롤 플레인 먼저 → 노드 나중**. 노드 kubelet 은 컨트롤 플레인보다 새 버전일 수 없고, 버전 스큐 정책 범위 안에 있어야 합니다.

| 전략 | 방법 | 장단점 |
|---|---|---|
| **인플레이스** | drain → `nodeadm upgrade` → uncordon | 추가 하드웨어 불필요 / 롤백이 번거로움 |
| **교체(Blue/Green)** | 새 노드(새 버전) 조인 → 기존 노드 drain → uninstall | 안전·롤백 용이 / 여유 용량 필요 |

```bash
kubectl drain mi-0123456789abcdef0 --ignore-daemonsets --delete-emptydir-data
sudo nodeadm upgrade 1.34 -c file://nodeConfig.yaml
kubectl uncordon mi-0123456789abcdef0
```

OS 패치(커널 업데이트, 재부팅)도 같은 drain → 작업 → uncordon 패턴을 사용하고, **PodDisruptionBudget** 을 미리 설정해 두세요.

## 5.5 노드 제거

```bash
kubectl drain <node> --ignore-daemonsets --delete-emptydir-data
sudo nodeadm uninstall            # 노드에서
kubectl delete node <node>        # 클러스터에서
```
- SSM 방식은 `uninstall` 이 관리형 인스턴스 등록 해제까지 수행 (Role 에 권한 필요)
- 재조인 시: SSM 은 새 활성화(또는 남은 등록 수)가 필요하고 새 `mi-` ID 를 받습니다

---
이전: [04. 보안 / IAM](04-security-iam.md) · 다음: [06. 운영](06-operations.md)
