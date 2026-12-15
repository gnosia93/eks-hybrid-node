# Lab 08. 리소스 정리

> ⚠️ 순서가 중요합니다. **ALB → LBC → 수동 라우트 → SSM → Terraform** 순서로 삭제해야
> Terraform 이 모르는 리소스(ALB, 보안그룹, 정적 라우트) 때문에 `destroy` 가 실패하지 않습니다.

```bash
source workshop/scripts/env.sh
```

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
aws ec2 describe-transit-gateways --filters Name=tag:Name,Values=${CLUSTER_NAME}-tgw --query 'TransitGateways[].State'
aws elbv2 describe-load-balancers --query "LoadBalancers[?contains(LoadBalancerName,'k8s-demo')].LoadBalancerName"
aws ssm describe-activations --query "ActivationList[?DefaultInstanceName=='eks-hybrid-${CLUSTER_NAME}']"
aws eks list-clusters
```
모두 비어 있거나 `deleted` 이면 정리 완료입니다. 수고하셨습니다! 🎉
