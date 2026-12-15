# Lab 06. ALB 로 온프레미스 Pod 노출 (AWS Load Balancer Controller)

## 목표
- AWS 리전의 ALB 가 **온프레미스 Pod IP 를 직접 타깃**으로 등록하는 구조 이해
- 웹훅을 가진 컨트롤러를 클라우드 노드에 배치하는 **혼합 모드** 패턴 실습

```mermaid
flowchart LR
    U["인터넷 사용자"] --> ALB["ALB<br/>(EKS VPC 퍼블릭 서브넷)"]
    ALB -- "IP 타깃 10.85.x.x:80<br/>(TGW 경유)" --> P1["onprem-web Pod<br/>node-1"]
    ALB --> P2["onprem-web Pod<br/>node-2"]
    LBC["AWS LBC<br/>(클라우드 노드)"] -. "타깃 등록<br/>(AvailabilityZone=all)" .-> ALB
```

> 이 구성은 Remote Pod Network 가 **라우팅 가능**해야 합니다 (Lab 04). 라우팅이 불가능한 환경이라면 온프레미스 LB(MetalLB, Cilium LB IPAM, F5 등)를 사용합니다.

## 1. IAM 정책/Role 생성 (Pod Identity)

```bash
source workshop/scripts/env.sh
LBC_VERSION=v3.8.0    # 설치할 Helm 차트의 appVersion 과 맞출 것 (helm search repo eks/aws-load-balancer-controller)

curl -fsSL -o /tmp/lbc-iam-policy.json \
  https://raw.githubusercontent.com/kubernetes-sigs/aws-load-balancer-controller/${LBC_VERSION}/docs/install/iam_policy.json

LBC_POLICY_ARN=$(aws iam create-policy --policy-name ${CLUSTER_NAME}-AWSLBCPolicy \
  --policy-document file:///tmp/lbc-iam-policy.json --query Policy.Arn --output text)

cat > /tmp/pod-identity-trust.json <<'EOF'
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": { "Service": "pods.eks.amazonaws.com" },
    "Action": ["sts:AssumeRole", "sts:TagSession"]
  }]
}
EOF

aws iam create-role --role-name ${CLUSTER_NAME}-lbc-role \
  --assume-role-policy-document file:///tmp/pod-identity-trust.json >/dev/null
aws iam attach-role-policy --role-name ${CLUSTER_NAME}-lbc-role --policy-arn $LBC_POLICY_ARN

aws eks create-pod-identity-association --cluster-name $CLUSTER_NAME \
  --namespace kube-system --service-account aws-load-balancer-controller \
  --role-arn arn:aws:iam::${ACCOUNT_ID}:role/${CLUSTER_NAME}-lbc-role
```

## 2. AWS Load Balancer Controller 설치 (클라우드 노드)

```bash
helm repo add eks https://aws.github.io/eks-charts
helm repo update

helm install aws-load-balancer-controller eks/aws-load-balancer-controller \
  -n kube-system \
  --set clusterName=$CLUSTER_NAME \
  --set region=$AWS_REGION \
  --set vpcId=$EKS_VPC_ID \
  -f workshop/manifests/lbc-values.yaml

kubectl -n kube-system rollout status deploy/aws-load-balancer-controller
kubectl -n kube-system get pods -l app.kubernetes.io/name=aws-load-balancer-controller -o wide
```
LBC Pod 은 **클라우드 노드**에서 실행됩니다. LBC 는 Admission Webhook 을 가지고 있어서, 컨트롤 플레인이 웹훅 Pod 을 호출할 수 있는 위치(클라우드 노드 또는 라우팅 가능한 하이브리드 Pod)에 있어야 합니다.

## 3. Ingress 생성

```bash
kubectl apply -f workshop/manifests/ingress-alb.yaml
kubectl -n demo get ingress onprem-web -w   # ADDRESS 가 나올 때까지 (2~3분)
```

## 4. 타깃 그룹 확인

```bash
# LBC 가 만든 TargetGroupBinding 에서 타깃 그룹 ARN 조회
TG_ARN=$(kubectl -n demo get targetgroupbindings -o jsonpath='{.items[0].spec.targetGroupARN}')
aws elbv2 describe-target-health --target-group-arn $TG_ARN \
  --query 'TargetHealthDescriptions[].{IP:Target.Id,AZ:Target.AvailabilityZone,State:TargetHealth.State}' --output table
```
```
|  IP           |  AZ   |  State   |
|  10.85.0.12   |  all  |  healthy |
|  10.85.0.140  |  all  |  healthy |
```
> **AZ = all** : VPC 밖(온프레미스) IP 를 타깃으로 등록할 때의 설정입니다.

## 5. 접속 테스트

```bash
ALB=$(kubectl -n demo get ingress onprem-web -o jsonpath='{.status.loadBalancer.ingress[0].hostname}')
for i in $(seq 1 6); do curl -s http://$ALB; done
```

## 💥 트러블슈팅
| 증상 | 확인 |
|---|---|
| 타깃 `unhealthy` | EKS VPC **퍼블릭** 라우트 테이블에 10.85/16 → TGW, 온프레미스 SG 가 10.0/16 허용, Pod CIDR 라우트(Lab 04) |
| Ingress ADDRESS 안 나옴 | `kubectl -n kube-system logs deploy/aws-load-balancer-controller`, 퍼블릭 서브넷 태그 `kubernetes.io/role/elb=1` |
| LBC 권한 오류 | Pod Identity association, `eks-pod-identity-agent` 애드온 |

## ✅ 체크포인트
- [ ] LBC 가 클라우드 노드에서 실행
- [ ] 타깃 그룹에 온프레미스 Pod IP (AZ=all) healthy
- [ ] ALB DNS 로 온프레미스 앱 응답

---
다음: [Lab 07. Day-2 운영](07-day2-operations.md)
