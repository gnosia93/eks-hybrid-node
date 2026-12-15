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
  node_security_group_additional_rules = {
    hybrid_ingress_all = {
      description = "Hybrid nodes and pods to cloud nodes"
      type        = "ingress"
      protocol    = "-1"
      from_port   = 0
      to_port     = 0
      cidr_blocks = [var.remote_node_cidr, var.remote_pod_cidr]
    }
  }

  cluster_addons = {
    vpc-cni = {
      before_compute = true # 클라우드 노드 전용 (하이브리드 노드에는 스케줄되지 않음)
    }
    kube-proxy             = {}
    coredns                = {}
    eks-pod-identity-agent = {}
  }

  # 클라우드 노드 그룹 (웹훅/컨트롤러/CoreDNS 등 실행 - "혼합 모드")
  eks_managed_node_groups = {
    cloud = {
      ami_type       = "AL2023_x86_64_STANDARD"
      instance_types = [var.cloud_node_instance_type]
      min_size       = 1
      max_size       = 3
      desired_size   = 2
    }
  }

  # ★ 하이브리드 노드 Role 을 HYBRID_LINUX 타입 Access Entry 로 등록
  access_entries = {
    hybrid_nodes = {
      principal_arn = aws_iam_role.hybrid_nodes.arn
      type          = "HYBRID_LINUX"
    }
  }
}
