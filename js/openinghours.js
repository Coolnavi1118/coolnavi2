/**
 * openinghours.js - OSM opening_hours の簡易判定
 *
 * 対応: 24/7 / "Mo-Fr 09:00-17:00; Sa 09:00-12:00" / off・closed / 複数時間帯 / 日跨ぎ(22:00-02:00)
 * 非対応(=判定不能で null を返す): PH・SH(祝日)、月・週指定、日の出日没、"+" など
 *
 * 戻り値: true(営業中) / false(営業時間外) / null(不明)
 * 時刻は端末のローカル時刻で判定します。
 */

const OpeningHours = (() => {
  const DAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
  const DAY_RE = '(?:Mo|Tu|We|Th|Fr|Sa|Su)';
  const DAY_SPEC_RE = new RegExp(`^${DAY_RE}(?:-${DAY_RE})?(?:,${DAY_RE}(?:-${DAY_RE})?)*$`);
  const TIME_RANGE_RE = /^\d{1,2}:\d{2}-\d{1,2}:\d{2}$/;

  function expandDays(spec) {
    const set = new Set();
    for (const part of spec.split(',')) {
      const [a, b] = part.split('-');
      const ia = DAYS.indexOf(a);
      if (b === undefined) {
        set.add(ia);
      } else {
        const ib = DAYS.indexOf(b);
        for (let i = ia; ; i = (i + 1) % 7) {
          set.add(i);
          if (i === ib) break;
        }
      }
    }
    return set;
  }

  function toMinutes(hhmm) {
    const [h, m] = hhmm.split(':').map(Number);
    return h * 60 + m;
  }

  /** 文字列を規則の配列にする。解釈できない場合は null */
  function parse(raw) {
    if (typeof raw !== 'string') return null;
    let text = raw.trim();
    if (!text) return null;
    if (text === '24/7') return [{ days: null, off: false, ranges: [[0, 1440]] }];

    // "09:00-17:00, Sa 09:00-12:00" のようなカンマ区切りの規則をセミコロンに揃える
    text = text.replace(/(\d),\s+(?=(?:Mo|Tu|We|Th|Fr|Sa|Su)\b)/g, '$1;');
    const rules = [];

    for (const chunk of text.split(';')) {
      const part = chunk.trim().replace(/,\s+/g, ',');
      if (!part) continue;
      const tokens = part.split(/\s+/);

      let days = null;
      if (DAY_SPEC_RE.test(tokens[0])) {
        days = expandDays(tokens[0]);
        tokens.shift();
      }
      const rest = tokens.join(' ');

      if (/^(off|closed)$/i.test(rest)) {
        rules.push({ days, off: true, ranges: [] });
        continue;
      }
      if (rest === '24/7' || rest === '00:00-24:00') {
        rules.push({ days, off: false, ranges: [[0, 1440]] });
        continue;
      }
      const rangeTokens = rest.split(',');
      if (rangeTokens.length === 0 || !rangeTokens.every(t => TIME_RANGE_RE.test(t))) {
        return null; // PH / 月指定など未対応の記法
      }
      const ranges = rangeTokens.map(t => {
        const [s, e] = t.split('-');
        let start = toMinutes(s);
        let end = toMinutes(e);
        if (end <= start) end += 1440; // 日跨ぎ
        return [start, end];
      });
      rules.push({ days, off: false, ranges });
    }
    return rules.length > 0 ? rules : null;
  }

  /** ある曜日の営業時間帯(後の規則が前の規則を上書き)。規則に該当しなければ空(=休み) */
  function intervalsForDay(rules, dayIdx) {
    let intervals = [];
    for (const rule of rules) {
      if (rule.days === null || rule.days.has(dayIdx)) {
        intervals = rule.off ? [] : rule.ranges;
      }
    }
    return intervals;
  }

  function isOpenNow(raw, now = new Date()) {
    const rules = parse(raw);
    if (!rules) return null;

    const day = now.getDay();
    const minutes = now.getHours() * 60 + now.getMinutes();

    for (const [s, e] of intervalsForDay(rules, day)) {
      if (minutes >= s && minutes < e) return true;
    }
    // 前日からの日跨ぎ営業
    for (const [, e] of intervalsForDay(rules, (day + 6) % 7)) {
      if (e > 1440 && minutes < e - 1440) return true;
    }
    return false;
  }

  return { parse, isOpenNow };
})();
