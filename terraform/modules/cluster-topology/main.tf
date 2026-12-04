locals {
  data = jsondecode(file("${path.module}/../../../clusters/${var.site}/config/${var.config_map}.json")).data
}
