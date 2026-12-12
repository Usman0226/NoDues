#!/usr/bin/env bash
set -euo pipefail

# Deploys two lightweight Consumption Azure Logic Apps in NoDues_group (Central India)
# configured strictly in "India Standard Time" to trigger GitHub Actions workflow_dispatch
# at exact 09:15 AM IST (Day Mode) and 06:00 PM IST (Night Mode), bypassing GitHub cron queues.
#
# Usage:
#   GITHUB_PAT=<fine_grained_pat_with_actions_write> ./scripts/setup-ist-scheduler.sh

RESOURCE_GROUP="${AZURE_RESOURCE_GROUP:-NoDues_group}"
LOCATION="${AZURE_LOCATION:-centralindia}"
GITHUB_REPO="${GITHUB_REPO:-Usman0226/NoDues}"

if [ -z "${GITHUB_PAT:-}" ]; then
  echo "ERROR: Export GITHUB_PAT (fine-grained token with Actions: Read & Write on ${GITHUB_REPO}) first."
  exit 1
fi

deploy_trigger_app() {
  local app_name="$1"
  local workflow_file="$2"
  local hour="$3"
  local minute="$4"

  local tmp_file
  tmp_file=$(mktemp)

  cat > "$tmp_file" <<EOF
{
  "\$schema": "https://schema.management.azure.com/schemas/2019-04-01/deploymentTemplate.json#",
  "contentVersion": "1.0.0.0",
  "parameters": {
    "githubPat": {
      "type": "securestring"
    }
  },
  "resources": [
    {
      "type": "Microsoft.Logic/workflows",
      "apiVersion": "2019-05-01",
      "name": "${app_name}",
      "location": "${LOCATION}",
      "properties": {
        "state": "Enabled",
        "definition": {
          "\$schema": "https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#",
          "contentVersion": "1.0.0.0",
          "triggers": {
            "Daily_IST": {
              "type": "Recurrence",
              "recurrence": {
                "frequency": "Day",
                "interval": 1,
                "timeZone": "India Standard Time",
                "schedule": {
                  "hours": ["${hour}"],
                  "minutes": [${minute}]
                }
              }
            }
          },
          "actions": {
            "Dispatch_Workflow": {
              "type": "Http",
              "inputs": {
                "method": "POST",
                "uri": "https://api.github.com/repos/${GITHUB_REPO}/actions/workflows/${workflow_file}/dispatches",
                "headers": {
                  "Accept": "application/vnd.github+json",
                  "Authorization": "[concat('Bearer ', parameters('githubPat'))]",
                  "User-Agent": "NoDues-Azure-Scheduler",
                  "X-GitHub-Api-Version": "2022-11-28"
                },
                "body": {
                  "ref": "main"
                }
              }
            }
          }
        }
      }
    }
  ]
}
EOF

  echo "Deploying Azure Logic App '${app_name}' (${hour}:$(printf '%02d' "$minute") IST -> ${workflow_file})..."
  az deployment group create \
    --resource-group "$RESOURCE_GROUP" \
    --template-file "$tmp_file" \
    --parameters githubPat="$GITHUB_PAT" \
    --output none

  rm -f "$tmp_file"
  echo "Deployed '${app_name}' successfully."
}

deploy_trigger_app "nodues-day-mode-trigger" "mode-day.yml" "9" "15"
deploy_trigger_app "nodues-night-mode-trigger" "mode-night.yml" "18" "0"

echo "Exact-time IST schedulers active in Azure Resource Group '${RESOURCE_GROUP}'."
