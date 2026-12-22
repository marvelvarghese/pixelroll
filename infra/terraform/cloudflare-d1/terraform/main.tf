terraform {
  required_version = ">= 1.15.0"

  # State lives on the platform (SB1): the runner exports TF_HTTP_* per job, so
  # this block stays empty — no S3 bucket, no AWS role, no workspaces.
  backend "http" {}

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 4.30"
    }
    external = {
      source  = "hashicorp/external"
      version = "~> 2.3"
    }
  }
}

# --- Providers ---

# Authenticates via the CLOUDFLARE_API_TOKEN env var (provider-native): the
# token is an orun-managed secret resolved into the job env at run time, so it
# never transits Terraform variables.
provider "cloudflare" {}

# --- Variables (standard Orun parameters) ---

variable "cloudflare_account_id" {
  type        = string
  sensitive   = true
  default     = ""
  description = "Cloudflare account ID (from CLOUDFLARE_ACCOUNT_ID env var)"
}

variable "orgName" {
  type    = string
  default = "sourceplane"
}

variable "owner" {
  type    = string
  default = "sourceplane"
}

variable "repo" {
  type    = string
  default = "pixelroll"
}

variable "namespace" {
  type    = string
  default = "sourceplane"
}

variable "namespacePrefix" {
  type    = string
  default = ""
}

variable "lane" {
  type    = string
  default = "verify"
}

variable "environment" {
  type    = string
  default = "stage"
}

variable "component" {
  type    = string
  default = "cloudflare-d1"
}

variable "stackName" {
  type    = string
  default = "cloudflare-d1"
}

variable "terraformDir" {
  type    = string
  default = "terraform"
}

variable "terraformVersion" {
  type    = string
  default = "1.15.3"
}

# --- The platform database ---
#
# One D1 database per environment holds every bounded context's tables. They
# are separated by name prefix (`identity_users`, `membership_organizations`,
# …) rather than by Postgres schema, because SQLite has no schemas — the
# bounded-context boundary is enforced in the repositories, as it always was.
#
# Why one database and not one per context: D1 offers no cross-database query
# or foreign key, and the console's read paths join across contexts (an org's
# members and their user records, an invoice and its subscription). Splitting
# would move those joins into the workers, which is a much larger change than
# the isolation is worth at this size.

locals {
  # Brand-namespaced with var.repo so the name is unique to this fork. D1
  # database names are unique per account, and a fork may share an account with
  # the baseline. Workers resolve the database by ID through the wiring secret,
  # so the name is free to change.
  database_name = "${var.namespacePrefix}${var.repo}-${var.environment}"
}

resource "cloudflare_d1_database" "platform" {
  account_id = var.cloudflare_account_id
  name       = local.database_name
}

# --- Photos index shard 00 (PX-2 spike; design §1.5) ---
#
# The photos index lives in its own D1 databases, one tenant per shard, so a
# tenant's assets never compete with the platform tables for D1's per-database
# size limit. The spike provisions the first shard; PX2 adds the rest.

# --- Photos control shard (PX-8; design §1.5: DB_CONTROL) ---
#
# Tenants, libraries, storage connections, pools, policies and transfers. Its
# schema is applied by db-migrate (packages/db/src/photos-manifest.ts).

resource "cloudflare_d1_database" "photos_control" {
  account_id = var.cloudflare_account_id
  name       = "${local.database_name}-photos-control"
}

resource "cloudflare_d1_database" "photos_idx_00" {
  account_id = var.cloudflare_account_id
  name       = "${local.database_name}-photos-idx-00"
}

# Shards 01-03 (PX-9): design §1.5 starts with four. PX-7 measured 520 bytes
# per asset, about 19M assets per shard; new tenants go to the next shard once
# one passes 8 GB (risk PX-B). Adding a shard is this block, its wiring key and
# a binding; no data moves.

resource "cloudflare_d1_database" "photos_idx_01" {
  account_id = var.cloudflare_account_id
  name       = "${local.database_name}-photos-idx-01"
}

resource "cloudflare_d1_database" "photos_idx_02" {
  account_id = var.cloudflare_account_id
  name       = "${local.database_name}-photos-idx-02"
}

resource "cloudflare_d1_database" "photos_idx_03" {
  account_id = var.cloudflare_account_id
  name       = "${local.database_name}-photos-idx-03"
}

# --- Wiring manifest (BF5, via orun secrets) ---
#
# The consumable outputs are published by the composition's wire-secrets step
# as the WIRING_CLOUDFLARE_D1 secret on the project/{{env}} rung; worker
# deploys read it back as WIRING_CLOUDFLARE_D1_<ENV> secretEnv and render the
# committed @@wiring(...)@@ tokens from it (BF6). The `db-migrate` component
# reads the same document to find the database it migrates.

output "wiring" {
  description = "Wiring document for downstream deploy-time binding resolution (pushed to orun secrets)"
  value = jsonencode({
    d1_database_id     = cloudflare_d1_database.platform.id
    d1_database_name   = cloudflare_d1_database.platform.name
    photos_control_id  = cloudflare_d1_database.photos_control.id
    photos_idx_00_id   = cloudflare_d1_database.photos_idx_00.id
    photos_idx_00_name = cloudflare_d1_database.photos_idx_00.name
    photos_idx_01_id   = cloudflare_d1_database.photos_idx_01.id
    photos_idx_02_id   = cloudflare_d1_database.photos_idx_02.id
    photos_idx_03_id   = cloudflare_d1_database.photos_idx_03.id
  })
}

# --- Outputs (non-secret) ---

output "d1_database_id" {
  description = "Cloudflare D1 database ID (the Workers binding's database_id)"
  value       = cloudflare_d1_database.platform.id
}

output "photos_idx_00_id" {
  description = "Cloudflare D1 database ID of photos index shard 00"
  value       = cloudflare_d1_database.photos_idx_00.id
}

output "d1_database_name" {
  description = "Cloudflare D1 database name (human-readable identifier)"
  value       = cloudflare_d1_database.platform.name
}
