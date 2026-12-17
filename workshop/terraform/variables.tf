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

# ---------------------------------------------------------------------------
# Pod CIDR 라우팅 모드 (Lab 09 에서 4가지 방식을 바꿔가며 비교)
#   static  : (기본값, Lab 04) VPC 라우트 테이블에 노드별 PodCIDR 정적 라우트 (add-pod-routes.sh)
#   bgp     : 가상 온프레미스 라우터(FRRouting EC2) ↔ Cilium BGP 로 PodCIDR 동적 학습
#   gateway : EKS Hybrid Nodes gateway (VPC 안의 EC2 게이트웨이 ↔ 하이브리드 노드 VXLAN 터널)
#   none    : Pod CIDR 라우팅 안 함 (Pod 트래픽은 노드 IP 로 SNAT, 인바운드 Pod 접근 불가)
# ---------------------------------------------------------------------------
variable "pod_routing_mode" {
  description = "Pod CIDR 라우팅 모드: static | bgp | gateway | none"
  type        = string
  default     = "static"

  validation {
    condition     = contains(["static", "bgp", "gateway", "none"], var.pod_routing_mode)
    error_message = "pod_routing_mode 는 static, bgp, gateway, none 중 하나여야 합니다."
  }
}

variable "bgp_router_asn" {
  description = "[bgp] 가상 온프레미스 라우터(FRR) ASN"
  type        = number
  default     = 65000
}

variable "bgp_cilium_asn" {
  description = "[bgp] 하이브리드 노드(Cilium BGP) ASN"
  type        = number
  default     = 65001
}

variable "bgp_router_instance_type" {
  description = "[bgp] FRR 라우터 EC2 타입"
  type        = string
  default     = "t3.small"
}

variable "gateway_node_instance_type" {
  description = "[gateway] Hybrid Nodes gateway 노드 타입 (운영에서는 c/m/r 5세대 이상 권장)"
  type        = string
  default     = "t3.medium"
}
