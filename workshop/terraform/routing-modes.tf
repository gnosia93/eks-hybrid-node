# ---------------------------------------------------------------------------
# Pod CIDR 라우팅 모드별 리소스 (Lab 09)
#
#   terraform apply -var pod_routing_mode=<static|bgp|gateway|none>
#
#   | 모드    | 추가 리소스                                   | 온프레미스 RT      | TGW / EKS RT 의 Pod CIDR |
#   |---------|-----------------------------------------------|--------------------|--------------------------|
#   | static  | 없음 (기본값, 기존 Lab 04)                    | /25 -> 노드 (스크립트) | -> TGW                |
#   | bgp     | FRR 라우터 EC2 (가상 온프레미스 라우터)        | /16 -> FRR         | -> TGW                   |
#   | gateway | gateway 노드 그룹 2대 + IAM 정책 (eks.tf)     | 없음               | -> 게이트웨이 ENI (gateway 가 관리) |
#   | none    | 없음                                          | 없음               | 없음                     |
# ---------------------------------------------------------------------------
locals {
  pod_cidr_via_tgw = contains(["static", "bgp"], var.pod_routing_mode)
  bgp_enabled      = var.pod_routing_mode == "bgp"
  gateway_enabled  = var.pod_routing_mode == "gateway"

  onprem_subnet_cidr = module.onprem_vpc.private_subnets_cidr_blocks[0] # 10.80.1.0/24
  bgp_router_ip      = cidrhost(local.onprem_subnet_cidr, 250)          # 10.80.1.250
}

# ===========================================================================
# [bgp] 가상 온프레미스 라우터 (FRRouting)
#
#   실제 DC 의 ToR/코어 라우터 역할. 하이브리드 노드의 Cilium 이 BGP 로 노드별
#   PodCIDR(/25)을 광고하면 FRR(zebra)이 커널 라우팅 테이블에 설치하고,
#   VPC 에서 들어온 Pod 트래픽을 해당 노드로 전달합니다.
#
#   EKS VPC --(10.85/16)--> TGW --> 온프레미스 VPC RT (10.85/16 -> FRR ENI)
#     --> FRR 커널 라우트 (10.85.0.0/25 via node-1, BGP 학습) --> 하이브리드 노드
#
#   VPC 라우터는 BGP 를 하지 않으므로 "Pod CIDR 전체 -> FRR" 한 줄만 VPC RT 에 넣고,
#   노드별 세부 경로는 BGP 가 동적으로 관리합니다 (노드 추가/교체 시 스크립트 불필요).
# ===========================================================================
resource "aws_security_group" "bgp_router" {
  count = local.bgp_enabled ? 1 : 0

  name        = "${var.cluster_name}-bgp-router"
  description = "Virtual on-prem router (FRR)"
  vpc_id      = module.onprem_vpc.vpc_id
}

resource "aws_vpc_security_group_ingress_rule" "bgp_router_bgp" {
  count = local.bgp_enabled ? 1 : 0

  security_group_id = aws_security_group.bgp_router[0].id
  cidr_ipv4         = var.remote_node_cidr
  ip_protocol       = "tcp"
  from_port         = 179
  to_port           = 179
  description       = "BGP from hybrid nodes (Cilium)"
}

# 라우터가 전달(forward)하는 트래픽: EKS VPC -> 하이브리드 Pod
resource "aws_vpc_security_group_ingress_rule" "bgp_router_forward" {
  count = local.bgp_enabled ? 1 : 0

  security_group_id = aws_security_group.bgp_router[0].id
  cidr_ipv4         = var.eks_vpc_cidr
  ip_protocol       = "-1"
  description       = "Transit traffic from EKS VPC to hybrid pods"
}

resource "aws_vpc_security_group_ingress_rule" "bgp_router_ssh" {
  count = local.bgp_enabled ? 1 : 0

  security_group_id            = aws_security_group.bgp_router[0].id
  referenced_security_group_id = aws_security_group.eice.id
  ip_protocol                  = "tcp"
  from_port                    = 22
  to_port                      = 22
  description                  = "SSH via EC2 Instance Connect Endpoint"
}

