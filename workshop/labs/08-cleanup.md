# Lab 08. 리소스 정리

> ⚠️ 순서가 중요합니다. **ALB → LBC → 수동 라우트 → SSM → Terraform** 순서로 삭제해야
> Terraform 이 모르는 리소스(ALB, 보안그룹, 정적 라우트) 때문에 `destroy` 가 실패하지 않습니다.

```bash
source workshop/scripts/env.sh
```

## 0. (Lab 09 를 진행했다면) 라우팅 모드별 정리

`echo $POD_ROUTING_MODE` 로 현재 모드를 확인합니다. 각 서브 랩의 "static 으로 원복"까지 마쳤다면 건너뜁니다.

| 모드 | 정리 |
|---|---|
| `static` | 없음 |
| `bgp` | `kubectl delete -f workshop/manifests/cilium-bgp.yaml --ignore-not-found` (FRR 라우터는 5단계 destroy 에서 삭제) |
| `gateway` | **반드시** gateway 를 먼저 지우고 VPC RT 라우트를 삭제 (아래) |
| `none` | `kubectl -n demo delete svc onprem-web-np --ignore-not-found` |

```bash
# gateway 모드였을 때만
helm uninstall eks-hybrid-nodes-gateway -n eks-hybrid-nodes-gateway || true
for RT in $(echo $EKS_RT_IDS); do
  aws ec2 delete-route --route-table-id $RT --destination-cidr-block $REMOTE_POD_CIDR || true
done
```
> gateway 가 만든 `10.85/16 → 게이트웨이 ENI` 라우트는 Terraform 이 모르는 리소스입니다. gateway 를 먼저 내리고 라우트를 지워 두면, destroy 중에 gateway 가 라우트를 다시 쓰는 일 없이 깔끔하게 정리됩니다.

## 1. Kubernetes 리소스 (ALB 삭제)
```bash
kubectl delete -f workshop/manifests/ingress-alb.yaml --ignore-not-found
# ALB 가 삭제될 때까지 대기 (1~2분)
kubectl -n demo get ingress
kubectl delete ns demo
kubectl delete pod hyb-test --ignore-not-found
```

## 2. AWS Load Balancer Controller 및 IAM
```bash
helm uninstall aws-load-balancer-controller -n kube-system || true

aws iam detach-role-policy --role-name ${CLUSTER_NAME}-lbc-role \
  --policy-arn arn:aws:iam::${ACCOUNT_ID}:policy/${CLUSTER_NAME}-AWSLBCPolicy || true
aws iam delete-role --role-name ${CLUSTER_NAME}-lbc-role || true
aws iam delete-policy --policy-arn arn:aws:iam::${ACCOUNT_ID}:policy/${CLUSTER_NAME}-AWSLBCPolicy || true
```

## 3. 하이브리드 노드 제거 (선택 – 실환경 절차 연습)
각 노드에서 `sudo nodeadm uninstall` 후 `kubectl delete node <mi-...>`.
(건너뛰어도 4단계의 스크립트가 SSM 등록을 정리합니다)

## 4. Pod CIDR 라우트 · SSM 정리
```bash
./workshop/scripts/remove-pod-routes.sh
./workshop/scripts/cleanup-ssm.sh
```

## 5. Terraform destroy
```bash
terraform -chdir=workshop/terraform destroy    # 약 15분
rm -rf workshop/out
```

## 6. 잔여 리소스 확인
```bash
aws ec2 describe-instances --filters Name=tag:Name,Values=${CLUSTER_NAME}-onprem-router Name=instance-state-name,Values=running --query 'Reservations[].Instances[].InstanceId'   # Lab 09-1
aws iam get-policy --policy-arn arn:aws:iam::${ACCOUNT_ID}:policy/${CLUSTER_NAME}-hybrid-gateway 2>/dev/null || echo "gateway policy 없음"   # Lab 09-3
aws ec2 describe-transit-gateways --filters Name=tag:Name,Values=${CLUSTER_NAME}-tgw --query 'TransitGateways[].State'
aws elbv2 describe-load-balancers --query "LoadBalancers[?contains(LoadBalancerName,'k8s-demo')].LoadBalancerName"
aws ssm describe-activations --query "ActivationList[?DefaultInstanceName=='eks-hybrid-${CLUSTER_NAME}']"
aws eks list-clusters
```
모두 비어 있거나 `deleted` 이면 정리 완료입니다. 수고하셨습니다! 🎉
