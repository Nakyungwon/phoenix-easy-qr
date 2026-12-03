#!/bin/sh
# 웹버전 기기 초대 코드를 만든다. 코드는 24시간 안에 한 번만 쓸 수 있다.
# 사용: ./invite.sh z-fold7                     로컬(wrangler dev)
#       ./invite.sh z-fold7 --remote            운영
#       ./invite.sh z-fold7 --remote --admin    관리 화면(/admin)을 열 수 있는 기기로 초대
# 첫 어드민 기기만 이 스크립트로 만들고, 그다음부터는 /admin에서 관리한다.
set -e
cd "$(dirname "$0")"
label=${1:?기기 이름을 적어 주세요. 예: ./invite.sh z-fold7}
where=--local
admin=false
for a in "$@"; do
  [ "$a" = --remote ] && where=--remote
  [ "$a" = --admin ] && admin=true
done
meta=$(node -e 'console.log(JSON.stringify({ label: process.argv[1], ...(process.argv[2] === "true" && { admin: true }) }))' "$label" "$admin")
code=$(node -e "console.log(require('crypto').randomBytes(6).toString('hex'))")
npx wrangler kv key put --binding DEVICES "invite:$code" "$label" --ttl 86400 --metadata "$meta" "$where" >/dev/null
echo "초대 코드: $code"
echo "링크: <주소>/?invite=$code"
