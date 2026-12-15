variable "region" {
  description = "워크샵 리전"
  type        = string
  default     = "ap-northeast-2"
}

variable "cluster_name" {
  description = "EKS 클러스터 이름"
  type        = string
  default     = "hybrid-workshop"
}

variable "cluster_version" {
  description = "EKS Kubernetes 버전 (Hybrid Nodes 는 1.31 이상 필요). 현재 지원 버전을 확인하세요."
  type        = string
  default     = "1.35"
}

# ---------------------------------------------------------------------------
# CIDR 설계 (서로 겹치면 안 됨)
#   EKS VPC              : 10.0.0.0/16
#   Remote Node Network  : 10.80.0.0/16  (가상 온프레미스 VPC = 하이브리드 노드 IP)
#   Remote Pod Network   : 10.85.0.0/16  (Cilium 이 하이브리드 노드 Pod 에 할당)
#   Service CIDR         : 172.16.0.0/16 (명시 지정 - EKS 기본값은 버전/시점에 따라 다를 수 있음)
# ---------------------------------------------------------------------------
variable "eks_vpc_cidr" {
  type    = string
  default = "10.0.0.0/16"
}

variable "remote_node_cidr" {
  description = "온프레미스 노드 네트워크 CIDR (실습에서는 가상 온프레미스 VPC CIDR)"
  type        = string
  default     = "10.80.0.0/16"
}

variable "remote_pod_cidr" {
  description = "하이브리드 노드 Pod CIDR"
  type        = string
  default     = "10.85.0.0/16"
}

variable "service_cidr" {
  description = "Kubernetes Service CIDR (VPC/Remote CIDR 과 겹치면 안 됨)"
  type        = string
  default     = "172.16.0.0/16"
}

variable "cluster_endpoint_public_access_cidrs" {
  description = "EKS 퍼블릭 엔드포인트 접근 허용 CIDR. 실습 후 반드시 좁히는 것을 권장"
  type        = list(string)
  default     = ["0.0.0.0/0"]
}

variable "hybrid_node_count" {
  description = "하이브리드 노드(가상 온프레미스 서버) 수"
  type        = number
  default     = 2
}

variable "hybrid_node_instance_type" {
  type    = string
  default = "t3.large"
}

variable "cloud_node_instance_type" {
  type    = string
  default = "t3.medium"
}