resource "aws_vpc_security_group_egress_rule" "bgp_router_all" {
  count = local.bgp_enabled ? 1 : 0

  security_group_id = aws_security_group.bgp_router[0].id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "-1"
}

resource "aws_vpc_security_group_egress_rule" "eice_ssh_router" {
  count = local.bgp_enabled ? 1 : 0

  security_group_id            = aws_security_group.eice.id
  referenced_security_group_id = aws_security_group.bgp_router[0].id
  ip_protocol                  = "tcp"
  from_port                    = 22
  to_port                      = 22
}

resource "aws_instance" "bgp_router" {
  count = local.bgp_enabled ? 1 : 0

  ami                    = data.aws_ami.ubuntu.id
  instance_type          = var.bgp_router_instance_type
  subnet_id              = module.onprem_vpc.private_subnets[0]
  private_ip             = local.bgp_router_ip
  vpc_security_group_ids = [aws_security_group.bgp_router[0].id]
  key_name               = aws_key_pair.hybrid.key_name

  # 자신이 목적지가 아닌 패킷(10.85.x.x)을 전달하려면 필수
  source_dest_check = false

  metadata_options {
    http_tokens = "required"
  }

  user_data_replace_on_change = true
  user_data = templatefile("${path.module}/templates/frr-router.sh.tftpl", {
    router_ip    = local.bgp_router_ip
    router_asn   = var.bgp_router_asn
    cilium_asn   = var.bgp_cilium_asn
    node_subnet  = local.onprem_subnet_cidr
    pod_cidr     = var.remote_pod_cidr
    pod_mask_max = 28
  })

  # apt 로 FRR 을 설치하려면 인터넷 경로(TGW -> EKS VPC NAT)가 먼저 있어야 함
  depends_on = [aws_route.onprem_to_eks, aws_ec2_transit_gateway_route.default_egress]

  tags = { Name = "${var.cluster_name}-onprem-router" }
}

# 온프레미스 VPC: Pod CIDR 전체 -> FRR 라우터 (노드별 /25 는 FRR 이 BGP 로 학습)
# 주의: static 모드의 /25 라우트가 남아 있으면 longest-prefix 로 그쪽이 우선합니다.
#       BGP 로 전환할 때 scripts/remove-pod-routes.sh 로 /25 라우트를 지우세요.
resource "aws_route" "onprem_pod_via_router" {
  count = local.bgp_enabled ? length(local.onprem_rt_ids) : 0

  route_table_id         = local.onprem_rt_ids[count.index]
  destination_cidr_block = var.remote_pod_cidr
  network_interface_id   = aws_instance.bgp_router[0].primary_network_interface_id
}

# ===========================================================================
# [gateway] EKS Hybrid Nodes gateway 용 IAM 정책
#   gateway 노드 그룹(eks.tf)의 노드 Role 에 연결합니다.
#   - Route 관리 4개: gateway 리더가 EKS VPC RT 에 "Pod CIDR -> 자기 ENI" 를 씀
#   - ModifyNetworkInterfaceAttribute: 부팅 시 user data 가 source/dest check 를 끔
#   (공식 문서는 Pod Identity 를 권장. 워크샵은 노드에 taint 가 걸린 전용 그룹이라 노드 Role 사용)
#   https://docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-gateway-getting-started.html
# ===========================================================================
resource "aws_iam_policy" "hybrid_gateway" {
  count = local.gateway_enabled ? 1 : 0

  name        = "${var.cluster_name}-hybrid-gateway"
  description = "EKS Hybrid Nodes gateway: VPC route table management + source/dest check"
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = [
        "ec2:DescribeRouteTables",
        "ec2:CreateRoute",
        "ec2:ReplaceRoute",
        "ec2:DescribeInstances",
        "ec2:ModifyNetworkInterfaceAttribute",
      ]
      Resource = "*"
    }]
  })
}
