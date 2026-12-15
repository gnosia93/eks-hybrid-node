output "region" {
  value = var.region
}

output "cluster_name" {
  value = module.eks.cluster_name
}

output "cluster_arn" {
  value = module.eks.cluster_arn
}

output "cluster_version" {
  value = var.cluster_version
}

output "eks_vpc_id" {
  value = module.eks_vpc.vpc_id
}

output "remote_pod_cidr" {
  value = var.remote_pod_cidr
}

output "hybrid_nodes_role_name" {
  value = aws_iam_role.hybrid_nodes.name
}

output "hybrid_node_instance_ids" {
  value = aws_instance.hybrid_node[*].id
}

output "hybrid_node_private_ips" {
  value = aws_instance.hybrid_node[*].private_ip
}

output "onprem_route_table_ids" {
  value = local.onprem_rt_ids
}

output "configure_kubectl" {
  value = "aws eks update-kubeconfig --region ${var.region} --name ${module.eks.cluster_name}"
}

output "ssh_commands" {
  value = [
    for i in aws_instance.hybrid_node :
    "ssh -i hybrid-node-key.pem -o ProxyCommand='aws ec2-instance-connect open-tunnel --region ${var.region} --instance-id %h' ubuntu@${i.id}"
  ]
}
