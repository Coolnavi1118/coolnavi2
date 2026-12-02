/**
 * places.js - 現在地連動リアルタイムオープンデータ検索
 *
 * - Overpass API (複数ミラーを時間差で並列問い合わせ) で周辺施設を取得
 * - Overpass全滅時は OSM Core API (map.json)、それも不可・0件時は Photon OSM検索 に切替
 * - どの経路でも架空施設は一切生成しません
 * - 逆ジオコーディングには Photon /reverse + 国土地理院 API を使用
 * - 未記載項目は null (不明) として扱い、固定値での穴埋めは行いません
 */

const PlacesManager = {
  places: [],
  weather: null,
  isLoading: false,
  fetchStatus: 'idle', // 'idle' | 'loading' | 'success' | 'empty' | 'error'
  fetchError: null,
  lastSearchRadius: 2000,
  LOCAL_STORAGE_REPORTS_KEY: 'coolnavi_user_reports',
  officialShelters: null, // data/shelters.json の内容 (未取得は null)
  officialDataInfo: null,

  parseBooleanTag(val) {
    if (val === 'yes' || val === 'true' || val === true) return true;
    if (val === 'no' || val === 'false' || val === false) return false;
    return null;
  },

  buildOsmAddress(tags) {
    if (!tags) return null;
    if (tags['addr:full'] && tags['addr:full'].trim()) {
      return tags['addr:full'].trim();
    }

    const parts = [
      tags['addr:province'] || tags['addr:prefecture'],
      tags['addr:city'],
      tags['addr:ward'],
      tags['addr:suburb'],
      tags['addr:quarter'],
      tags['addr:neighbourhood'],
      tags['addr:street'],
      tags['addr:block_number'] ? `${tags['addr:block_number']}-` : null,
      tags['addr:housenumber']
    ].filter(Boolean);

    if (parts.length === 0) return null;

    let joined = parts.join('');
    if (joined.endsWith('-')) joined = joined.slice(0, -1);
    return joined.trim() || null;
  },

  buildPhotonAddress(props) {
    if (!props) return null;
    const parts = [
      props.city,
      props.district,
      props.locality,
      props.street && props.street !== props.name ? props.street : null,
      props.housenumber
    ].filter(Boolean);

    // 重複パーツの簡易除去
    const unique = [];
    for (const p of parts) {
      if (!unique.includes(p)) unique.push(p);
    }
    return unique.length > 0 ? unique.join('') : null;
  },

  async fetchJsonWithTimeout(url, options = {}, timeoutMs = 10000) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, { ...options, signal: controller.signal });
      clearTimeout(timeoutId);
      if (!response.ok) {
        const err = new Error(`HTTP ${response.status}`);
        err.status = response.status;
        throw err;
      }
      return await response.json();
    } catch (e) {
      clearTimeout(timeoutId);
      throw e;
    }
  },

  /**
   * 逆ジオコーディング (Photon + 国土地理院) で施設座標から実住所を補完
   */
  async resolveAddress(place) {
    if (!place || place.address || place._addressLookupAttempted) {
      return place ? place.address : null;
    }
    place._addressLookupAttempted = true;

    // 1. Photon reverse API (CORS *, OSM住所情報)
    try {
      const data = await this.fetchJsonWithTimeout(
        `https://photon.komoot.io/reverse?lat=${place.latitude}&lon=${place.longitude}&limit=1`,
        {},
        5000
      );
      if (data && Array.isArray(data.features) && data.features[0]) {
        const addr = this.buildPhotonAddress(data.features[0].properties);
        if (addr) {
          place.address = addr;
          place.addressSource = 'photon_reverse';
          return place.address;
        }
      }
    } catch (e) {
      console.warn('Photon逆ジオコーディング失敗:', e.message);
    }

    // 2. 国土地理院 逆ジオコーディング (日本国内・CORS *)
    try {
      const gsi = await this.fetchJsonWithTimeout(
        `https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress?lat=${place.latitude}&lon=${place.longitude}`,
        {},
        5000
      );
      if (gsi && gsi.results && gsi.results.lv01Nm) {
        place.address = gsi.results.lv01Nm;
        place.addressSource = 'gsi_reverse';
        return place.address;
      }
    } catch (e) {
      console.warn('GSI逆ジオコーディング失敗:', e.message);
    }

    return null;
  },

  isTargetFacilityTags(tags) {
    if (!tags) return false;
    const rawName = (tags['name:ja'] || tags.name || tags['name:en'] || '').trim();
    if (!rawName) return false;

    const amenity = tags.amenity || '';
    const emergency = tags.emergency || '';
    const shop = tags.shop || '';
    const tourism = tags.tourism || '';

    return (
      emergency === 'designated_cooling_shelter' ||
      emergency === 'shelter' ||
      tags.cooling_shelter === 'yes' ||
      amenity === 'library' ||
      amenity === 'community_centre' ||
      amenity === 'townhall' ||
      amenity === 'cafe' ||
      amenity === 'public_building' ||
      amenity === 'social_facility' ||
      amenity === 'arts_centre' ||
      tourism === 'museum' ||
      shop === 'mall' ||
      shop === 'department_store'
    );
  },

  mapOsmElementToPlace(el, pLat, pLon, userLat, userLon) {
    const tags = el.tags || {};
    const name = (tags['name:ja'] || tags.name || tags['name:en']).trim();
    const amenity = tags.amenity || '';
    const emergency = tags.emergency || '';
    const shop = tags.shop || '';
    const tourism = tags.tourism || '';

    const isDesignatedCooling = emergency === 'designated_cooling_shelter' || tags.cooling_shelter === 'yes';
    const isShelter = isDesignatedCooling || emergency === 'shelter';

    let facilityType = '公共・商業施設';
    if (isDesignatedCooling) facilityType = '指定暑熱避難施設';
    else if (emergency === 'shelter') facilityType = '避難施設';
    else if (amenity === 'library') facilityType = '図書館';
    else if (amenity === 'community_centre') facilityType = 'コミュニティセンター';
    else if (amenity === 'townhall') facilityType = '市役所・区役所等';
    else if (amenity === 'cafe') facilityType = 'カフェ・飲食店';
    else if (amenity === 'arts_centre' || tourism === 'museum') facilityType = '文化・展示施設';
    else if (shop === 'mall' || shop === 'department_store') facilityType = '商業施設';
    else if (amenity === 'public_building' || amenity === 'social_facility') facilityType = '公共施設';

    const designatedAuthority = isDesignatedCooling
      ? (tags.operator || '指定クーリングシェルター')
      : isShelter
      ? (tags.operator || '避難場所')
      : (tags.operator || null);

    const address = this.buildOsmAddress(tags);
    const openingHours = (tags.opening_hours && tags.opening_hours.trim()) ? tags.opening_hours.trim() : null;

    let capacity = null;
    if (tags.capacity !== undefined && tags.capacity !== null) {
      const parsedCap = Number(tags.capacity);
      if (!isNaN(parsedCap) && parsedCap > 0) capacity = parsedCap;
    }

    const airConditioner = this.parseBooleanTag(tags.air_conditioning);

    let seat = this.parseBooleanTag(tags.indoor_seating);
    if (seat === null) seat = this.parseBooleanTag(tags.seating);
    if (seat === null) seat = this.parseBooleanTag(tags.bench);

    const toilet = this.parseBooleanTag(tags.toilets);
    const waterDispenser = this.parseBooleanTag(tags.drinking_water);
    const indoor = this.parseBooleanTag(tags.indoor);

    const dist = calculateDistance(userLat, userLon, pLat, pLon);

    return {
      id: `real_${el.type || 'node'}_${el.id}`,
      name,
      facilityType,
      coolingShelter: isDesignatedCooling ? true : null,
      designatedAuthority,
      latitude: pLat,
      longitude: pLon,
      address,
      addressSource: address ? 'osm_tags' : null,
      openingHours,
      capacity,
      airConditioner,
      seat,
      toilet,
      indoor,
      waterDispenser,
      crowdLevel: null,
      distance: dist,
      lastUpdated: 'OpenStreetMap (実データ)',
      description: tags.description || null
    };
  },

  /**
   * 半径(m)から bbox の緯度・経度幅(度)を算出 (経度は緯度で補正)
   */
  radiusToDeltas(lat, radius) {
    const dLat = radius / 111320;
    const dLon = radius / (111320 * Math.max(0.2, Math.cos(lat * Math.PI / 180)));
    return { dLat, dLon };
  },

  /**
   * OSM要素(node / center付きway・relation)を Place 配列へ変換
   */
  elementsToPlaces(elements, userLat, userLon, radius) {
    const places = [];
    const seen = new Set();
    for (const el of elements) {
      if (!this.isTargetFacilityTags(el.tags)) continue;

      let pLat = null;
      let pLon = null;
      if (typeof el.lat === 'number' && typeof el.lon === 'number') {
        pLat = el.lat;
        pLon = el.lon;
      } else if (el.center && typeof el.center.lat === 'number' && typeof el.center.lon === 'number') {
        pLat = el.center.lat;
        pLon = el.center.lon;
      }
      if (pLat === null || pLon === null) continue;

      const key = `${el.type}_${el.id}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const place = this.mapOsmElementToPlace(el, pLat, pLon, userLat, userLon);
      if (place.distance <= radius) places.push(place);
    }
    return places;
  },

  /**
   * 時間差ずらしで複数URLに同じ問い合わせを投げ、最初に成功した結果を採用
   * (遅いミラー・落ちているミラーに全体が引きずられないようにする)
   */
  async hedgedRequest(urls, buildRequest, staggerMs = 1200, timeoutMs = 14000) {
    return new Promise((resolve, reject) => {
      const controllers = [];
      const timers = [];
      let pending = urls.length;
      let finished = false;
      let lastErr = null;

      const finish = (fn, value) => {
        if (finished) return;
        finished = true;
        timers.forEach(clearTimeout);
        controllers.forEach(c => c.abort());
        fn(value);
      };
      const onFail = (err) => {
        lastErr = err;
        console.warn('施設検索ミラー失敗:', err && err.message);
        pending -= 1;
        if (pending === 0) finish(reject, lastErr || new Error('施設検索APIへ接続できませんでした'));
      };

      urls.forEach((url, i) => {
        timers.push(setTimeout(async () => {
          if (finished) return;
          const controller = new AbortController();
          controllers.push(controller);
          const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
          timers.push(timeoutId);
          try {
            const { init } = buildRequest(url);
            const res = await fetch(url, { ...init, signal: controller.signal });
            if (!res.ok) {
              const e = new Error(`HTTP ${res.status}`);
              e.status = res.status;
              throw e;
            }
            const data = await res.json();
            if (!data || !Array.isArray(data.elements)) throw new Error('応答形式が不正です');
            finish(resolve, data);
          } catch (e) {
            if (!finished) onFail(e);
          }
        }, i * staggerMs));
      });
    });
  },

  /**
   * 方式1: Overpass API (複数ミラー)。around で正確に半径指定
   */
  async fetchFromOverpass(lat, lon, radius) {
    const around = `(around:${Math.round(radius)},${lat.toFixed(6)},${lon.toFixed(6)})`;
    const query = `[out:json][timeout:15];
(
  nwr${around}["emergency"="designated_cooling_shelter"];
  nwr${around}["cooling_shelter"="yes"];
  nwr${around}["emergency"="shelter"]["name"];
  nwr${around}["amenity"="library"];
  nwr${around}["amenity"="community_centre"];
  nwr${around}["amenity"="townhall"];
  nwr${around}["amenity"="cafe"]["name"];
  nwr${around}["amenity"="arts_centre"];
  nwr${around}["tourism"="museum"];
  nwr${around}["shop"="mall"];
  nwr${around}["shop"="department_store"];
);
out center tags 300;`;

    const mirrors = [
      'https://overpass-api.de/api/interpreter',
      'https://overpass.private.coffee/api/interpreter',
      'https://overpass.kumi.systems/api/interpreter'
    ];

    const data = await this.hedgedRequest(mirrors, () => ({
      init: {
        method: 'POST',
        // form-urlencoded は CORS の単純リクエストなのでプリフライト不要
        body: new URLSearchParams({ data: query })
      }
    }));

    return this.elementsToPlaces(data.elements, lat, lon, radius);
  },

  /**
   * 方式2: OpenStreetMap Core API v0.6 (/api/0.6/map.json)。Overpass全滅時の代替
   * 都市部ではノード数上限(50,000)で HTTP 400 になるため、呼び出し側で範囲を縮めて再試行する
   */
  async fetchFromOsmCore(lat, lon, radius) {
    const { dLat, dLon } = this.radiusToDeltas(lat, radius);
    const bbox = [
      (lon - dLon).toFixed(6), (lat - dLat).toFixed(6),
      (lon + dLon).toFixed(6), (lat + dLat).toFixed(6)
    ].join(',');
    const data = await this.fetchJsonWithTimeout(
      `https://api.openstreetmap.org/api/0.6/map.json?bbox=${bbox}`, {}, 10000
    );
    const elements = (data && Array.isArray(data.elements)) ? data.elements : [];

    // way の中心は構成ノードの平均で求める
    const nodeCoords = new Map();
    for (const el of elements) {
      if (el.type === 'node' && typeof el.lat === 'number' && typeof el.lon === 'number') {
        nodeCoords.set(el.id, { lat: el.lat, lon: el.lon });
      }
    }
    for (const el of elements) {
      if (el.type === 'way' && Array.isArray(el.nodes) && el.nodes.length > 0) {
        let sLat = 0, sLon = 0, n = 0;
        for (const nid of el.nodes) {
          const c = nodeCoords.get(nid);
          if (c) { sLat += c.lat; sLon += c.lon; n++; }
        }
        if (n > 0) el.center = { lat: sLat / n, lon: sLon / n };
      }
    }
    return this.elementsToPlaces(elements, lat, lon, radius);
  },

  /**
   * 方式2: Photon OSM検索API (Overpass/OSMコアで0件または規制時の高速フォールバック)
   */
  async fetchFromPhoton(lat, lon, radius) {
    const queries = [
      { q: '図書館', type: '図書館' },
      { q: '公民館', type: '公民館・地域施設' },
      { q: 'コミュニティセンター', type: 'コミュニティセンター' },
      { q: '区役所', type: '市役所・区役所等' },
      { q: 'カフェ', type: 'カフェ・飲食店' }
    ];

    const results = await Promise.allSettled(
      queries.map(async item => {
        const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(item.q)}&lat=${lat}&lon=${lon}&limit=15&location_bias_scale=0.1`;
        const data = await this.fetchJsonWithTimeout(url, {}, 7000);
        const features = (data && Array.isArray(data.features)) ? data.features : [];
        return features.map(f => ({ feature: f, defaultType: item.type }));
      })
    );

    const seenIds = new Set();
    const places = [];
    let anySuccess = false;

    for (const res of results) {
      if (res.status !== 'fulfilled') continue;
      anySuccess = true;
      for (const { feature, defaultType } of res.value) {
        const props = feature.properties || {};
        const coords = feature.geometry && feature.geometry.coordinates;
        if (!props.name || !Array.isArray(coords) || coords.length < 2) continue;

        const pLon = coords[0];
        const pLat = coords[1];
        const dist = calculateDistance(lat, lon, pLat, pLon);
        if (dist > radius) continue;

        const uid = `photon_${props.osm_type || 'N'}_${props.osm_id || `${pLat.toFixed(5)}_${pLon.toFixed(5)}`}`;
        if (seenIds.has(uid)) continue;
        seenIds.add(uid);

        const address = this.buildPhotonAddress(props);

        places.push({
          id: uid,
          name: props.name,
          facilityType: defaultType,
          coolingShelter: null,
          designatedAuthority: null,
          latitude: pLat,
          longitude: pLon,
          address,
          addressSource: address ? 'photon' : null,
          openingHours: null,
          capacity: null,
          airConditioner: null,
          seat: null,
          toilet: null,
          indoor: null,
          waterDispenser: null,
          crowdLevel: null,
          distance: dist,
          lastUpdated: 'OpenStreetMap / Photon (実データ)',
          description: null
        });
      }
    }

    if (!anySuccess) {
      throw new Error('施設検索APIへ接続できませんでした');
    }
    return places;
  },

  /**
   * 公式の指定暑熱避難施設データ (data/shelters.json) を読み込む。無ければ空として扱う
   * 形式は README の「公式データの追加」を参照
   */
  async loadOfficialShelters() {
    if (this.officialShelters !== null) return this.officialShelters;
    try {
      const data = await this.fetchJsonWithTimeout('data/shelters.json?v=' + Date.now(), {}, 6000);
      const list = Array.isArray(data && data.shelters) ? data.shelters : [];
      this.officialShelters = list.filter(
        s => s && s.name && typeof s.latitude === 'number' && typeof s.longitude === 'number'
      );
      this.officialDataInfo = { updated: data.updated || null, source: data.source || null };
    } catch (e) {
      this.officialShelters = [];
      this.officialDataInfo = null;
    }
    return this.officialShelters;
  },

  /**
   * 公式データを検索結果へ反映。同じ施設がOSMにもあれば公式の情報で上書きし、無ければ追加
   */
  mergeOfficialShelters(collected, lat, lon, radius) {
    const norm = (t) => String(t || '').replace(/[\s　]/g, '');
    for (const o of (this.officialShelters || [])) {
      const dist = calculateDistance(lat, lon, o.latitude, o.longitude);
      if (dist > radius) continue;

      const official = {
        coolingShelter: true,
        designatedAuthority: o.municipality ? `${o.municipality} 指定暑熱避難施設` : '指定暑熱避難施設',
        facilityType: '指定暑熱避難施設',
        address: o.address || null,
        addressSource: o.address ? 'official' : null,
        openingHours: o.openingHours || null,
        openingHoursText: o.hoursText || null,
        capacity: typeof o.capacity === 'number' && o.capacity > 0 ? o.capacity : null,
        lastUpdated: `公式データ${this.officialDataInfo && this.officialDataInfo.updated ? ' (' + this.officialDataInfo.updated + ')' : ''}`
      };

      const twin = collected.find(p =>
        calculateDistance(p.latitude, p.longitude, o.latitude, o.longitude) < 100 &&
        (norm(p.name).includes(norm(o.name)) || norm(o.name).includes(norm(p.name)))
      );

      if (twin) {
        Object.assign(twin, official, {
          openingHours: official.openingHours || twin.openingHours,
          capacity: official.capacity !== null ? official.capacity : twin.capacity,
          address: official.address || twin.address
        });
      } else {
        collected.push({
          id: `official_${norm(o.name)}_${o.latitude.toFixed(5)}_${o.longitude.toFixed(5)}`,
          name: o.name,
          latitude: o.latitude,
          longitude: o.longitude,
          airConditioner: true, // 指定の要件に冷房設備が含まれる
          seat: null, toilet: null, indoor: null, waterDispenser: null, crowdLevel: null,
          distance: dist,
          description: o.note || null,
          ...official
        });
      }
    }
  },

  /**
   * 現在地の緯度経度から周辺の施設をリアルタイム取得
   */
  async fetchPlacesByLocation(lat, lon, radius = 2000) {
    this.isLoading = true;
    this.fetchStatus = 'loading';
    this.fetchError = null;
    this.lastSearchRadius = radius;

    let collected = [];
    let sourceSucceeded = false;
    let lastError = null;
    const failures = [];
    const describe = (e) => (e && e.name === 'AbortError') ? 'タイムアウト' : (e && e.message) || '不明なエラー';

    // 1. Overpass API (複数ミラー)
    try {
      collected = await this.fetchFromOverpass(lat, lon, radius);
      sourceSucceeded = true;
    } catch (err) {
      lastError = err;
      failures.push('Overpass: ' + describe(err));
      console.warn('Overpass取得失敗:', err.message);
    }

    // 2. Overpass全滅時は OSM Core API (400=過密エリアは範囲を縮めて再試行)
    if (!sourceSucceeded) {
      for (const r of [Math.min(radius, 1500), 800]) {
        try {
          collected = await this.fetchFromOsmCore(lat, lon, r);
          sourceSucceeded = true;
          lastError = null;
          break;
        } catch (err) {
          lastError = err;
          failures.push('OSM本体: ' + describe(err));
          if (err.status !== 400) break;
        }
      }
    }

    // 3. 取得失敗または0件のときは Photon で補完 (実在施設のみ)
    if (!sourceSucceeded || collected.length === 0) {
      try {
        const photonPlaces = await this.fetchFromPhoton(lat, lon, radius);
        const existingKeys = new Set(collected.map(p => `${p.name}_${p.latitude.toFixed(4)}`));
        for (const pp of photonPlaces) {
          const key = `${pp.name}_${pp.latitude.toFixed(4)}`;
          if (!existingKeys.has(key)) {
            collected.push(pp);
            existingKeys.add(key);
          }
        }
        sourceSucceeded = true;
        lastError = null;
      } catch (photonErr) {
        failures.push('Photon: ' + describe(photonErr));
        if (!lastError) lastError = photonErr;
      }
    }

    // 公式データがあれば反映 (OSM側が全滅でも公式データだけで表示できる)
    try {
      await this.loadOfficialShelters();
      this.mergeOfficialShelters(collected, lat, lon, radius);
    } catch (e) {
      console.warn('公式データの反映に失敗:', e.message);
    }

    if (!sourceSucceeded && lastError && collected.length === 0) {
      console.warn('周辺施設検索失敗:', lastError.message);
      this.places = [];
      this.fetchStatus = 'error';
      this.fetchError = '施設データを取得できませんでした [' + failures.join(' / ') + ']。通信状況をご確認のうえ再試行してください。';
      this.isLoading = false;
      return this.places;
    }

    // 指定半径以内でフィルタ・距離昇順ソート
    collected = collected.filter(p => p.distance <= radius);

    if (collected.length === 0) {
      this.places = [];
      this.fetchStatus = 'empty';
      this.fetchError = null;
      this.isLoading = false;
      return this.places;
    }

    collected.sort((a, b) => a.distance - b.distance);
    this.places = collected.slice(0, 30);
    this.fetchStatus = 'success';
    this.fetchError = null;
    this.isLoading = false;
    return this.places;
  },

  /**
   * リアルタイム気象データを取得
   */
  async fetchLiveWeather(lat, lon) {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,relative_humidity_2m,weather_code&daily=temperature_2m_max&timezone=auto`;

    try {
      const data = await this.fetchJsonWithTimeout(url, {}, 8000);
      if (!data || !data.current || typeof data.current.temperature_2m !== 'number') {
        throw new Error('気象データの形式が不正です');
      }

      const currentTemp = Math.round(data.current.temperature_2m);
      const hasHumidity = typeof data.current.relative_humidity_2m === 'number';
      const humidity = hasHumidity ? Math.round(data.current.relative_humidity_2m) : null;
      const hasMaxTemp = data.daily && Array.isArray(data.daily.temperature_2m_max) && typeof data.daily.temperature_2m_max[0] === 'number';
      const maxTemp = hasMaxTemp ? Math.round(data.daily.temperature_2m_max[0]) : null;

      const estWbgt = humidity !== null
        ? Math.round(0.735 * currentTemp + 0.0374 * humidity + (0.00292 * currentTemp * humidity) - 4)
        : null;

      let heatStrokeAlert = '快適 / 低リスク';
      let message = '現在は過ごしやすい気温です。外出時は周囲の休憩施設の位置を確認しておきましょう。';
      let recommendedEnv = '快適 (休憩)';

      if (currentTemp >= 35 || (estWbgt !== null && estWbgt >= 31)) {
        heatStrokeAlert = '危険（原則運動中止）';
        message = '極めて危険な猛暑です。今すぐ最寄りの冷房施設へ避難してください。';
        recommendedEnv = '強冷房';
      } else if (currentTemp >= 31 || (estWbgt !== null && estWbgt >= 28)) {
        heatStrokeAlert = '厳重警戒（外出要注意）';
        message = '「まだ大丈夫」と我慢せず、すぐ近くの涼しい施設で体温を下げましょう。';
        recommendedEnv = '強冷房';
      } else if (currentTemp >= 28 || (estWbgt !== null && estWbgt >= 25)) {
        heatStrokeAlert = '警戒（熱中症リスク）';
        message = '喉が渇く前に、近くの休憩スポットで定期的に体を冷やしましょう。';
        recommendedEnv = '冷房完備';
      } else if (currentTemp >= 24 || (estWbgt !== null && estWbgt >= 21)) {
        heatStrokeAlert = '注意（水分補給）';
        message = '活動時はこまめに水分・塩分を補給し、適度に休憩してください。';
        recommendedEnv = '微冷房・送風';
      } else if (currentTemp >= 19) {
        heatStrokeAlert = '快適 / 低リスク';
        message = '過ごしやすい気候です。もしもの暑さに備えて周辺の避難場所を確認しておきましょう。';
        recommendedEnv = '常温・休憩';
      } else {
        heatStrokeAlert = '快適 / 低リスク';
        message = '現在は涼しく過ごしやすい気温です。散歩や移動に適したコンディションです。';
        recommendedEnv = '快適 (休憩)';
      }

      this.weather = {
        isError: false,
        isLive: true,
        currentTemp,
        maxTemp,
        humidity,
        heatStrokeAlert,
        wbgt: estWbgt,
        wbgtIsEstimate: true,
        wbgtNote: '※環境省公式WBGTではなく、気温・湿度からの独自簡易推計値です',
        message,
        recommendedEnv,
        lastUpdated: 'Open-Meteo (リアルタイム)'
      };
      return this.weather;
    } catch (err) {
      console.warn('リアルタイム気象API取得失敗:', err.message);
      this.weather = {
        isError: true,
        isLive: false,
        currentTemp: null,
        maxTemp: null,
        humidity: null,
        heatStrokeAlert: '気象情報 取得失敗',
        wbgt: null,
        wbgtIsEstimate: false,
        wbgtNote: 'リアルタイム気象情報の取得に失敗しました',
        message: `気象データの取得に失敗しました (${err.name === 'AbortError' ? 'タイムアウト' : err.message})。通信環境をご確認のうえ再試行してください。`,
        recommendedEnv: '不明',
        errorDetail: err.message,
        lastUpdated: '取得失敗'
      };
      return this.weather;
    }
  },

  getPlaceById(id) {
    return this.places.find(p => String(p.id) === String(id)) || null;
  },

  getEvaluatedPlaces(currentLocation, sortBy = 'recommend') {
    if (!currentLocation || this.places.length === 0) return [];

    const list = this.places.map(place => {
      const evalData = calculateRecommendationScore(place, currentLocation);
      const reports = this.getReportsForPlace(place.id);
      let effectiveCrowd = null;

      if (reports.length > 0) {
        const latestType = reports[0].type;
        if (latestType === 'full') effectiveCrowd = 'high';
        else if (latestType === 'crowded') effectiveCrowd = 'medium';
        else if (latestType === 'seated') effectiveCrowd = 'low';
      }

      return {
        ...place,
        crowdLevel: effectiveCrowd,
        isOpenNow: OpeningHours.isOpenNow(place.openingHours),
        evaluation: evalData,
        recentReport: reports.length > 0 ? reports[0] : null
      };
    });

    // 営業時間外(確認できたもの)は常に後ろへ。営業中・不明は従来の並び順
    const closedRank = (p) => (p.isOpenNow === false ? 1 : 0);

    if (sortBy === 'distance') {
      list.sort((a, b) => closedRank(a) - closedRank(b) || a.evaluation.distance - b.evaluation.distance);
    } else {
      list.sort((a, b) => {
        if (closedRank(a) !== closedRank(b)) return closedRank(a) - closedRank(b);
        if (b.evaluation.score !== a.evaluation.score) {
          return b.evaluation.score - a.evaluation.score;
        }
        return a.evaluation.distance - b.evaluation.distance;
      });
    }

    return list;
  },

  getTopRecommendedPlace(currentLocation) {
    const list = this.getEvaluatedPlaces(currentLocation, 'recommend');
    return list.length > 0 ? list[0] : null;
  },

  REPORT_TTL_MS: 3 * 60 * 60 * 1000, // 混雑報告は3時間で失効

  formatReportAge(timestamp) {
    const min = Math.floor((Date.now() - timestamp) / 60000);
    if (min < 1) return 'たった今';
    if (min < 60) return `${min}分前`;
    return `${Math.floor(min / 60)}時間前`;
  },

  getReportsForPlace(placeId) {
    try {
      const allReports = JSON.parse(localStorage.getItem(this.LOCAL_STORAGE_REPORTS_KEY) || '{}');
      const now = Date.now();
      return (allReports[placeId] || [])
        .filter(r => typeof r.timestamp === 'number' && now - r.timestamp < this.REPORT_TTL_MS)
        .map(r => ({ ...r, timeFormatted: this.formatReportAge(r.timestamp) }));
    } catch (e) {
      return [];
    }
  },

  addReport(placeId, reportType, note = '') {
    const typeLabels = {
      'seated': '座れた (空きあり)',
      'cool': '冷房が効いていた',
      'crowded': '適度に利用中',
      'full': '満席だった'
    };

    const newReport = {
      type: reportType,
      label: typeLabels[reportType] || reportType,
      note,
      timestamp: Date.now(),
      timeFormatted: 'たった今'
    };

    try {
      const allReports = JSON.parse(localStorage.getItem(this.LOCAL_STORAGE_REPORTS_KEY) || '{}');
      if (!allReports[placeId]) allReports[placeId] = [];
      allReports[placeId].unshift(newReport);
      if (allReports[placeId].length > 5) allReports[placeId] = allReports[placeId].slice(0, 5);
      localStorage.setItem(this.LOCAL_STORAGE_REPORTS_KEY, JSON.stringify(allReports));
      return newReport;
    } catch (e) {
      return newReport;
    }
  }
};
