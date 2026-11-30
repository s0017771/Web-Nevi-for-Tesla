/*
 * 시간정지 슈터 E2E/로직/오디오 테스트 (Playwright, 헤드리스)
 * 실행: NODE_PATH=/opt/node22/lib/node_modules node tests/timeshot.e2e.mjs
 * 샌드박스에선 A-Frame CDN이 막히므로 aframe 요청을 route-abort → 순수 로직/오디오만 검증.
 * (A-Frame 렌더/이동/충돌 tick·실제 샘플 소리·비주얼은 기기에서 사용자 확인 필요)
 */
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const APP = 'file://' + path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'vr-timeshot.html');

let passed = 0, failed = 0;
function check(name, cond, extra = '') {
  if (cond) { passed++; console.log(`  ✅ ${name}`); }
  else { failed++; console.log(`  ❌ ${name} ${extra}`); }
}

async function main() {
  const browser = await chromium.launch({ args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage();
  // A-Frame CDN 차단 재현 + 로그 수집
  await page.route('**/aframe*', r => r.abort());
  const errors = [];
  // A-Frame CDN abort로 생기는 리소스 로드 실패는 의도된 것이라 무시
  const ignore = t => /ERR_FAILED|Failed to load resource|aframe/i.test(t);
  page.on('pageerror', e => { if (!ignore(String(e))) errors.push(String(e)); });
  page.on('console', m => { if (m.type() === 'error' && !ignore(m.text())) errors.push('console:' + m.text()); });

  await page.goto(APP, { waitUntil: 'load' });
  await page.waitForTimeout(300);

  // ── 1) 로드 & 훅 존재 ──
  console.log('\n[로드/훅]');
  const hasHook = await page.evaluate(() => !!window.__SHOT_TEST__);
  check('__SHOT_TEST__ 훅 존재', hasHook);
  check('페이지 에러 없음(초기)', errors.length === 0, errors.join(' | '));

  // ── 2) 게임 흐름: 시작/스폰/처치/점수 ──
  console.log('\n[게임 로직 / 1단계]');
  await page.evaluate(() => window.__SHOT_TEST__.start());
  check('시작 후 playing=true', await page.evaluate(() => window.__SHOT_TEST__.playing));
  check('시작 시 생명=3', await page.evaluate(() => window.__SHOT_TEST__.lives) === 3);
  check('시작 시 탄약=15', await page.evaluate(() => window.__SHOT_TEST__.ammo) === 15);
  check('1단계: 지형지물 배치됨(>=8)', await page.evaluate(() => window.__SHOT_TEST__.nObstacles) >= 8);
  check('1단계: 적 병사 9명', await page.evaluate(() => window.__SHOT_TEST__.nSoldiers) === 9, 'n=' + await page.evaluate(() => window.__SHOT_TEST__.nSoldiers));
  check('1단계: 대장 존재', await page.evaluate(() => window.__SHOT_TEST__.hasBoss));
  check('1단계: 탄약 보급상자 3개 배치', await page.evaluate(() => window.__SHOT_TEST__.nAmmoBoxes) === 3);
  const aPre = await page.evaluate(() => window.__SHOT_TEST__.ammo);
  await page.evaluate(() => window.__SHOT_TEST__.collectAmmo(6));
  check('보급상자 수거 시 탄약 증가(+6)', await page.evaluate(() => window.__SHOT_TEST__.ammo) === aPre + 6);

  const scoreBefore = await page.evaluate(() => window.__SHOT_TEST__.score);
  await page.evaluate(() => window.__SHOT_TEST__.killOne());
  const scoreAfter = await page.evaluate(() => window.__SHOT_TEST__.score);
  check('병사 처치 시 점수 +1', scoreAfter === scoreBefore + 1, `${scoreBefore}->${scoreAfter}`);

  // 내 총알 발사 → mybullet 생성 + 탄약 감소 (적과 동일: 주황빨강 머리)
  const ammoBefore = await page.evaluate(() => window.__SHOT_TEST__.ammo);
  await page.evaluate(() => window.__SHOT_TEST__.myShoot());
  check('내 총알 발사됨(mybullet>=1)', await page.evaluate(() => window.__SHOT_TEST__.nMine) >= 1);
  check('발사 시 탄약 1 감소', await page.evaluate(() => window.__SHOT_TEST__.ammo) === ammoBefore - 1);
  check('내 총알 머리가 적과 동일(GFX.tracerHead #ff7a3c)', await page.evaluate(() => {
    const b = document.querySelector('.mybullet'); const hd = b && b.querySelector('a-image');
    return !!(hd && hd.getAttribute('src') === window.GFX.tracerHead('#ff7a3c'));
  }));

  // 적 발사 → 총알 생성(사거리/LOS 통과 시)
  await page.evaluate(() => { window.__SHOT_TEST__.spawnEnemy(); window.__SHOT_TEST__.shootAtPlayer(); });
  check('적 총알 생성됨(bullet>=1)', await page.evaluate(() => window.__SHOT_TEST__.nBullets) >= 1);

  // ── 2.5) 엄폐(LOS)/탄약소진/대장HP·승리/중앙에임/화면탭 ──
  console.log('\n[엄폐·탄약·대장·사격]');
  // 시야차단(LOS): 벽 뒤(z=-7 벽) 경유 경로는 막혀야
  check('엄폐물 뒤 시야 차단(losBlocked=true)', await page.evaluate(() => window.__SHOT_TEST__.los(-1.6, 1.5, -12, -1.6, 1.5, 0) === true));
  check('열린 통로는 시야 열림(losBlocked=false)', await page.evaluate(() => window.__SHOT_TEST__.los(3.5, 1.5, -4, 3.5, 1.5, 0) === false));
  check('지형지물 충돌 판정(hitObstacle)', await page.evaluate(() => window.__hitObstacle(-1.6, -7) === true && window.__hitObstacle(3.5, -3) === false));
  // 총알 소멸 경계: 복도 깊숙한 곳(z=-30,-45)은 유효, 복도 밖(z=-60)만 소멸 (옛 ±24 버그 회귀 방지)
  check('총알 경계: z=-30 유효(안 사라짐)', await page.evaluate(() => window.__bulletOut(0, 1.5, -30) === false));
  check('총알 경계: z=-45(대장 근처) 유효', await page.evaluate(() => window.__bulletOut(0, 1.5, -45) === false));
  check('총알 경계: 복도 밖(z=-60) 소멸', await page.evaluate(() => window.__bulletOut(0, 1.5, -60) === true));

  // 대장: 3발 필요 + 처치 시 승리
  await page.evaluate(() => window.__SHOT_TEST__.start());
  const hp0 = await page.evaluate(() => window.__SHOT_TEST__.bossHp);
  await page.evaluate(() => window.__SHOT_TEST__.killOne()); // 병사 하나(승리에 영향 없음)
  check('대장 HP=3 시작', hp0 === 3, 'hp=' + hp0);
  await page.evaluate(() => window.__killEnemy(document.querySelector('.boss')));
  check('대장 1발로는 안 죽음(hp 감소)', await page.evaluate(() => window.__SHOT_TEST__.bossHp) === 2 && await page.evaluate(() => window.__SHOT_TEST__.playing));
  await page.evaluate(() => window.__SHOT_TEST__.killBoss());
  check('대장 처치 → 작전 성공(승리)', await page.evaluate(() => window.__SHOT_TEST__.result) === 'win' && !(await page.evaluate(() => window.__SHOT_TEST__.playing)));

  // 탄약 소진 시 발사 불가
  await page.evaluate(() => { window.__SHOT_TEST__.start(); for (let i = 0; i < 15; i++) window.__SHOT_TEST__.myShoot(); });
  const ammo0 = await page.evaluate(() => window.__SHOT_TEST__.ammo);
  const mineAt0 = await page.evaluate(() => window.__SHOT_TEST__.nMine);
  await page.evaluate(() => window.__SHOT_TEST__.myShoot());
  check('탄약 0이면 발사 불가', ammo0 === 0 && await page.evaluate(() => window.__SHOT_TEST__.nMine) === mineAt0, 'ammo=' + ammo0);

  // 중앙 +에임 발사 경로 / 화면 탭 비사격
  check('중앙에임 발사 경로 존재(__fireFromCamera)', await page.evaluate(() => typeof window.__fireFromCamera === 'function'));
  await page.evaluate(() => window.__SHOT_TEST__.start());
  const beforeTap = await page.evaluate(() => window.__SHOT_TEST__.nMine);
  await page.evaluate(() => window.__vrTapAt(100, 100, {}, null, { ray: { origin: {}, direction: {} } }));
  check('화면 탭은 사격 안 함(중앙에임만)', await page.evaluate(() => window.__SHOT_TEST__.nMine) === beforeTap);

  const spriteOk = await page.evaluate(() => {
    const e = document.querySelector('.enemy');
    return e && e.tagName.toLowerCase() === 'a-image' && e.hasAttribute('billboard') && e.dataset.variant != null;
  });
  check('적이 빌보드 스프라이트(a-image)로 생성', spriteOk);

  // ── 3) 피격/게임오버 ──
  console.log('\n[피격/종료]');
  await page.evaluate(() => { window.__SHOT_TEST__.hitPlayer(); window.__SHOT_TEST__.hitPlayer(); window.__SHOT_TEST__.hitPlayer(); });
  check('생명 0 → 게임오버(playing=false)', await page.evaluate(() => window.__SHOT_TEST__.playing) === false);
  check('최고점수 기록됨(best>=1)', await page.evaluate(() => window.__SHOT_TEST__.best) >= 1);

  // ── 4) 오디오: OfflineAudioContext로 synth 경로 렌더(브로드밴드/비클리핑) ──
  console.log('\n[오디오 synth]');
  const hasSnd = await page.evaluate(() => !!(window.__SHOT_TEST__ && window.__SHOT_TEST__.renderOffline));
  if (!hasSnd) {
    console.log('  ⚠ renderOffline 훅 없음(통합 전) — 오디오 검증 건너뜀');
  } else {
    for (const fx of ['playerShot', 'enemyShot', 'enemyDeath', 'playerHit', 'whizz']) {
      const r = await page.evaluate(async (name) => {
        try {
          const buf = await window.__SHOT_TEST__.renderOffline(name, 0.4);
          if (!buf || !buf.length) return { ok: false };
          let peak = 0, sum = 0, zc = 0, prev = 0;
          for (let i = 0; i < buf.length; i++) {
            const v = buf[i]; const a = Math.abs(v);
            if (a > peak) peak = a; sum += a * a;
            if ((v >= 0) !== (prev >= 0)) zc++; prev = v;
          }
          const rms = Math.sqrt(sum / buf.length);
          return { ok: true, peak, rms, zc, len: buf.length };
        } catch (e) { return { ok: false, err: String(e) }; }
      }, fx);
      check(`${fx}: 렌더됨`, r.ok, r.err || '');
      if (r.ok) {
        check(`${fx}: 클리핑 없음(peak<0.99)`, r.peak < 0.99, 'peak=' + r.peak.toFixed(3));
        check(`${fx}: 소리 있음(peak>0.05)`, r.peak > 0.05, 'peak=' + r.peak.toFixed(3));
        // 브로드밴드(노이즈성): 제로크로싱이 순수 톤보다 많아야 함 — 대략적 지표
        check(`${fx}: 노이즈성(zc 다수)`, r.zc > 50, 'zc=' + r.zc);
        console.log(`     ↳ peak=${r.peak.toFixed(3)} rms=${r.rms.toFixed(3)} zc=${r.zc}`);
      }
    }
  }

  // ── 4.5) BGM(앰비언스) 폰 가청성: 중역 에너지 확인 ──
  console.log('\n[BGM 가청성]');
  const amb = await page.evaluate(async () => {
    try {
      const buf = await window.SND.renderAmbience(1.3);
      if (!buf || !buf.length) return { ok: false };
      let peak = 0, sum = 0, zc = 0, prev = 0;
      // 저역 성분을 1차 하이패스(차분)로 제거해 '중역 이상' 에너지만 측정
      let hpPrev = 0, hpSum = 0;
      for (let i = 0; i < buf.length; i++) {
        const v = buf[i]; const a = Math.abs(v); if (a > peak) peak = a; sum += v * v;
        if ((v >= 0) !== (prev >= 0)) zc++; prev = v;
        const hp = v - hpPrev; hpPrev = v; hpSum += hp * hp; // 대략 >~1kHz 강조
      }
      return { ok: true, peak, rms: Math.sqrt(sum / buf.length), hpRms: Math.sqrt(hpSum / buf.length), zc, len: buf.length };
    } catch (e) { return { ok: false, err: String(e) }; }
  });
  check('BGM: 렌더됨', amb.ok, amb.err || '');
  if (amb.ok) {
    check('BGM: 소리 있음(rms>0.01)', amb.rms > 0.01, 'rms=' + amb.rms.toFixed(4));
    check('BGM: 중역 이상 존재(폰 가청, zc 다수)', amb.zc > 400, 'zc=' + amb.zc);
    check('BGM: 클리핑 없음', amb.peak < 0.99, 'peak=' + amb.peak.toFixed(3));
    console.log(`     ↳ peak=${amb.peak.toFixed(3)} rms=${amb.rms.toFixed(4)} hpRms=${amb.hpRms.toFixed(4)} zc=${amb.zc}`);
  }

  // ── 5) 모바일 조작 배선(터치 컨텍스트) ──
  console.log('\n[모바일 조작]');
  const mctx = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  const mp = await mctx.newPage();
  await mp.route('**/aframe*', r => r.abort());
  const merr = [];
  mp.on('pageerror', e => { if (!ignore(String(e))) merr.push(String(e)); });
  await mp.goto(APP, { waitUntil: 'load' });
  await mp.waitForTimeout(200);
  check('모바일: 조작 UI 표시(#mctl.touch.show)', await mp.evaluate(() => { const e = document.getElementById('mctl'); return e && e.classList.contains('show') && e.classList.contains('touch'); }));
  check('모바일: __MOBILE_TEST__ 훅 생성', await mp.evaluate(() => !!window.__MOBILE_TEST__));
  check('모바일: 조이스틱(#mjoy/#mknob) 존재', await mp.evaluate(() => !!document.getElementById('mjoy') && !!document.getElementById('mknob')));
  check('모바일: 발사/정면 버튼 존재', await mp.evaluate(() => !!document.getElementById('mfire') && !!document.getElementById('mcenter')));
  check('모바일: __moveVec 존재', await mp.evaluate(() => !!window.__moveVec));
  await mp.evaluate(() => { window.__SHOT_TEST__.start(); window.__MOBILE_TEST__.setMove(0.5, 1); window.__MOBILE_TEST__.fire(); window.__MOBILE_TEST__.recenter(); window.__MOBILE_TEST__.setMove(0, 0); });
  await mp.waitForTimeout(80);
  check('모바일: 입력 처리 중 에러 없음', merr.length === 0, merr.join(' | '));
  await mctx.close();

  // ── 6) 데스크톱: 발사 버튼 표시, 조이스틱 숨김 ──
  console.log('\n[데스크톱 조작]');
  check('PC: 발사 버튼 표시', await page.evaluate(() => { const e = document.getElementById('mctl'); return e && e.classList.contains('show') && !e.classList.contains('touch'); }));
  check('PC: __fireFromCamera / __moveVec 존재', await page.evaluate(() => typeof window.__fireFromCamera === 'function' && !!window.__moveVec));

  console.log(`\n에러 로그 수: ${errors.length}`);
  if (errors.length) console.log(errors.slice(0, 8).join('\n'));
  await browser.close();
  console.log(`\n━━━ 결과: ${passed} 통과 / ${failed} 실패 ━━━`);
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(2); });
