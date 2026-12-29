#!/bin/zsh
# Creates Violet Demo in AWS (us-east-2), separate from Violet:
#   IAM role violet-demo-lambda-role  -> can call Nova Lite and write its own logs. Nothing else.
#   Lambda violet-demo-inference      -> lambda_function.py + prompt.md
#   HTTP API violet-demo-api          -> POST /chat, throttled to 1 request/second (burst 3)
# The bearer token is generated here and written to TOKEN_FILE (mode 600);
# it's never printed. Usage: ./deploy.sh <token-file>
set -euo pipefail
REGION=us-east-2
TOKEN_FILE=${1:?token file path}
HERE=${0:A:h}
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
ROLE=violet-demo-lambda-role FN=violet-demo-inference API=violet-demo-api

# 1. Role: trusted only by Lambda; permissions from iam-policy.json.
if ! aws iam get-role --role-name $ROLE >/dev/null 2>&1; then
  aws iam create-role --role-name $ROLE --description "Violet Demo: Nova Lite and its own logs only" \
    --assume-role-policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}' >/dev/null
fi
aws iam put-role-policy --role-name $ROLE --policy-name violet-demo-permissions \
  --policy-document "$(sed "s/ACCOUNT_ID/$ACCOUNT/g" "$HERE/iam-policy.json")"
ROLE_ARN=$(aws iam get-role --role-name $ROLE --query Role.Arn --output text)

# 2. Token (new only if the file doesn't exist yet).
if [[ ! -s "$TOKEN_FILE" ]]; then
  (umask 077; openssl rand -base64 48 | tr -d '\n/+=' | head -c 56 > "$TOKEN_FILE")
fi
ENV_JSON=$(python3 -c 'import json,sys; print(json.dumps({"Variables":{"VIOLET_DEMO_API_TOKEN":open(sys.argv[1]).read().strip(),"MODEL_ID":"us.amazon.nova-lite-v1:0"}}))' "$TOKEN_FILE")

# 3. Lambda.
ZIP=$(mktemp -d)/violet-demo.zip
(cd "$HERE" && zip -q "$ZIP" lambda_function.py prompt.md)
if aws lambda get-function --function-name $FN --region $REGION >/dev/null 2>&1; then
  aws lambda update-function-code --function-name $FN --zip-file "fileb://$ZIP" --region $REGION >/dev/null
  aws lambda wait function-updated --function-name $FN --region $REGION
  aws lambda update-function-configuration --function-name $FN --environment "$ENV_JSON" --region $REGION >/dev/null
else
  sleep 10   # a new role takes a few seconds to be usable
  aws lambda create-function --function-name $FN --runtime python3.13 --handler lambda_function.lambda_handler \
    --role "$ROLE_ARN" --zip-file "fileb://$ZIP" --timeout 20 --memory-size 256 \
    --description "Violet Demo for the SamOS Hub public demo" --environment "$ENV_JSON" --region $REGION >/dev/null
fi
aws lambda wait function-active-v2 --function-name $FN --region $REGION
# (No reserved concurrency: small accounts can't reserve any. The API throttle caps traffic.)
aws logs create-log-group --log-group-name /aws/lambda/$FN --region $REGION 2>/dev/null || true
aws logs put-retention-policy --log-group-name /aws/lambda/$FN --retention-in-days 14 --region $REGION
FN_ARN=$(aws lambda get-function --function-name $FN --region $REGION --query Configuration.FunctionArn --output text)

# 4. HTTP API with one route and a throttle.
API_ID=$(aws apigatewayv2 get-apis --region $REGION --query "Items[?Name=='$API'].ApiId | [0]" --output text)
if [[ "$API_ID" == "None" ]]; then
  API_ID=$(aws apigatewayv2 create-api --name $API --protocol-type HTTP --region $REGION --query ApiId --output text)
  INTEGRATION=$(aws apigatewayv2 create-integration --api-id $API_ID --integration-type AWS_PROXY \
    --integration-uri "$FN_ARN" --payload-format-version 2.0 --timeout-in-millis 25000 --region $REGION \
    --query IntegrationId --output text)
  aws apigatewayv2 create-route --api-id $API_ID --route-key "POST /chat" --target "integrations/$INTEGRATION" --region $REGION >/dev/null
  aws apigatewayv2 create-stage --api-id $API_ID --stage-name '$default' --auto-deploy \
    --default-route-settings ThrottlingRateLimit=1,ThrottlingBurstLimit=3 --region $REGION >/dev/null
  aws lambda add-permission --function-name $FN --statement-id violet-demo-api --action lambda:InvokeFunction \
    --principal apigateway.amazonaws.com --source-arn "arn:aws:execute-api:$REGION:$ACCOUNT:$API_ID/*/POST/chat" --region $REGION >/dev/null
fi
echo "https://$API_ID.execute-api.$REGION.amazonaws.com/chat"
