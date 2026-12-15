# ---------------------------------------------------------------------------
# Transit Gateway = 실제 환경의 Site-to-Site VPN / Direct Connect 역할
#
# [워크샵에서 테스트 가능한 것]
#   - TGW 첨부 / 라우트 테이블(association, propagation, static route)
#   - VPC 라우트 테이블 -> TGW 경로
#   - TGW 를 통과하는 실제 트래픽: 컨트롤 플레인 -> kubelet(10250), 웹훅,
#     클라우드 Pod <-> 하이브리드 Pod, ALB -> 하이브리드 Pod
#
# [워크샵에서 테스트 불가능한 것] (실제 온프레미스 장비/회선이 없기 때문)
#   - VPN 첨부: IPsec 터널 수립, 터널 2개 이중화, Customer Gateway 설정
#   - DX: Direct Connect Gateway + Transit VIF, MACsec, 회선 장애
#   - BGP: 온프레미스 라우터가 Node/Pod CIDR 을 광고 -> TGW 자동 전파
#          (여기서는 onprem VPC 첨부의 자동 전파 + Pod CIDR 정적 라우트로 대체)
#   - DX 우선 / VPN 백업 페일오버, ECMP
#   - 실제 WAN 특성: 지연(RTT), 대역폭 제한, IPsec MTU(약 1400) 와 PMTUD
#     (TGW VPC 첨부는 리전 내부라 지연이 매우 작고 MTU 8500 까지 허용)
#   자세한 설명: docs/08-transit-gateway.md 8.9, docs/09-connectivity-vpn-vs-dx.md
# ---------------------------------------------------------------------------
resource "aws_ec2_transit_gateway" "this" {
  description                     = "${var.cluster_name} hybrid connectivity (simulates VPN/DX)"
  default_route_table_association = "enable"
  default_route_table_propagation = "enable"

  tags = { Name = "${var.cluster_name}-tgw" }
}

resource "aws_ec2_transit_gateway_vpc_attachment" "eks" {
  transit_gateway_id = aws_ec2_transit_gateway.this.id
  vpc_id             = module.eks_vpc.vpc_id
  subnet_ids         = module.eks_vpc.private_subnets

  tags = { Name = "${var.cluster_name}-tgw-eks" }
}

resource "aws_ec2_transit_gateway_vpc_attachment" "onprem" {
  transit_gateway_id = aws_ec2_transit_gateway.this.id
  vpc_id             = module.onprem_vpc.vpc_id
  subnet_ids         = module.onprem_vpc.private_subnets

  tags = { Name = "${var.cluster_name}-tgw-onprem" }
}

# Pod CIDR 은 VPC CIDR 이 아니므로 자동 전파되지 않음 -> 정적 라우트 추가
# (실환경에서는 온프레미스 라우터가 BGP 로 광고하거나 VGW/DXGW 에 정적 라우트 추가)
resource "aws_ec2_transit_gateway_route" "remote_pod" {
  destination_cidr_block         = var.remote_pod_cidr
  transit_gateway_attachment_id  = aws_ec2_transit_gateway_vpc_attachment.onprem.id
  transit_gateway_route_table_id = aws_ec2_transit_gateway.this.association_default_route_table_id
}

# 중앙 집중 egress: 온프레미스 VPC 의 인터넷 트래픽(0.0.0.0/0)을 EKS VPC 로 보내 NAT 사용
# (EKS VPC 의 TGW 첨부 서브넷 = private 서브넷 -> 0.0.0.0/0 -> NAT -> IGW,
#  응답은 public 라우트 테이블의 10.80.0.0/16 -> TGW 로 복귀)
resource "aws_ec2_transit_gateway_route" "default_egress" {
  destination_cidr_block         = "0.0.0.0/0"
  transit_gateway_attachment_id  = aws_ec2_transit_gateway_vpc_attachment.eks.id
  transit_gateway_route_table_id = aws_ec2_transit_gateway.this.association_default_route_table_id
}

# ---------------------------------------------------------------------------
# VPC 라우트 테이블
# ---------------------------------------------------------------------------
locals {
  eks_rt_ids    = concat(module.eks_vpc.private_route_table_ids, module.eks_vpc.public_route_table_ids)
  remote_cidrs  = [var.remote_node_cidr, var.remote_pod_cidr]
  eks_rt_routes = setproduct(range(length(local.eks_rt_ids)), range(length(local.remote_cidrs)))

  onprem_rt_ids = concat(module.onprem_vpc.private_route_table_ids, module.onprem_vpc.public_route_table_ids)
}

# EKS VPC -> 온프레미스 노드/Pod CIDR 은 TGW 로
resource "aws_route" "eks_to_remote" {
  count = length(local.eks_rt_routes)

  route_table_id         = local.eks_rt_ids[local.eks_rt_routes[count.index][0]]
  destination_cidr_block = local.remote_cidrs[local.eks_rt_routes[count.index][1]]
  transit_gateway_id     = aws_ec2_transit_gateway.this.id

  depends_on = [aws_ec2_transit_gateway_vpc_attachment.eks]
}

# 온프레미스 -> 모든 목적지(EKS VPC + 인터넷)는 TGW 로
resource "aws_route" "onprem_to_eks" {
  count = length(local.onprem_rt_ids)

  route_table_id         = local.onprem_rt_ids[count.index]
  destination_cidr_block = "0.0.0.0/0"
  transit_gateway_id     = aws_ec2_transit_gateway.this.id

  depends_on = [aws_ec2_transit_gateway_vpc_attachment.onprem]
}

# 참고: 온프레미스 VPC 내부에서 "Pod CIDR(/25 단위) -> 해당 노드 ENI" 라우트는
#       Cilium 이 노드별 PodCIDR 을 할당한 뒤에야 알 수 있으므로
#       Lab 04 에서 scripts/add-pod-routes.sh 로 추가합니다.
#       (실환경의 'BGP 로 Pod CIDR 광고' 또는 '라우터 정적 라우트'에 해당)
