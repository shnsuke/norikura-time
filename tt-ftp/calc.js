/*
 * 峠TT → FTP推定 / 期分けメニュー の計算ロジック。
 * DOMに依存しない純粋関数のみ。ブラウザでは window.Calc、Node では module.exports で使う。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Calc = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const G = 9.81;
  const RHO_SEA_LEVEL = 1.225;

  const DEFAULTS = Object.freeze({
    bikeKg: 8.0,
    cda: 0.32,
    crr: 0.004,
    drivetrainLoss: 0.03, // 3%
    k: 0.05,
  });

  const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const DAY_LABELS = { mon: '月', tue: '火', wed: '水', thu: '木', fri: '金', sat: '土', sun: '日' };
  const WEEK_ORDER = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

  function assertPositive(name, v) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
      throw new RangeError(`${name} は正の数で指定してください`);
    }
  }

  // ---------- FTP推定 ----------

  /** FTP = P × (t / 60)^k */
  function ftpFromPower(powerW, minutes, k = DEFAULTS.k) {
    assertPositive('平均パワー', powerW);
    assertPositive('所要時間', minutes);
    if (typeof k !== 'number' || !Number.isFinite(k)) throw new RangeError('k が不正です');
    return powerW * Math.pow(minutes / 60, k);
  }

  /** 参考値: 20分パワー × 0.95 */
  function ftpFrom20min(powerW) {
    assertPositive('平均パワー', powerW);
    return powerW * 0.95;
  }

  /** 8〜60分の範囲外なら警告文、範囲内なら null */
  function durationWarning(minutes) {
    if (minutes < 8) return '所要時間が8分未満です。無酸素の寄与が大きく、FTPを過大評価しやすくなります。';
    if (minutes > 60) return '所要時間が60分を超えています。FTPを過小評価しやすくなります。';
    return null;
  }

  // ---------- モードB: タイムから平均パワー推定 ----------

  /** 標準大気による空気密度 (kg/m³)。altM 未指定なら海面値 */
  function airDensity(altM) {
    if (altM === undefined || altM === null || Number.isNaN(altM)) return RHO_SEA_LEVEL;
    return RHO_SEA_LEVEL * Math.pow(1 - 2.25577e-5 * altM, 4.25588);
  }

  /**
   * 距離(道のり, km)と獲得標高(m)から平均勾配を求める。
   * 道のりを斜辺とみなし、水平距離 = √(d² − h²)、θ = atan(h / 水平距離)。
   */
  function climbGeometry(distanceKm, gainM) {
    assertPositive('距離', distanceKm);
    if (typeof gainM !== 'number' || !Number.isFinite(gainM) || gainM < 0) {
      throw new RangeError('獲得標高は0以上で指定してください');
    }
    const d = distanceKm * 1000;
    if (gainM >= d) throw new RangeError('獲得標高が距離を超えています');
    const horizontalM = Math.sqrt(d * d - gainM * gainM);
    const theta = Math.atan(gainM / horizontalM);
    return { distanceM: d, horizontalM, theta, gradePct: (gainM / horizontalM) * 100 };
  }

  /**
   * P = [ m総·g·v·(sinθ + Crr·cosθ) + 0.5·ρ·CdA·v³ ] / (1 − 駆動損失)
   * opts: { distanceKm, gainM, minutes, riderKg, bikeKg, cda, crr, drivetrainLoss, avgAltM }
   */
  function estimatePower(opts) {
    const o = Object.assign({}, DEFAULTS, opts);
    assertPositive('体重', o.riderKg);
    assertPositive('所要時間', o.minutes);
    const geo = climbGeometry(o.distanceKm, o.gainM);
    const v = geo.distanceM / (o.minutes * 60);
    const rho = airDensity(o.avgAltM);
    const mass = o.riderKg + o.bikeKg;
    const gravityRolling = mass * G * v * (Math.sin(geo.theta) + o.crr * Math.cos(geo.theta));
    const aero = 0.5 * rho * o.cda * Math.pow(v, 3);
    const power = (gravityRolling + aero) / (1 - o.drivetrainLoss);
    return {
      power,
      speedMs: v,
      speedKmh: v * 3.6,
      rho,
      gradePct: geo.gradePct,
      theta: geo.theta,
      gravityRollingW: gravityRolling,
      aeroW: aero,
    };
  }

  /** "mm:ss" / "h:mm:ss" / "mm" を分(小数)に変換。不正なら NaN */
  function parseTime(str) {
    if (typeof str !== 'string') return NaN;
    const s = str.trim();
    if (!/^\d+(:\d{1,2}){0,2}$/.test(s)) return NaN;
    const parts = s.split(':').map(Number);
    if (parts.slice(1).some((p) => p >= 60)) return NaN;
    if (parts.length === 1) return parts[0];
    if (parts.length === 2) return parts[0] + parts[1] / 60;
    return parts[0] * 60 + parts[1] + parts[2] / 60;
  }

  // ---------- 乗鞍ヒルクライムの予想タイム ----------

  /** 乗鞍エコーライン(乗鞍観光センター → 畳平口)。公式大会要項ベースの概算区間 */
  const NORIKURA_COURSE = Object.freeze({
    name: '乗鞍ヒルクライム',
    segments: Object.freeze([
      { name: '観光センター → 三本滝ゲート', distanceKm: 8.7, startElevM: 1460, endElevM: 1870 },
      { name: '三本滝ゲート → 位ヶ原山荘', distanceKm: 8.3, startElevM: 1870, endElevM: 2350 },
      { name: '位ヶ原山荘 → ゴール', distanceKm: 3.5, startElevM: 2350, endElevM: 2720 },
    ]),
  });

  /**
   * 一定パワーで走ったときの速度(m/s)。estimatePower と同じ式を v について解く(二分法)。
   * opts: { powerW, distanceKm, gainM, avgAltM, riderKg, bikeKg, cda, crr, drivetrainLoss }
   */
  function speedForPower(opts) {
    const o = Object.assign({}, DEFAULTS, opts);
    const geo = climbGeometry(o.distanceKm, o.gainM);
    const rho = airDensity(o.avgAltM);
    const mass = o.riderKg + o.bikeKg;
    const wheel = o.powerW * (1 - o.drivetrainLoss);
    const need = (v) => mass * G * v * (Math.sin(geo.theta) + o.crr * Math.cos(geo.theta)) + 0.5 * rho * o.cda * v * v * v;
    let lo = 0;
    let hi = 40;
    for (let i = 0; i < 80; i++) {
      const mid = (lo + hi) / 2;
      if (need(mid) > wheel) hi = mid;
      else lo = mid;
    }
    return (lo + hi) / 2;
  }

  /**
   * 標高による有酸素パワーの低下(海面 = 1.0)。Bassett et al. (1999) の回帰式、x は標高(km)。
   *   高地順応なし: % = 0.178x³ − 1.43x² − 4.07x + 100
   *   高地順応あり: % = −1.122x² − 1.8991x + 99.921
   */
  function altitudePowerFactor(altM, acclimatized = false) {
    const x = Math.max(0, altM || 0) / 1000;
    const pct = acclimatized
      ? -1.122 * x * x - 1.8991 * x + 99.921
      : 0.178 * x * x * x - 1.43 * x * x - 4.07 * x + 100;
    return pct / 100;
  }

  /**
   * コースを登ったときの予想タイム。
   * 基準パワーは FTP 推定と同じ式の逆 P = FTP × (60 / t)^k で、所要時間 t に見合う値を反復で求める。
   * altitude が true のとき、fixedLossPct (数値) があればコース全体で一律にその%だけパワーを下げる
   * (練習計画の仮定は −6%)。無ければ各地点のパワーを altitudePowerFactor(標高) / altitudePowerFactor(FTP計測地の標高) 倍にする。
   * 標高と空気密度の変化を反映するため、各区間を slices 個に分けて計算する(勾配は区間内で一定)。
   * opts: { ftp, riderKg, bikeKg, cda, crr, drivetrainLoss, k, course, altitude, fixedLossPct, acclimatized, ftpAltM, slices }
   */
  function predictClimb(opts) {
    const o = Object.assign({}, DEFAULTS, { course: NORIKURA_COURSE, altitude: true, acclimatized: false, ftpAltM: 0, slices: 10 }, opts);
    assertPositive('FTP', o.ftp);
    assertPositive('体重', o.riderKg);
    const fixed = typeof o.fixedLossPct === 'number' && Number.isFinite(o.fixedLossPct) ? 1 - o.fixedLossPct / 100 : null;
    const factorAt = (altM) => {
      if (!o.altitude) return 1;
      if (fixed !== null) return fixed;
      return altitudePowerFactor(altM, o.acclimatized) / altitudePowerFactor(o.ftpAltM, o.acclimatized);
    };
    const run = (basePowerW) => o.course.segments.map((seg) => {
      const gainM = seg.endElevM - seg.startElevM;
      const sliceKm = seg.distanceKm / o.slices;
      const sliceGain = gainM / o.slices;
      let sec = 0;
      let work = 0;
      for (let i = 0; i < o.slices; i++) {
        const altM = seg.startElevM + sliceGain * (i + 0.5);
        const powerW = basePowerW * factorAt(altM);
        const v = speedForPower({ ...o, powerW, distanceKm: sliceKm, gainM: sliceGain, avgAltM: altM });
        const t = (sliceKm * 1000) / v;
        sec += t;
        work += powerW * t;
      }
      const geo = climbGeometry(seg.distanceKm, gainM);
      return {
        name: seg.name, distanceKm: seg.distanceKm, gainM, gradePct: geo.gradePct,
        powerW: work / sec, speedKmh: (seg.distanceKm * 3600) / sec, sec,
      };
    });
    let minutes = 60;
    let basePowerW = o.ftp;
    let segments = run(basePowerW);
    for (let i = 0; i < 30; i++) {
      basePowerW = o.ftp * Math.pow(60 / minutes, o.k);
      segments = run(basePowerW);
      const next = segments.reduce((a, s) => a + s.sec, 0) / 60;
      if (Math.abs(next - minutes) < 1e-4) { minutes = next; break; }
      minutes = next;
    }
    const totalSec = segments.reduce((a, s) => a + s.sec, 0);
    const distanceKm = segments.reduce((a, s) => a + s.distanceKm, 0);
    const powerW = segments.reduce((a, s) => a + s.powerW * s.sec, 0) / totalSec;
    return {
      totalSec,
      powerW,
      basePowerW,
      altitudeLossPct: (1 - powerW / basePowerW) * 100,
      wkg: powerW / o.riderKg,
      pctFtp: (powerW / o.ftp) * 100,
      speedKmh: distanceKm / (totalSec / 3600),
      distanceKm,
      gainM: segments.reduce((a, s) => a + s.gainM, 0),
      segments,
    };
  }

  /** 秒 → "1:23:45" */
  /**
   * 目標タイム(分)に必要な FTP。predictClimb を FTP について二分法で解く。
   * opts は predictClimb と同じ(ftp は不要)。
   */
  function ftpForClimbTime(minutes, opts) {
    assertPositive('目標タイム', minutes);
    let lo = 50;
    let hi = 800;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (predictClimb({ ...opts, ftp: mid }).totalSec / 60 > minutes) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  }

  function formatClock(sec) {
    const t = Math.round(sec);
    const h = Math.floor(t / 3600);
    const m = Math.floor((t % 3600) / 60);
    const s = t % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  }

  // ---------- 体重の記録と減量計画 ----------

  /** その日を含む週の月曜(ローカル 00:00) */
  function mondayOf(date) {
    const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return d;
  }

  /**
   * 減量計画の折れ線: シーズン開始日に startKg、各期の終わり(weightGoalDate があればその日)に weightGoalKg。
   * 期の途中で目標に届く計画(4月末に目標体重に届く、など)は、その日から期の終わりまで維持になる。
   * 戻り値は日付順の [{ date, kg }]
   */
  function weightPlan(menus, startKg) {
    const points = [{ date: parseDate(menus.phases[0].start), kg: startKg }];
    for (const p of menus.phases) {
      if (typeof p.weightGoalKg !== 'number') continue;
      if (p.weightGoalDate && p.weightGoalDate !== p.end) points.push({ date: parseDate(p.weightGoalDate), kg: p.weightGoalKg });
      points.push({ date: parseDate(p.end), kg: p.weightGoalKg });
    }
    return points;
  }

  /** 計画の折れ線上で date の目標体重(線形補間。範囲外は端の値) */
  function targetWeightAt(plan, date) {
    if (daysBetween(plan[0].date, date) <= 0) return plan[0].kg;
    for (let i = 1; i < plan.length; i++) {
      const a = plan[i - 1];
      const b = plan[i];
      if (daysBetween(date, b.date) >= 0) {
        const span = daysBetween(a.date, b.date);
        return span > 0 ? a.kg + ((b.kg - a.kg) * daysBetween(a.date, date)) / span : b.kg;
      }
    }
    return plan[plan.length - 1].kg;
  }

  /**
   * 記録 [{ date: Date, kg }] と計画から、最新値・目標との差・ペース・注意を求める。
   */
  function weightStats(log, plan, menus) {
    const entries = [...log].sort((a, b) => a.date - b.date);
    if (!entries.length) return null;
    const latest = entries[entries.length - 1];
    const target = targetWeightAt(plan, latest.date);
    const diff = latest.kg - target;

    // 次の区切り(最新の記録より後の計画点)までに必要な週あたりのペース
    let next = null;
    const np = plan.find((p) => daysBetween(latest.date, p.date) > 0);
    if (np) {
      const weeks = daysBetween(latest.date, np.date) / 7;
      next = { date: np.date, kg: np.kg, weeks, pacePerWeek: (np.kg - latest.kg) / weeks };
    }

    // 直近4週の実際のペース(最新から28日以内で最も古い記録と比較)
    let recentPace = null;
    const base = entries.find((e) => e !== latest && daysBetween(e.date, latest.date) <= 28 && daysBetween(e.date, latest.date) >= 7);
    if (base) recentPace = (latest.kg - base.kg) / (daysBetween(base.date, latest.date) / 7);

    // 前週からの変化
    let lastChange = null;
    const prev = entries.length > 1 ? entries[entries.length - 2] : null;
    if (prev && daysBetween(prev.date, latest.date) === 7) lastChange = latest.kg - prev.kg;

    const warnings = [];
    if (lastChange !== null && -lastChange > prev.kg * 0.01) {
      warnings.push({ code: 'fast-loss', text: `1週間で ${(-lastChange).toFixed(1)}kg 減りました（体重の1%超）。減らしすぎに注意してください。` });
    }
    // 計画が「維持」の時期(目標が平らな区間)に減りすぎていないか
    const weekLater = new Date(latest.date);
    weekLater.setDate(weekLater.getDate() + 7);
    const maintaining = daysBetween(plan[0].date, latest.date) > 0 && Math.abs(targetWeightAt(plan, weekLater) - target) < 1e-9;
    if (maintaining && recentPace !== null && recentPace < -0.3) {
      warnings.push({ code: 'maintain-deficit', text: `体重を維持する時期に週 ${(-recentPace).toFixed(2)}kg のペースで減っています。エネルギー不足を作らないようにしてください。` });
    }
    if (diff >= 1) {
      warnings.push({ code: 'behind', text: `計画より ${diff.toFixed(1)}kg 重くなっています。` });
    }
    return { latest, target, diff, next, recentPace, lastChange, warnings };
  }

  // ---------- 期・週の判定 ----------

  /** "YYYY-MM-DD" → ローカル時刻の Date (00:00) */
  function parseDate(str) {
    const [y, m, d] = str.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  /** ローカル日付同士の差(日)。夏時間の影響を受けないよう UTC に揃えて比較 */
  function daysBetween(a, b) {
    const ua = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
    const ub = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
    return Math.round((ub - ua) / 86400000);
  }

  /**
   * date が menus の何期・何週目かを判定する。
   * 戻り値 status: 'before' | 'in' | 'after'
   * ブロック制の期: block(1始まり), weekInBlock(1〜blockWeeks), isRecovery
   * ブロック制でない期(P0・ピーク期): weekType = 'week{N}'
   */
  function getPhaseAndWeek(date, menus) {
    const phases = menus.phases;
    const blockWeeks = menus.blockWeeks || 3;
    const day = DAY_KEYS[date.getDay()];
    const first = parseDate(phases[0].start);
    const last = parseDate(phases[phases.length - 1].end);
    if (daysBetween(date, first) > 0) {
      return { status: 'before', day, daysUntilStart: daysBetween(date, first) };
    }
    if (daysBetween(last, date) > 0) {
      return { status: 'after', day, daysSinceEnd: daysBetween(last, date) };
    }
    for (let i = 0; i < phases.length; i++) {
      const p = phases[i];
      const start = parseDate(p.start);
      const end = parseDate(p.end);
      if (daysBetween(start, date) >= 0 && daysBetween(date, end) >= 0) {
        const weekIndex = Math.floor(daysBetween(start, date) / 7); // 0始まり
        const totalWeeks = Math.ceil((daysBetween(start, end) + 1) / 7);
        const result = {
          status: 'in',
          day,
          phaseIndex: i,
          phase: p,
          week: weekIndex + 1,
          totalWeeks,
        };
        if (p.blocks === false) {
          result.weekType = `week${weekIndex + 1}`;
          result.isRecovery = false;
        } else {
          result.block = Math.floor(weekIndex / blockWeeks) + 1;
          result.weekInBlock = (weekIndex % blockWeeks) + 1;
          result.isRecovery = result.weekInBlock === blockWeeks;
          result.weekType = result.isRecovery ? 'recovery' : 'load';
        }
        return result;
      }
    }
    // 期と期の間に隙間がある場合
    return { status: 'gap', day };
  }

  /**
   * 期・週・曜日からその日のメニューを探す。曜日単位で次の順に最初に見つかったものを使う。
   *   ブロック制・負荷週  : week{N} → block{B} → load{W} → load
   *   ブロック制・回復週  : week{N} → block{B}Recovery → recovery
   *   ブロック制でない期(blocks:false): week{N}
   * week{N} は期の第N週だけの上書き(テストの週、シミュレーションの週末など)
   */
  function templateChain(phase, info) {
    if (phase.blocks === false) return [`week${info.week}`];
    if (info.isRecovery) return [`week${info.week}`, `block${info.block}Recovery`, 'recovery'];
    return [`week${info.week}`, `block${info.block}`, `load${info.weekInBlock}`, 'load'];
  }

  function findDayMenu(phase, info, day) {
    const templates = phase.templates || {};
    for (const key of templateChain(phase, info)) {
      if (templates[key] && templates[key][day]) return { key, menu: templates[key][day] };
    }
    return null;
  }

  // ---------- セッションの種類 ----------

  /** menus.json の kind。強度判定の対象(キーセッション)は vo2 / threshold / sst / race */
  const SESSION_KINDS = Object.freeze({
    vo2: 'VO2', threshold: '閾値', sst: 'SST・閾値ロング', race: 'レースシミュレーション',
    z2: 'Z2', test: 'FTPテスト', opener: '刺激入れ・調整', event: 'レース',
  });
  const KEY_KINDS = Object.freeze(['vo2', 'threshold', 'sst', 'race']);
  const isKeySession = (menu) => !!menu && KEY_KINDS.includes(menu.kind);

  // ---------- %FTP → W 変換 ----------

  function roundTo5(w) {
    return Math.round(w / 5) * 5;
  }

  /** pct (数値 or [下限, 上限]) を W / W/kg に変換 */
  function resolveIntensity(pct, ftp, weightKg) {
    const range = Array.isArray(pct) ? pct : [pct, pct];
    const w = range.map((p) => roundTo5((ftp * p) / 100));
    const wkg = weightKg > 0 ? w.map((x) => x / weightKg) : null;
    return { pct: range, w, wkg, isRange: range[0] !== range[1] };
  }

  /** {min, sec} → 秒 */
  function durationSec(d) {
    return (d.min || 0) * 60 + (d.sec || 0);
  }

  /**
   * 区間を表示用に解決する。区間の書式:
   *   単一: { label, pct, min | sec }
   *   反復: { label, reps, work: {pct, min|sec}, rest?: {pct, min|sec}, restFirst?, restLabel?, sets?, setRest?: {pct, min|sec} }
   *   メモ: { label, note }  (パワー無し)
   */
  function resolveSegment(seg, ftp, weightKg) {
    if (seg.work) {
      const reps = seg.reps || 1;
      const sets = seg.sets || 1;
      const work = { ...resolveIntensity(seg.work.pct, ftp, weightKg), sec: durationSec(seg.work) };
      const rest = seg.rest ? { ...resolveIntensity(seg.rest.pct, ftp, weightKg), sec: durationSec(seg.rest) } : null;
      const setRest = seg.setRest && sets > 1
        ? { ...resolveIntensity(seg.setRest.pct, ftp, weightKg), sec: durationSec(seg.setRest) }
        : null;
      // 1セット = work×reps + rest×(reps−1)。restFirst なら (rest→work)×reps。セット間休息は sets−1 回
      const restFirst = !!(seg.restFirst && rest);
      const perSet = work.sec * reps + (rest ? rest.sec * (restFirst ? reps : reps - 1) : 0);
      const totalSec = perSet * sets + (setRest ? setRest.sec * (sets - 1) : 0);
      // restLabel: つなぎが休みでない反復(アタック→登り など)で「つなぎ」の代わりに表示する名前
      return { type: 'interval', label: seg.label, note: seg.note, reps, sets, restFirst, restLabel: seg.restLabel || 'つなぎ', work, rest, setRest, totalSec };
    }
    if (seg.pct === undefined) {
      return { type: 'note', label: seg.label, note: seg.note, totalSec: durationSec(seg) };
    }
    return {
      type: 'steady',
      label: seg.label,
      note: seg.note,
      ...resolveIntensity(seg.pct, ftp, weightKg),
      totalSec: durationSec(seg),
    };
  }

  function resolveMenu(menu, ftp, weightKg) {
    const segments = (menu.segments || []).map((s) => resolveSegment(s, ftp, weightKg));
    const totalSec = segments.reduce((a, s) => a + s.totalSec, 0);
    return { title: menu.title, notes: menu.notes || [], segments, totalSec };
  }

  /** 秒 → "1時間30分" / "45分" / "30秒" */
  function formatDuration(sec) {
    if (sec < 60) return `${Math.round(sec)}秒`;
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.round(sec % 60);
    let out = '';
    if (h) out += `${h}時間`;
    if (m) out += `${m}分`;
    if (s) out += `${s}秒`;
    return out;
  }

  return {
    DEFAULTS,
    DAY_KEYS,
    DAY_LABELS,
    WEEK_ORDER,
    ftpFromPower,
    ftpFrom20min,
    durationWarning,
    airDensity,
    climbGeometry,
    estimatePower,
    parseTime,
    parseDate,
    daysBetween,
    getPhaseAndWeek,
    templateChain,
    findDayMenu,
    SESSION_KINDS,
    KEY_KINDS,
    isKeySession,
    roundTo5,
    resolveIntensity,
    resolveSegment,
    resolveMenu,
    formatDuration,
    NORIKURA_COURSE,
    speedForPower,
    altitudePowerFactor,
    predictClimb,
    ftpForClimbTime,
    formatClock,
    mondayOf,
    weightPlan,
    targetWeightAt,
    weightStats,
  };
});
