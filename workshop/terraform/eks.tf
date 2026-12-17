# ---------------------------------------------------------------------------
# EKS 클러스터 (Hybrid Nodes 활성화)
# ---------------------------------------------------------------------------
module "eks" {
  source  = "terraform-aws-modules/eks/aws"
  version = "~> 20.36"

  cluster_name    = var.cluster_name
  cluster_version = var.cluster_version

  cluster_service_ipv4_cidr = var.service_cidr

  # 하이브리드 노드는 퍼블릭 또는 프라이빗 엔드포인트 중 하나를 사용
  # 실습은 퍼블릭(온프레미스 VPC 의 NAT 를 통해 접근). 프라이빗 구성은 docs/03-networking.md 참고
  cluster_endpoint_public_access       = true
  cluster_endpoint_private_access      = false
  cluster_endpoint_public_access_cidrs = var.cluster_endpoint_public_access_cidrs

  # Hybrid Nodes 는 Access Entry(API 인증 모드) 필요
  authentication_mode                      = "API"
  enable_cluster_creator_admin_permissions = true

  vpc_id     = module.eks_vpc.vpc_id
  subnet_ids = module.eks_vpc.private_subnets

  # ★ Hybrid Nodes 핵심 설정: 원격 노드/Pod 네트워크
  cluster_remote_network_config = {
    remote_node_networks = {
      cidrs = [var.remote_node_cidr]
    }
    remote_pod_networks = {
      cidrs = [var.remote_pod_cidr]
    }
  }

  # 컨트롤 플레인(클러스터 ENI) <- 하이브리드 노드/Pod 의 443 접근
  cluster_security_group_additional_rules = {
    hybrid_ingress_443 = {
      description = "Hybrid nodes and pods to API server"
      type        = "ingress"
      protocol    = "tcp"
      from_port   = 443
      to_port     = 443
      cidr_blocks = [var.remote_node_cidr, var.remote_pod_cidr]
    }
    hybrid_egress_all = {
      description = "Control plane to kubelet(10250) and webhooks on hybrid nodes"
      type        = "egress"
      protocol    = "-1"
      from_port   = 0
      to_port     = 0
      cidr_blocks = [var.remote_node_cidr, var.remote_pod_cidr]
    }
  }

  # 클라우드 노드 <- 하이브리드 노드/Pod (CoreDNS, 크로스 환경 Pod 통신)
  node_security_group_additional_rules = merge(
    {
      hybrid_ingress_all = {
        description = "Hybrid nodes and pods to cloud nodes"
        type        = "ingress"
        protocol    = "-1"
        from_port   = 0
        to_port     = 0
        cidr_blocks = [var.remote_node_cidr, var.remote_pod_cidr]
      }
    },
    # [gateway] VPC 에서 하이브리드 Pod 로 가는 트래픽(컨트롤 플레인 웹훅, ALB, 클라우드 Pod)이
    #           게이트웨이 노드 ENI 를 거쳐 VXLAN 으로 전달되므로 EKS VPC 전체에서 수신 허용
    {
      for k, v in {
        vpc_ingress_all_for_gateway = {
          description = "Transit traffic to hybrid pods via Hybrid Nodes gateway"
          type        = "ingress"
          protocol    = "-1"
          from_port   = 0
          to_port     = 0
          cidr_blocks = [var.eks_vpc_cidr]
        }
      } : k => v if local.gateway_enabled
    }
  )

  cluster_addons = {
    vpc-cni = {
      before_compute = true # 클라우드 노드 전용 (하이브리드 노드에는 스케줄되지 않음)
    }
    kube-proxy             = {}
    coredns                = {}
    eks-pod-identity-agent = {}
  }

  # 클라우드 노드 그룹 (웹훅/컨트롤러/CoreDNS 등 실행 - "혼합 모드")
  eks_managed_node_groups = merge(
    {
      cloud = {
        ami_type       = "AL2023_x86_64_STANDARD"
        instance_types = [var.cloud_node_instance_type]
        min_size       = 1
        max_size       = 3
        desired_size   = 2
      }
    },
    # [gateway] EKS Hybrid Nodes gateway 전용 노드 그룹 (pod_routing_mode = gateway 일 때만)
    #   - label/taint: gateway Helm 차트의 nodeSelector/toleration 과 일치
    #   - source/dest check 해제: 부팅 시 user data 로 primary ENI 에 적용
    #   https://docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-gateway-getting-started.html
    {
      for k, v in {
        gateway = {
          ami_type       = "AL2023_x86_64_STANDARD"
          instance_types = [var.gateway_node_instance_type]
          min_size       = 2
          max_size       = 2
          desired_size   = 2

          labels = { "hybrid-gateway-node" = "true" }
          taints = {
            gateway = { key = "hybrid-gateway-node", effect = "NO_SCHEDULE" }
          }

          iam_role_additional_policies = {
            hybrid_gateway = one(aws_iam_policy.hybrid_gateway[*].arn)
          }

          cloudinit_pre_nodeadm = [{
            content_type = "text/x-shellscript"
            content      = <<-EOT
              #!/bin/bash
              TOKEN=$(curl -s -X PUT "http://169.254.169.254/latest/api/token" -H "X-aws-ec2-metadata-token-ttl-seconds: 60")
              MD="http://169.254.169.254/latest/meta-data"
              MAC=$(curl -s -H "X-aws-ec2-metadata-token: $TOKEN" $MD/mac)
              ENI_ID=$(curl -s -H "X-aws-ec2-metadata-token: $TOKEN" "$MD/network/interfaces/macs/$MAC/interface-id")
              REGION=$(curl -s -H "X-aws-ec2-metadata-token: $TOKEN" $MD/placement/region)
              aws ec2 modify-network-interface-attribute --network-interface-id "$ENI_ID" --no-source-dest-check --region "$REGION"
            EOT
          }]
        }
      } : k => v if local.gateway_enabled
    }
  )

  # ★ 하이브리드 노드 Role 을 HYBRID_LINUX 타입 Access Entry 로 등록
  access_entries = {
    hybrid_nodes = {
      principal_arn = aws_iam_role.hybrid_nodes.arn
      type          = "HYBRID_LINUX"
    }
  }
}
