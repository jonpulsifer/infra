variable "project" {
  type        = string
  description = "The project this vessel is, in the boundary's own terms"
}

variable "controller_member" {
  type        = string
  description = "The IAM member the kthx engine controller acts as in this vessel"
}

variable "services" {
  type        = list(string)
  description = "APIs enabled on the vessel. Pass this list from the root's services.tf so the kthx engine's generated remediation stanzas can see the quoted service strings where they look for them."
}

variable "controller_roles" {
  type        = list(string)
  description = "Project roles the controller holds here. Pass from the root's iam.tf, for the same remediation-visibility reason as services."
}

variable "runtime_account_id" {
  type        = string
  description = "Account id of the runtime service account revisions and jobs run as"
  default     = "kthx-engine-runtime"
}

variable "attestor" {
  type        = string
  description = "The Binary Authorization attestor every container admission must carry, as projects/*/attestors/* — the kthx-engine-supply-chain module's attestor output"
}

variable "supply_chain" {
  type = object({
    project            = string
    location           = string
    repository         = string
    signer_key_id      = string
    attestor_name      = string
    note_name          = string
    is_home_controller = optional(bool, false)
  })
  description = "Optional trusted-builds supply chain reference. When set, this vessel grants its own Binary Authorization and serverless robot agents (and, when is_home_controller is true, controller_member) access to the supply chain, keeping a one-way DAG from supply-chain to vessels."
  default     = null
}
