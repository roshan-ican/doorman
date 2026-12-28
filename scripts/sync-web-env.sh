#!/usr/bin/env bash
set -euo pipefail

# Fetches live DoormanStack outputs + SSM Control API key from AWS
# and writes web/.env.local so the Next.js cockpit connects immediately.
#
# Usage:
#   npm run web:env
#   AWS_REGION=ap-south-1 npm run web:env

REGION="${AWS_REGION:-us-east-1}"
STACK_NAME="${DOORMAN_STACK_NAME:-DoormanStack}"
SITE_BASE_URL="${NEXT_PUBLIC_SITE_BASE_URL:-https://roshansahani.dev}"

if ! command -v aws >/dev/null 2>&1; then
  echo "Error: AWS CLI ('aws') is not installed or not on PATH." >&2
  exit 1
fi

echo "Reading outputs from stack '$STACK_NAME' in region '$REGION'..."

CONTROL_URL=$(aws cloudformation describe-stacks \
  --region "$REGION" \
  --stack-name "$STACK_NAME" \
  --query "Stacks[0].Outputs[?OutputKey=='ControlFunctionUrl'].OutputValue" \
  --output text)

INGEST_URL=$(aws cloudformation describe-stacks \
  --region "$REGION" \
  --stack-name "$STACK_NAME" \
  --query "Stacks[0].Outputs[?OutputKey=='IngestFunctionUrl'].OutputValue" \
  --output text)

CONTROL_KEY=$(aws ssm get-parameter \
  --region "$REGION" \
  --name "/doorman/control-api-key" \
  --with-decryption \
  --query "Parameter.Value" \
  --output text)

if [[ -z "$CONTROL_URL" || "$CONTROL_URL" == "None" ]]; then
  echo "Error: Could not find ControlFunctionUrl output in stack '$STACK_NAME'." >&2
  exit 1
fi

if [[ -z "$CONTROL_KEY" || "$CONTROL_KEY" == "None" ]]; then
  echo "Error: Could not read /doorman/control-api-key from SSM Parameter Store." >&2
  exit 1
fi

cat <<EOF > web/.env.local
DOORMAN_CONTROL_URL=$CONTROL_URL
DOORMAN_CONTROL_API_KEY=$CONTROL_KEY
NEXT_PUBLIC_SITE_BASE_URL=$SITE_BASE_URL
NEXT_PUBLIC_INGEST_URL=$INGEST_URL
EOF

echo "Wrote web/.env.local (Control URL + API key synced from AWS)."
echo "Next: cd web && npm install && npm run dev"
