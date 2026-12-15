data "aws_availability_zones" "available" {
  state = "available"
}

locals {
  azs = slice(data.aws_availability_zones.available.names, 0, 2)
}

# ---------------------------------------------------------------------------
# 1) EKS VPC (AWS 리전 측)
# ---------------------------------------------------------------------------
module "eks_vpc" {
  source  = "terraform-aws-modules/vpc/aws"
  version = "~> 5.21"

  name = "${var.cluster_name}-eks-vpc"
  cidr = var.eks_vpc_cidr
  azs  = local.azs

  private_subnets = [for i, _ in local.azs : cidrsubnet(var.eks_vpc_cidr, 8, i + 1)]   # 10.0.1.0/24, 10.0.2.0/24
  public_subnets  = [for i, _ in local.azs : cidrsubnet(var.eks_vpc_cidr, 8, i + 101)] # 10.0.101.0/24, 10.0.102.0/24

  enable_nat_gateway = true
  single_nat_gateway = true

  public_subnet_tags = {
    "kubernetes.io/role/elb" = 1
  }
  private_subnet_tags = {
    "kubernetes.io/role/internal-elb" = 1
  }
}

# ---------------------------------------------------------------------------
# 2) 가상 온프레미스 VPC (데이터센터 역할)
#    실제 환경에서는 사내 DC 네트워크 + 방화벽 + 라우터에 해당
# ---------------------------------------------------------------------------
module "onprem_vpc" {
  source  = "terraform-aws-modules/vpc/aws"
  version = "~> 5.21"

  name = "${var.cluster_name}-onprem-vpc"
  cidr = var.remote_node_cidr
  azs  = [local.azs[0]]

  private_subnets = [cidrsubnet(var.remote_node_cidr, 8, 1)]   # 10.80.1.0/24 (하이브리드 노드)
  public_subnets  = [cidrsubnet(var.remote_node_cidr, 8, 101)] # 10.80.101.0/24 (NAT = DC 인터넷 출구)

  enable_nat_gateway = true
  single_nat_gateway = true
}
