/**
 * recommendation.js - 距離計算・クーリングシェルター総合評価・日陰案内ロジック
 */

function calculateDistance(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function calculateWalkingMinutes(distanceMeters) {
  if (!distanceMeters || distanceMeters <= 0) return 1;
  return Math.max(1, Math.ceil(distanceMeters / 80));
}

function formatDistance(distanceMeters) {
  if (distanceMeters === null || distanceMeters === undefined || isNaN(distanceMeters)) {
    return "-- m";
  }
  if (distanceMeters < 1000) {
    return `${Math.round(distanceMeters)}m`;
  }
  return `${(distanceMeters / 1000).toFixed(1)}km`;
}

function calculateBearing(lat1, lon1, lat2, lon2) {
  const y = Math.sin((lon2 - lon1) * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180);
  const x = Math.cos(lat1 * Math.PI / 180) * Math.sin(lat2 * Math.PI / 180) -
            Math.sin(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.cos((lon2 - lon1) * Math.PI / 180);
  const bearingRad = Math.atan2(y, x);
  return (bearingRad * 180 / Math.PI + 360) % 360;
}

/**
 * 地点Pから線分AB(緯度経度)までの最短距離(メートル)を算出 (ルート逸脱検知用)
 */
function pointToSegmentDistance(pLat, pLon, aLat, aLon, bLat, bLon) {
  const latRef = pLat * Math.PI / 180;
  const mPerDegLat = 111132.92;
  const mPerDegLon = 111412.84 * Math.cos(latRef);

  const px = (pLon - aLon) * mPerDegLon;
  const py = (pLat - aLat) * mPerDegLat;
  const bx = (bLon - aLon) * mPerDegLon;
  const by = (bLat - aLat) * mPerDegLat;

  const lenSq = bx * bx + by * by;
  if (lenSq === 0) {
    return Math.sqrt(px * px + py * py);
  }

  let t = (px * bx + py * by) / lenSq;
  t = Math.max(0, Math.min(1, t));

  const closestX = t * bx;
  const closestY = t * by;
  const dx = px - closestX;
  const dy = py - closestY;
  return Math.sqrt(dx * dx + dy * dy);
}

/**
 * 緯度経度から磁気偏角(度: 東偏正 / 西偏負)を算出
 * 日本国内では国土地理院の2次多項式モデル＋経年変化を適用
 */
function getMagneticDeclination(lat, lon) {
  if (typeof lat !== 'number' || typeof lon !== 'number' || isNaN(lat) || isNaN(lon)) {
    return 0;
  }

  // 日本周辺 (北緯20〜46度, 東経122〜154度)
  if (lat >= 20 && lat <= 46 && lon >= 122 && lon <= 154) {
    const phi = lat - 37;
    const lam = lon - 138;
    const yearsSince2020 = Math.max(0, new Date().getFullYear() - 2020);
    // 2020.0年値ベースの近似式 + 西偏の経年進行 (約 +0.05度/年)
    const westDeclination =
      (7 + 57.201 / 60) +
      (18.75 / 60) * phi -
      (6.761 / 60) * lam +
      (0.059 / 60) * phi * phi -
      (0.014 / 60) * phi * lam -
      (0.579 / 60) * lam * lam +
      yearsSince2020 * 0.05;
    return Number((-westDeclination).toFixed(2));
  }

  // 日本国外の簡易双極子近似 (磁北極 80.7N, 72.7W)
  const poleLat = 80.7 * Math.PI / 180;
  const poleLon = -72.7 * Math.PI / 180;
  const latRad = lat * Math.PI / 180;
  const lonRad = lon * Math.PI / 180;
  const dLon = poleLon - lonRad;
  const y = Math.sin(dLon) * Math.cos(poleLat);
  const x = Math.cos(latRad) * Math.sin(poleLat) - Math.sin(latRad) * Math.cos(poleLat) * Math.cos(dLon);
  return Number((Math.atan2(y, x) * 180 / Math.PI).toFixed(2));
}

/**
 * 太陽の位置（方位角: 北=0°で時計回り、高度: 水平=0°）を天文計算で求める
 * 日付・緯度・経度(南中時刻のずれ)を考慮した標準的な近似式 (誤差は1度未満程度)
 */
function getSunPosition(lat, lon, date = new Date()) {
  const rad = Math.PI / 180;
  const n = date.getTime() / 86400000 + 2440587.5 - 2451545.0; // J2000.0からの日数

  const meanLon = (280.460 + 0.9856474 * n) % 360;
  const g = ((357.528 + 0.9856003 * n) % 360) * rad;
  const eclLon = (meanLon + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * rad;
  const eps = (23.439 - 0.0000004 * n) * rad;

  const ra = Math.atan2(Math.cos(eps) * Math.sin(eclLon), Math.cos(eclLon));
  const dec = Math.asin(Math.sin(eps) * Math.sin(eclLon));

  const gmst = (280.46061837 + 360.98564736629 * n) % 360;
  const hourAngle = (gmst + lon) * rad - ra;
  const latR = lat * rad;

  const altitude = Math.asin(
    Math.sin(latR) * Math.sin(dec) + Math.cos(latR) * Math.cos(dec) * Math.cos(hourAngle)
  ) / rad;

  // 南基準(西向き正)の方位角 → 北基準(時計回り)に変換
  const azFromSouth = Math.atan2(
    Math.sin(hourAngle),
    Math.cos(hourAngle) * Math.sin(latR) - Math.tan(dec) * Math.cos(latR)
  ) / rad;
  const azimuth = (azFromSouth + 180 + 360) % 360;

  return { azimuth, altitude };
}

/**
 * 進行方向(bearing)と太陽の位置から「日陰のアドバイス」を生成
 * ※建物データは使っていないため、日陰の有無は断定せず「影ができやすい側」として案内します
 */
function getShadeAdvice(bearing, lat = 35.68, lon = 139.76) {
  const sun = getSunPosition(lat, lon);
  if (sun.altitude < 5) {
    return { side: "neutral", text: "太陽が低く、直射日光は弱まっています。安全に進んでください。" };
  }

  // 進行方向に対する太陽の相対角度 (右が正)
  let relAngle = (sun.azimuth - bearing + 360) % 360;
  if (relAngle > 180) relAngle -= 360;

  if (Math.abs(relAngle) < 30) {
    return { side: "front", text: "太陽がほぼ正面です。日傘や帽子で日差しを避け、建物や街路樹の影があれば活用しましょう。" };
  } else if (Math.abs(relAngle) > 150) {
    return { side: "back", text: "太陽は背後です。背中に日差しを受けるため、首元や頭を冷やしながら進みましょう。" };
  } else if (relAngle > 0) {
    return { side: "left", text: "太陽は進行方向の右側です。建物があれば道の【左側】に影ができやすいので、左寄りを歩くと日差しを避けられます。" };
  } else {
    return { side: "right", text: "太陽は進行方向の左側です。建物があれば道の【右側】に影ができやすいので、右寄りを歩くと日差しを避けられます。" };
  }
}

/**
 * クーリングシェルター総合おすすめスコアを計算
 */
function calculateRecommendationScore(place, currentLocation) {
  let score = 0;
  const tags = [];
  const reasons = [];

  // 1. 距離スコア (最大35点)
  let distance = 0;
  if (currentLocation && currentLocation.latitude && currentLocation.longitude) {
    distance = calculateDistance(
      currentLocation.latitude,
      currentLocation.longitude,
      place.latitude,
      place.longitude
    );

    if (distance <= 150) {
      score += 35;
      reasons.push("すぐ目の前");
    } else if (distance <= 350) {
      score += 30;
      reasons.push("歩いてすぐ");
    } else if (distance <= 700) {
      score += 24;
    } else if (distance <= 1200) {
      score += 15;
    } else if (distance <= 1800) {
      score += 8;
    } else {
      score += 2;
    }
  } else {
    score += 20;
  }

  // 2. 冷房設備 (最大25点: 確認された場合のみ加点)
  if (place.airConditioner === true) {
    score += 25;
    tags.push("冷房あり");
  }

  // 3. クーリングシェルター公的指定 (最大15点: 確認された場合のみ加点)
  if (place.coolingShelter === true) {
    score += 15;
    tags.push("指定暑熱避難施設");
    reasons.push("公的避難シェルター");
  }

  // 4. 休憩座席 (最大10点: 確認された場合のみ加点)
  if (place.seat === true) {
    score += 10;
    tags.push("座席あり");
  }

  // 5. 冷水機・給水スポット (最大5点: 確認された場合のみ加点)
  if (place.waterDispenser === true) {
    score += 5;
    tags.push("給水あり");
  }

  // 6. 屋内施設 (最大5点: 確認された場合のみ加点)
  if (place.indoor === true) {
    score += 5;
    tags.push("屋内");
  }

  // 7. 混雑度 (最大5点: 実報告がある場合のみ反映)
  if (place.crowdLevel === 'low') {
    score += 5;
    tags.push("空きあり(報告)");
    reasons.push("ゆったり休憩可能");
  } else if (place.crowdLevel === 'medium') {
    score += 3;
    tags.push("適度な利用(報告)");
  }

  score = Math.min(100, Math.max(0, Math.round(score)));

  let rank = "周辺施設";
  let badgeClass = "badge-normal";

  if (score >= 75) {
    rank = "最優先おすすめ避難先";
    badgeClass = "badge-super";
  } else if (score >= 50) {
    rank = "おすすめ候補";
    badgeClass = "badge-high";
  } else if (score >= 30) {
    rank = "近隣スポット";
    badgeClass = "badge-mid";
  }

  return {
    score,
    rank,
    badgeClass,
    tags,
    distance,
    walkingMinutes: calculateWalkingMinutes(distance),
    formattedDistance: formatDistance(distance),
    primaryReason: reasons.length > 0 ? reasons.join('・') : (place.facilityType || "周辺施設")
  };
}
