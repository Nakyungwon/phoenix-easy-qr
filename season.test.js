// 실행: node season.test.js
const assert = require('node:assert');
const { parseSeasonInfo, parseMemberTypes, maskName } = require('./www/season.js');

const html = `
  data: function () {
    return {
      seasonInfo  : {
        custNo            : 10000000001,
        mpNo              : "01000000000",
        height            : 170,
        mpSstkIssueNo     : "3000000000000001",
        ordrBarCd         : "",


        // 모바일 QR 코드 및 인증 관련 정보
        hpBsuCd           : "1",
        tcktNo            : "100001",
        pkgUseDateYn      : "Y"
      },
      imgSrc : "/api/x/" + 10000000001,
    };`;

assert.deepStrictEqual(parseSeasonInfo(html), {
  custNo: 10000000001,
  mpNo: '01000000000',
  height: 170,
  mpSstkIssueNo: '3000000000000001',
  ordrBarCd: '',
  hpBsuCd: '1',
  tcktNo: '100001',
  pkgUseDateYn: 'Y',
});
assert.throws(() => parseSeasonInfo('<html></html>'), /시즌패스 정보/);

const memberTypePage = `
    mounted: function() {
        this.memberTypeList = [{"custTypeCd":"237","custTypeNm":"홈페이지고객","mbNo":"hong01","showKorCustNm":"홍*동"},{"custTypeCd":"237","custTypeNm":"홈페이지고객","mbNo":"gildong22","showKorCustNm":"홍*동"}];
    },`;
assert.deepStrictEqual(parseMemberTypes(memberTypePage).map((t) => [t.mbNo, t.custTypeCd]), [['hong01', '237'], ['gildong22', '237']]);
assert.throws(() => parseMemberTypes('<html></html>'), /회원유형/);

assert.strictEqual(maskName('홍길동'), '홍*동');
assert.strictEqual(maskName('남궁민수'), '남**수');
assert.strictEqual(maskName('이산'), '이*');
assert.strictEqual(maskName('홍*동'), '홍*동');
assert.strictEqual(maskName(''), '');
assert.strictEqual(maskName(undefined), '');
console.log('ok');
