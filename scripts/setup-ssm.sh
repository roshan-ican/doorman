#!/usr/bin/env bash
set -euo pipefail

# Populates the 4 AWS SSM Parameter Store (Standard tier = free) keys required by Doorman.
# Usage:
#   export TELEGRAM_BOT_TOKEN="123456:ABC..."
#   export TELEGRAM_CHAT_ID="987654321"
#   export DOORMAN_WEBHOOK_SECRET="$(openssl rand -hex 32)"
#   export DOORMAN_CONTROL_API_KEY="$(openssl rand -hex 32)"
#   ./scripts/setup-ssm.sh

REGION="${AWS_REGION:-us-east-1}"

require_var() {
  local name="$1"
  if [[ -z "${!name:-}" ]]; then
    echo "Missing required environment variable: $name" >&2
    exit 1
  fi
}

require_var TELEGRAM_BOT_TOKEN
require_var TELEGRAM_CHAT_ID
require_var DOORMAN_WEBHOOK_SECRET
require_var DOORMAN_CONTROL_API_KEY

put_param() {
  local name="$1"
  local value="$2"
  aws ssm put-parameter \
    --region "$REGION" \
    --name "$name" \
    --type "SecureString" \
    --tier "Standard" \
    --value "$value" \
    --overwrite >/dev/null
  echo "Stored $name (Standard tier, SecureString) in $REGION"
}

put_param "/doorman/webhook-secret" "$DOORMAN_WEBHOOK_SECRET"
put_param "/doorman/control-api-key" "$DOORMAN_CONTROL_API_KEY"
put_param "/doorman/telegram-bot-token" "$TELEGRAM_BOT_TOKEN"
put_param "/doorman/telegram-chat-id" "$TELEGRAM_CHAT_ID"

echo "Done! Next step: npx cdk deploy -c budgetEmail=you@example.com"
