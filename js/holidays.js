/**
 * holidays.js - 日本の祝日判定 (内閣府の規定に基づく計算。2000〜2099年)
 *
 * 春分・秋分は近似式(1980〜2099年で有効)。振替休日・国民の休日にも対応。
 * 年末年始(12/29〜1/3)の休業は祝日ではないため、ここでは扱いません。
 */

const JapanHolidays = (() => {
  const cache = new Map();

  const key = (y, m, d) => `${y}-${m}-${d}`;

  function nthMonday(year, month, n) {
    const firstDow = new Date(year, month - 1, 1).getDay(); // 0=日
    const firstMonday = 1 + ((8 - firstDow) % 7);
    return firstMonday + (n - 1) * 7;
  }

  function equinox(year, spring) {
    const base = spring ? 20.8431 : 23.2488;
    return Math.floor(base + 0.242194 * (year - 1980) - Math.floor((year - 1980) / 4));
  }

  /** その年の祝日を Set<"y-m-d"> で返す */
  function build(year) {
    const set = new Set();
    const add = (m, d) => set.add(key(year, m, d));

    add(1, 1);                                        // 元日
    add(1, nthMonday(year, 1, 2));                    // 成人の日
    add(2, 11);                                       // 建国記念の日
    if (year >= 2020) add(2, 23);                     // 天皇誕生日
    add(3, equinox(year, true));                      // 春分の日
    add(4, 29);                                       // 昭和の日
    add(5, 3); add(5, 4); add(5, 5);                  // 憲法記念日・みどりの日・こどもの日

    if (year === 2020) add(7, 23);                    // 海の日 (東京五輪特例)
    else if (year === 2021) add(7, 22);
    else add(7, nthMonday(year, 7, 3));

    if (year === 2020) add(8, 10);                    // 山の日
    else if (year === 2021) add(8, 8);
    else add(8, 11);

    add(9, nthMonday(year, 9, 3));                    // 敬老の日
    add(9, equinox(year, false));                     // 秋分の日

    if (year === 2020) add(7, 24);                    // スポーツの日
    else if (year === 2021) add(7, 23);
    else add(10, nthMonday(year, 10, 2));

    add(11, 3);                                       // 文化の日
    add(11, 23);                                      // 勤労感謝の日

    // 国民の休日 (祝日に挟まれた平日)
    for (let m = 1; m <= 12; m++) {
      const days = new Date(year, m, 0).getDate();
      for (let d = 2; d < days; d++) {
        if (set.has(key(year, m, d))) continue;
        const dow = new Date(year, m - 1, d).getDay();
        if (dow === 0) continue;
        if (set.has(key(year, m, d - 1)) && set.has(key(year, m, d + 1))) add(m, d);
      }
    }

    // 振替休日 (日曜の祝日 → 次の祝日でない日)
    const originals = [...set];
    for (const k of originals) {
      const [y, m, d] = k.split('-').map(Number);
      if (new Date(y, m - 1, d).getDay() !== 0) continue;
      const next = new Date(y, m - 1, d + 1);
      while (set.has(key(next.getFullYear(), next.getMonth() + 1, next.getDate()))) {
        next.setDate(next.getDate() + 1);
      }
      if (next.getFullYear() === year) set.add(key(year, next.getMonth() + 1, next.getDate()));
    }
    return set;
  }

  function isHoliday(date = new Date()) {
    const y = date.getFullYear();
    if (!cache.has(y)) cache.set(y, build(y));
    return cache.get(y).has(key(y, date.getMonth() + 1, date.getDate()));
  }

  return { isHoliday };
})();
