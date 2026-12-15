data "aws_caller_identity" "current" {}
data "aws_partition" "current" {}

# ---------------------------------------------------------------------------
# Hybrid Nodes IAM Role
#   - 온프레미스 노드는 EC2 인스턴스 프로파일이 없으므로
#     SSM 하이브리드 활성화(또는 IAM Roles Anywhere)를 통해 이 Role 의 임시 자격증명을 받음
#   - 이 실습은 SSM 하이브리드 활성화 방식 사용
# ---------------------------------------------------------------------------
resource "aws_iam_role" "hybrid_nodes" {
  name = "${var.cluster_name}-hybrid-nodes-role"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ssm.amazonaws.com" }
      Action    = "sts:AssumeRole"
      Condition = {
        StringEquals = { "aws:SourceAccount" = data.aws_caller_identity.current.account_id }
        ArnEquals    = { "aws:SourceArn" = "arn:${data.aws_partition.current.partition}:ssm:${var.region}:${data.aws_caller_identity.current.account_id}:*" }
      }
    }]
  })
}

# SSM 에이전트 동작
resource "aws_iam_role_policy_attachment" "hybrid_ssm" {
  role       = aws_iam_role.hybrid_nodes.name
  policy_arn = "arn:${data.aws_partition.current.partition}:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

# ECR 이미지 Pull (EKS 애드온 이미지 등)
resource "aws_iam_role_policy_attachment" "hybrid_ecr" {
  role       = aws_iam_role.hybrid_nodes.name
  policy_arn = "arn:${data.aws_partition.current.partition}:iam::aws:policy/AmazonEC2ContainerRegistryPullOnly"
}

# nodeadm 이 클러스터 정보 조회 + 노드 제거(uninstall) 시 SSM 등록 해제
resource "aws_iam_role_policy" "hybrid_eks" {
  name = "eks-hybrid-node"
  role = aws_iam_role.hybrid_nodes.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        # DescribeCluster: 엔드포인트/CA/Service CIDR 조회
        # ListAccessEntries: nodeadm init 의 사전 검증(cluster-access-validation)
        #   - 없으면 init 이 403 으로 실패 (또는 --skip cluster-access-validation 필요)
        Sid      = "EKSClusterAccess"
        Effect   = "Allow"
        Action   = ["eks:DescribeCluster", "eks:ListAccessEntries"]
        Resource = module.eks.cluster_arn
      },
      {
        Sid      = "SSMDescribe"
        Effect   = "Allow"
        Action   = ["ssm:DescribeInstanceInformation"]
        Resource = "*"
      },
      {
        # nodeadm uninstall 시 등록 해제 - 이 클러스터용 활성화로 등록된 인스턴스만
        Sid      = "SSMDeregister"
        Effect   = "Allow"
        Action   = ["ssm:DeregisterManagedInstance"]
        Resource = "arn:${data.aws_partition.current.partition}:ssm:${var.region}:${data.aws_caller_identity.current.account_id}:managed-instance/*"
        Condition = {
          StringEquals = { "ssm:resourceTag/EKSClusterARN" = module.eks.cluster_arn }
        }
      },
      {
        Sid      = "PodIdentity"
        Effect   = "Allow"
        Action   = ["eks-auth:AssumeRoleForPodIdentity"]
        Resource = "*"
      }
    ]
  })
}
