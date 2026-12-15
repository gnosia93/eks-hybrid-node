# ---------------------------------------------------------------------------
# 가상 온프레미스 서버 (하이브리드 노드가 될 머신)
#
# ⚠️ EKS Hybrid Nodes 는 '온프레미스/엣지' 인프라용이며, 프로덕션에서 EC2 를
#    하이브리드 노드로 쓰는 것은 지원 대상이 아닙니다. 여기서는 실습 목적으로만 사용합니다.
#
# 실제 서버처럼 다루기 위해:
#   - IAM 인스턴스 프로파일 없음 (AWS 자격증명은 SSM 하이브리드 활성화로만 획득)
#   - 퍼블릭 IP 없음 (EC2 Instance Connect Endpoint 로 SSH)
# ---------------------------------------------------------------------------
data "aws_ami" "ubuntu" {
  most_recent = true
  owners      = ["099720109477"] # Canonical

  filter {
    name   = "name"
    values = ["ubuntu/images/hvm-ssd/ubuntu-jammy-22.04-amd64-server-*"]
  }
}

resource "tls_private_key" "hybrid" {
  algorithm = "ED25519"
}

resource "aws_key_pair" "hybrid" {
  key_name   = "${var.cluster_name}-hybrid-key"
  public_key = tls_private_key.hybrid.public_key_openssh
}

resource "local_sensitive_file" "hybrid_key" {
  content         = tls_private_key.hybrid.private_key_openssh
  filename        = "${path.module}/hybrid-node-key.pem"
  file_permission = "0600"
}

# --- Security Groups (실환경의 DC 방화벽 정책에 해당) -------------------------
resource "aws_security_group" "eice" {
  name        = "${var.cluster_name}-eice"
  description = "EC2 Instance Connect Endpoint"
  vpc_id      = module.onprem_vpc.vpc_id
}

resource "aws_security_group" "hybrid_nodes" {
  name        = "${var.cluster_name}-hybrid-nodes"
  description = "Hybrid nodes (simulated on-prem firewall)"
  vpc_id      = module.onprem_vpc.vpc_id
}

resource "aws_vpc_security_group_egress_rule" "eice_ssh" {
  security_group_id            = aws_security_group.eice.id
  referenced_security_group_id = aws_security_group.hybrid_nodes.id
  ip_protocol                  = "tcp"
  from_port                    = 22
  to_port                      = 22
}

resource "aws_vpc_security_group_ingress_rule" "hybrid_ssh" {
  security_group_id            = aws_security_group.hybrid_nodes.id
  referenced_security_group_id = aws_security_group.eice.id
  ip_protocol                  = "tcp"
  from_port                    = 22
  to_port                      = 22
  description                  = "SSH via EC2 Instance Connect Endpoint"
}

# EKS VPC(컨트롤 플레인 ENI -> kubelet 10250 / 웹훅, ALB -> Pod, 클라우드 Pod -> 하이브리드 Pod)
resource "aws_vpc_security_group_ingress_rule" "hybrid_from_eks_vpc" {
  security_group_id = aws_security_group.hybrid_nodes.id
  cidr_ipv4         = var.eks_vpc_cidr
  ip_protocol       = "-1"
  description       = "From EKS VPC (control plane, ALB, cloud pods)"
}

# 하이브리드 노드 간 (Cilium VXLAN 8472/udp, health 4240/tcp, kubelet 등)
resource "aws_vpc_security_group_ingress_rule" "hybrid_from_nodes" {
  security_group_id = aws_security_group.hybrid_nodes.id
  cidr_ipv4         = var.remote_node_cidr
  ip_protocol       = "-1"
  description       = "Node to node (CNI)"
}

resource "aws_vpc_security_group_ingress_rule" "hybrid_from_pods" {
  security_group_id = aws_security_group.hybrid_nodes.id
  cidr_ipv4         = var.remote_pod_cidr
  ip_protocol       = "-1"
  description       = "Pod to pod"
}

resource "aws_vpc_security_group_egress_rule" "hybrid_all" {
  security_group_id = aws_security_group.hybrid_nodes.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "-1"
}

resource "aws_ec2_instance_connect_endpoint" "onprem" {
  subnet_id          = module.onprem_vpc.private_subnets[0]
  security_group_ids = [aws_security_group.eice.id]

  tags = { Name = "${var.cluster_name}-eice" }
}

# --- 하이브리드 노드 서버 -------------------------------------------------------
resource "aws_instance" "hybrid_node" {
  count = var.hybrid_node_count

  ami                    = data.aws_ami.ubuntu.id
  instance_type          = var.hybrid_node_instance_type
  subnet_id              = module.onprem_vpc.private_subnets[0]
  vpc_security_group_ids = [aws_security_group.hybrid_nodes.id]
  key_name               = aws_key_pair.hybrid.key_name

  # Pod IP(10.85.x.x) 로 들어오는 트래픽을 받으려면 필수
  # (실제 서버에서는 불필요 - AWS VPC 고유 설정)
  source_dest_check = false

  root_block_device {
    volume_size = 50
    volume_type = "gp3"
  }

  metadata_options {
    http_tokens = "required"
  }

  # Ubuntu EC2 AMI 에 기본 설치된 snap 버전 SSM Agent 제거
  # (nodeadm 이 하이브리드 활성화용 SSM Agent 를 직접 설치하므로 충돌 방지)
  user_data = <<-EOF
    #!/bin/bash
    snap remove amazon-ssm-agent || true
    hostnamectl set-hostname onprem-node-${count.index + 1}
  EOF

  tags = { Name = "${var.cluster_name}-onprem-node-${count.index + 1}" }
}
