/**
 * openinghours.js - OSM opening_hours の簡易判定
 *
 * 対応: 24/7 / "Mo-Fr 09:00-17:00; Sa 09:00-12:00" / off・closed / 複数時間帯 / 日跨ぎ(22:00-02:00)
 * PH(祝日)は日本の祝日として判定 (JapanHolidays)。"PH off" / "Mo-Fr,PH 09:00-17:00" など
 * 非対応(=判定不能で null を返す): SH(学校休暇)、月・週指定、日の出日没、"+" など
 *
 * 戻り値: true(営業中) / false(営業時間外) / null(不明)
 * 時刻は端末のローカル時刻で判定します。
 */

const OpeningHours = (() => {
  const DAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
  const DAY_RE = '(?:Mo|Tu|We|Th|Fr|Sa|Su)';
  const ITEM_RE = `(?:${DAY_RE}(?:-${DAY_RE})?|PH)`;
  const DAY_SPEC_RE = new RegExp(`^${ITEM_RE}(?:,${ITEM_RE})*$`);
  const TIME_RANGE_RE = /^\d{1,2}:\d{2}-\d{1,2}:\d{2}$/;

  /** 曜日指定を { set: 曜日番号の集合, ph: 祝日を含むか } にする */
  function expandDays(spec) {
    const set = new Set();
    let ph = false;
    for (const part of spec.split(',')) {
      if (part === 'PH') { ph = true; continue; }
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
    return { set, ph };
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
    text = text.replace(/(\d),\s+(?=(?:Mo|Tu|We|Th|Fr|Sa|Su|PH)\b)/g, '$1;');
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

  /** ある日の営業時間帯(後の規則が前の規則を上書き)。規則に該当しなければ空(=休み) */
  function intervalsForDate(rules, date) {
    const dayIdx = date.getDay();
    const holiday = JapanHolidays.isHoliday(date);
    let intervals = [];
    for (const rule of rules) {
      const matches = rule.days === null || rule.days.set.has(dayIdx) || (rule.days.ph && holiday);
      if (matches) intervals = rule.off ? [] : rule.ranges;
    }
    return intervals;
  }

  function isOpenNow(raw, now = new Date()) {
    const rules = parse(raw);
    if (!rules) return null;

    const minutes = now.getHours() * 60 + now.getMinutes();
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);

    for (const [s, e] of intervalsForDate(rules, now)) {
      if (minutes >= s && minutes < e) return true;
    }
    // 前日からの日跨ぎ営業
    for (const [, e] of intervalsForDate(rules, yesterday)) {
      if (e > 1440 && minutes < e - 1440) return true;
    }
    return false;
  }

  return { parse, isOpenNow };
})();
