#!/bin/sh
# 휘닉스 중계 Lambda(서울)를 만들거나 코드만 새로 올린다. AWS CLI가 로그인돼 있어야 한다.
# 처음 만들 때는 공유 비밀을 새로 만들어 Lambda 환경 변수와 워커 secret(RELAY_SECRET)에 같이 넣는다.
# 출력되는 Function URL을 wrangler.toml의 RELAY_URL에 넣고 워커를 배포한다.
set -e
cd "$(dirname "$0")"
name=phoenix-easy-qr-relay
role=phoenix-easy-qr-lambda
export AWS_REGION=ap-northeast-2
zip -q -j /tmp/$name.zip index.mjs

if aws lambda get-function --function-name $name >/dev/null 2>&1; then
  aws lambda update-function-code --function-name $name --zip-file fileb:///tmp/$name.zip >/dev/null
  aws lambda wait function-updated-v2 --function-name $name
else
  if ! aws iam get-role --role-name $role >/dev/null 2>&1; then
    aws iam create-role --role-name $role --assume-role-policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}' >/dev/null
    aws iam attach-role-policy --role-name $role --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole
    sleep 10 # 새 역할이 Lambda에 보이기까지 걸리는 시간
  fi
  secret=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
  aws lambda create-function --function-name $name --runtime nodejs22.x --architectures arm64 --handler index.handler \
    --role "$(aws iam get-role --role-name $role --query Role.Arn --output text)" --zip-file fileb:///tmp/$name.zip \
    --timeout 10 --environment "Variables={RELAY_SECRET=$secret}" >/dev/null
  aws lambda wait function-active-v2 --function-name $name
  # 누가 URL을 두드려도 비용이 크게 늘지 않게 동시 실행을 묶는다. 정상 사용은 한두 개면 충분하다.
  aws lambda put-function-concurrency --function-name $name --reserved-concurrent-executions 5 >/dev/null
  # 비밀 헤더로 워커만 쓰게 하고, URL 자체는 인증 없이 연다.
  aws lambda create-function-url-config --function-name $name --auth-type NONE >/dev/null
  aws lambda add-permission --function-name $name --statement-id url --action lambda:InvokeFunctionUrl --principal '*' --function-url-auth-type NONE >/dev/null
  aws lambda add-permission --function-name $name --statement-id invoke --action lambda:InvokeFunction --principal '*' --invoked-via-function-url >/dev/null
  printf %s "$secret" | (cd .. && npx wrangler secret put RELAY_SECRET)
fi
rm /tmp/$name.zip
echo "RELAY_URL: $(aws lambda get-function-url-config --function-name $name --query FunctionUrl --output text)"
