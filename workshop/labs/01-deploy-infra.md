# Lab 01. 인프라 배포 (EKS + 가상 온프레미스 + Transit Gateway)

## 목표
- Remote Network 가 설정된 EKS 클러스터 생성
- 가상 온프레미스 VPC 와 Transit Gateway 로 하이브리드 연결 구성
- 하이브리드 노드가 될 서버(EC2) 준비

## 1. Terraform 코드 살펴보기

| 파일 | 내용 | 핵심 포인트 |
|---|---|---|
| `vpc.tf` | EKS VPC(10.0.0.0/16), 가상 온프레미스 VPC(10.80.0.0/16) | 온프레미스 VPC 는 자체 NAT 없이 **TGW → EKS VPC NAT** 로 인터넷 출구 (중앙 집중 egress, EIP 1개) |
| `tgw.tf` | TGW, 두 VPC 첨부, 라우트 | **Pod CIDR 정적 라우트**는 자동 전파되지 않으므로 직접 추가 |
| `eks.tf` | EKS 클러스터, 클라우드 노드 그룹, 애드온, Access Entry | `cluster_remote_network_config`, `HYBRID_LINUX` |
| `iam.tf` | Hybrid Nodes IAM Role | 신뢰 주체 `ssm.amazonaws.com` |
| `onprem-nodes.tf` | 하이브리드 노드용 Ubuntu 서버, 보안그룹(=DC 방화벽), EICE | IAM 프로파일 없음, `source_dest_check=false` |

핵심 설정을 먼저 확인해 보세요.
```bash
grep -n -A8 'cluster_remote_network_config' workshop/terraform/eks.tf
grep -n -B2 -A3 'HYBRID_LINUX' workshop/terraform/eks.tf
```

## 2. 배포

```bash
cd workshop/terraform
terraform init
terraform plan -out tfplan
terraform apply tfplan        # 약 15~20분
cd ../..
```

> 💡 퍼블릭 엔드포인트를 내 IP 로 제한하려면:
> `terraform apply -var 'cluster_endpoint_public_access_cidrs=["<내IP>/32","<EKS VPC NAT EIP>/32"]'`
> (클라우드 노드와 하이브리드 노드 모두 EKS VPC NAT 로 나가므로, NAT EIP 는 첫 apply 후에 알 수 있어 실습에서는 기본값 사용)
>
> ⚠️ 리전당 Elastic IP 한도(기본 5개)가 차 있으면 NAT 생성이 `AddressLimitExceeded` 로 실패합니다. 사용 중인 EIP 를 확인하세요: `aws ec2 describe-addresses --query 'length(Addresses)'`

## 3. 환경 변수 및 kubectl 설정

```bash
source workshop/scripts/env.sh
aws eks update-kubeconfig --region $AWS_REGION --name $CLUSTER_NAME
kubectl get nodes -L eks.amazonaws.com/compute-type
```
지금은 **클라우드 노드 2대만** 보입니다.

## 4. 클러스터의 Remote Network 설정 확인

```bash
aws eks describe-cluster --name $CLUSTER_NAME \
  --query 'cluster.{version:version,auth:accessConfig.authenticationMode,remote:remoteNetworkConfig,endpointPublic:resourcesVpcConfig.endpointPublicAccess}' \
  --output json
```
기대 결과:
```json
{
  "auth": "API",
  "remote": {
    "remoteNodeNetworks": [{ "cidrs": ["10.80.0.0/16"] }],
    "remotePodNetworks":  [{ "cidrs": ["10.85.0.0/16"] }]
  },
  ...
}
```

## 5. 하이브리드 연결(TGW) 라우팅 확인

```bash
TGW_RT=$(aws ec2 describe-transit-gateways --filters Name=tag:Name,Values=${CLUSTER_NAME}-tgw Name=state,Values=available \
  --query 'TransitGateways[0].Options.AssociationDefaultRouteTableId' --output text)

aws ec2 search-transit-gateway-routes --transit-gateway-route-table-id $TGW_RT \
  --filters Name=state,Values=active \
  --query 'Routes[].{CIDR:DestinationCidrBlock,Type:Type,To:TransitGatewayAttachments[0].ResourceId}' --output table
```
워크샵 실측 결과:
```
+--------------+-------------------------+--------------+
|     CIDR     |           To            |    Type      |
+--------------+-------------------------+--------------+
|  0.0.0.0/0   |  vpc-(EKS VPC)          |  static      |
|  10.0.0.0/16 |  vpc-(EKS VPC)          |  propagated  |
|  10.80.0.0/16|  vpc-(온프레미스 VPC)    |  propagated  |
|  10.85.0.0/16|  vpc-(온프레미스 VPC)    |  static      |
+--------------+-------------------------+--------------+
```
- `10.0.0.0/16`, `10.80.0.0/16` : **propagated** (VPC 첨부가 자동 전파)
- `10.85.0.0/16` : **static** (Pod CIDR 은 직접 추가)
- `0.0.0.0/0` : **static** (온프레미스의 인터넷 트래픽을 EKS VPC NAT 로 – 중앙 집중 egress)

EKS VPC 라우트 테이블:
```bash
aws ec2 describe-route-tables --filters Name=vpc-id,Values=$EKS_VPC_ID \
  --query 'RouteTables[].Routes[?TransitGatewayId!=`null`].[DestinationCidrBlock,TransitGatewayId]' --output text | sort -u
```

> 📖 왜 3곳(VPC/TGW/온프레미스)의 라우팅이 모두 필요한지 [docs/08-transit-gateway.md](../../docs/08-transit-gateway.md#83-hybrid-nodes-에서-tgw-의-역할) 를 참고하세요.

## 6. 가상 온프레미스 서버 접속 테스트

```bash
terraform -chdir=workshop/terraform output -json ssh_commands | jq -r '.[]'
```
출력된 명령을 `workshop/terraform` 디렉터리에서 실행합니다 (키 파일이 그곳에 있음).
```bash
cd workshop/terraform
ssh -i hybrid-node-key.pem -o ProxyCommand='aws ec2-instance-connect open-tunnel --region ap-northeast-2 --instance-id %h' ubuntu@i-0abc...
```

서버 안에서 "온프레미스 서버" 상태를 확인합니다:
```bash
hostname                                   # onprem-node-1
ip -4 addr show | grep inet                # 10.80.1.x
curl -s -m 3 -o /dev/null -w 'IMDS HTTP %{http_code}\n' http://169.254.169.254/latest/meta-data/   # 401 = 토큰 없이 접근 불가 (정상, IMDSv2 필수)
aws sts get-caller-identity 2>&1 | head -1 # AWS 자격증명 없음 (정상) - aws cli 미설치일 수 있음
```
> 이 서버에는 **IAM 인스턴스 프로파일이 없습니다.** 실제 온프레미스 서버처럼, AWS 자격증명은 Lab 02~03 의 SSM 하이브리드 활성화로만 받게 됩니다.

## ✅ 체크포인트
- [ ] `describe-cluster` 에 remoteNetworkConfig 확인
- [ ] TGW 라우트 테이블에 10.0/16, 10.80/16, 10.85/16 확인
- [ ] 하이브리드 노드 서버 SSH 접속 성공

---
다음: [Lab 02. 자격증명 준비](02-credentials.md)
