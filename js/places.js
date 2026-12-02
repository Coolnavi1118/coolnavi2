/**
 * places.js - 現在地連動リアルタイムオープンデータ検索
 *
 * - 実在しない施設の自動生成は一切行いません
 * - 取得できた実際のOSMタグ情報のみを使用し、未記載項目は null (不明) として扱います
 * - 気象取得失敗時は推計値を現在気温として偽装表示せず、明確にエラー状態を返します
 */

const PlacesManager = {
  places: [],
  weather: null,
  isLoading: false,
  fetchStatus: 'idle', // 'idle' | 'loading' | 'success' | 'empty' | 'error'
  fetchError: null,
  lastSearchRadius: 2000,
  LOCAL_STORAGE_REPORTS_KEY: 'coolnavi_user_reports',

  /**
   * OSMタグから厳密に真偽値(または不明=null)を判定
   */
  parseBooleanTag(val) {
    if (val === 'yes' || val === 'true' || val === true) return true;
    if (val === 'no' || val === 'false' || val === false) return false;
    return null;
  },

  /**
   * OSMタグから日本語住所を組み立て（情報がない場合は null）
   */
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
    // 末尾がハイフンで終わっていたら除去
    if (joined.endsWith('-')) joined = joined.slice(0, -1);
    return joined.trim() || null;
  },

  /**
   * Nominatim 逆ジオコーディングで施設座標から住所を補完 (詳細表示時などにオンデマンド実行)
   */
  async resolveAddress(place) {
    if (!place || place.address || place._addressLookupAttempted) {
      return place ? place.address : null;
    }

    place._addressLookupAttempted = true;
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${place.latitude}&lon=${place.longitude}&zoom=18&addressdetails=1&accept-language=ja`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);

    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { 'Accept': 'application/json' }
      });
      clearTimeout(timeoutId);
      if (!res.ok) return null;

      const data = await res.json();
      if (data && data.address) {
        const a = data.address;
        const composed = [
          a.province || a.state,
          a.city || a.town || a.village,
          a.city_district || a.ward || a.suburb,
          a.quarter || a.neighbourhood,
          a.road,
          a.house_number
        ].filter(Boolean).join('');

        if (composed) {
          place.address = composed;
          place.addressSource = 'reverse_geocode';
          return place.address;
        }
      }
      if (data && data.display_name) {
        place.address = data.display_name;
        place.addressSource = 'reverse_geocode';
        return place.address;
      }
      return null;
    } catch (e) {
      clearTimeout(timeoutId);
      return null;
    }
  },

  /**
   * 現在地の緯度経度から周辺の避難所・公共施設をリアルタイム取得
   */
  async fetchPlacesByLocation(lat, lon, radius = 2000) {
    this.isLoading = true;
    this.fetchStatus = 'loading';
    this.fetchError = null;
    this.lastSearchRadius = radius;

    const overpassQuery = `
      [out:json][timeout:10];
      (
        node["emergency"="designated_cooling_shelter"](around:${radius},${lat},${lon});
        node["emergency"="shelter"](around:${radius},${lat},${lon});
        node["cooling_shelter"="yes"](around:${radius},${lat},${lon});
        node["amenity"="library"](around:${radius},${lat},${lon});
        node["amenity"="community_centre"](around:${radius},${lat},${lon});
        node["amenity"="townhall"](around:${radius},${lat},${lon});
        node["amenity"="cafe"](around:${radius},${lat},${lon});
        way["emergency"="designated_cooling_shelter"](around:${radius},${lat},${lon});
        way["amenity"="library"](around:${radius},${lat},${lon});
        way["amenity"="community_centre"](around:${radius},${lat},${lon});
        way["amenity"="townhall"](around:${radius},${lat},${lon});
      );
      out center 25;
    `;

    const url = `https://overpass-api.de/api/interpreter?data=${encodeURIComponent(overpassQuery)}`;

    // Safari 互換性を保証する AbortController
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000);

    try {
      const response = await fetch(url, { signal: controller.signal });
      clearTimeout(timeoutId);

      if (!response.ok) {
        throw new Error(`Overpass API 応答エラー (HTTP ${response.status})`);
      }

      const data = await response.json();
      const elements = (data && Array.isArray(data.elements)) ? data.elements : [];

      const realPlaces = elements
        .filter(el => {
          const tags = el.tags || {};
          const rawName = (tags['name:ja'] || tags.name || tags['name:en'] || '').trim();
          const pLat = el.lat || (el.center && el.center.lat);
          const pLon = el.lon || (el.center && el.center.lon);
          return Boolean(rawName && pLat && pLon);
        })
        .map((el, index) => {
          const tags = el.tags || {};
          const name = (tags['name:ja'] || tags.name || tags['name:en']).trim();
          const amenity = tags.amenity || '';
          const emergency = tags.emergency || '';

          const pLat = el.lat || (el.center && el.center.lat);
          const pLon = el.lon || (el.center && el.center.lon);

          const isDesignatedCooling = emergency === 'designated_cooling_shelter' || tags.cooling_shelter === 'yes';
          const isShelter = isDesignatedCooling || emergency === 'shelter';
          const isLibrary = amenity === 'library';
          const isCommunity = amenity === 'community_centre';
          const isTownhall = amenity === 'townhall';
          const isCafe = amenity === 'cafe';

          const facilityType = isDesignatedCooling
            ? '指定暑熱避難施設'
            : emergency === 'shelter'
            ? '避難施設'
            : isLibrary
            ? '図書館'
            : isCommunity
            ? 'コミュニティセンター'
            : isTownhall
            ? '市役所・区役所等'
            : isCafe
            ? 'カフェ・飲食店'
            : '公共施設';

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

          const dist = calculateDistance(lat, lon, pLat, pLon);

          return {
            id: `real_${el.type || 'node'}_${el.id || index}`,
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
            crowdLevel: null, // 実ユーザー報告がある場合のみ getEvaluatedPlaces で設定
            distance: dist,
            lastUpdated: 'OpenStreetMap (実データ)',
            description: tags.description || null
          };
        });

      if (realPlaces.length === 0) {
        this.places = [];
        this.fetchStatus = 'empty';
        this.fetchError = null;
        this.isLoading = false;
        return this.places;
      }

      realPlaces.sort((a, b) => a.distance - b.distance);
      this.places = realPlaces;
      this.fetchStatus = 'success';
      this.fetchError = null;
      this.isLoading = false;
      return this.places;
    } catch (err) {
      clearTimeout(timeoutId);
      console.warn('周辺施設検索失敗:', err.message);
      this.places = [];
      this.fetchStatus = 'error';
      this.fetchError = err.name === 'AbortError'
        ? '施設検索がタイムアウトしました'
        : err.message;
      this.isLoading = false;
      return this.places;
    }
  },

  /**
   * リアルタイム気象データを取得
   * 失敗時は推計値で穴埋めせず、明確にエラー状態を返す
   */
  async fetchLiveWeather(lat, lon) {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,relative_humidity_2m,weather_code&daily=temperature_2m_max&timezone=auto`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);

    try {
      const response = await fetch(url, { signal: controller.signal });
      clearTimeout(timeoutId);

      if (!response.ok) throw new Error(`気象API応答エラー (HTTP ${response.status})`);

      const data = await response.json();
      if (!data || !data.current || typeof data.current.temperature_2m !== 'number') {
        throw new Error('気象データの形式が不正です');
      }

      const currentTemp = Math.round(data.current.temperature_2m);
      const hasHumidity = typeof data.current.relative_humidity_2m === 'number';
      const humidity = hasHumidity ? Math.round(data.current.relative_humidity_2m) : null;
      const hasMaxTemp = data.daily && Array.isArray(data.daily.temperature_2m_max) && typeof data.daily.temperature_2m_max[0] === 'number';
      const maxTemp = hasMaxTemp ? Math.round(data.daily.temperature_2m_max[0]) : null;

      // 気温と湿度から簡易計算する参考WBGT（環境省公式WBGTではないため明示する）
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
      clearTimeout(timeoutId);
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
      let effectiveCrowd = null; // 報告がなければ「不明」

      if (reports.length > 0) {
        const latestType = reports[0].type;
        if (latestType === 'full') effectiveCrowd = 'high';
        else if (latestType === 'crowded') effectiveCrowd = 'medium';
        else if (latestType === 'seated') effectiveCrowd = 'low';
      }

      return {
        ...place,
        crowdLevel: effectiveCrowd,
        evaluation: evalData,
        recentReport: reports.length > 0 ? reports[0] : null
      };
    });

    if (sortBy === 'distance') {
      list.sort((a, b) => a.evaluation.distance - b.evaluation.distance);
    } else {
      list.sort((a, b) => {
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

  getReportsForPlace(placeId) {
    try {
      const allReports = JSON.parse(localStorage.getItem(this.LOCAL_STORAGE_REPORTS_KEY) || '{}');
      return allReports[placeId] || [];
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
