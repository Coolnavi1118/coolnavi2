/**
 * routing.js - OSRM 歩行者道路ルーティング・進捗追跡・逸脱検知
 */

const RoutingManager = {
  currentRoute: null,
  activeStepIndex: 0,
  lastMatchedCoordIndex: 0,

  /**
   * 2地点間の歩行者ルートをOSRMオープンAPIから取得
   */
  async getWalkingRoute(startLat, startLon, endLat, endLon) {
    const url = `https://routing.openstreetmap.de/routed-foot/route/v1/foot/${startLon},${startLat};${endLon},${endLat}?overview=full&geometries=geojson&steps=true`;

    // Safari 互換性を完全保証する AbortController (7秒タイムアウト)
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 7000);

    try {
      const response = await fetch(url, { signal: controller.signal });
      clearTimeout(timeoutId);

      if (!response.ok) {
        throw new Error(`ルート検索APIエラー (HTTP ${response.status})`);
      }
      const data = await response.json();

      if (!data.routes || data.routes.length === 0) {
        throw new Error('有効な歩行者ルートが見つかりませんでした');
      }

      const routeData = data.routes[0];
      const coordinates = routeData.geometry.coordinates.map(coord => [coord[1], coord[0]]); // [lat, lon]
      const rawSteps = (routeData.legs && routeData.legs[0] && routeData.legs[0].steps) || [];

      const steps = this.parseSteps(rawSteps, coordinates, endLat, endLon);

      this.currentRoute = {
        distance: Math.round(routeData.distance),
        duration: routeData.duration,
        walkingMinutes: Math.max(1, Math.ceil(routeData.distance / 80)),
        coordinates,
        steps,
        isRoadNetwork: true,
        routeError: null
      };
      this.activeStepIndex = steps.length > 1 ? 1 : 0;
      this.lastMatchedCoordIndex = 0;

      return this.currentRoute;
    } catch (err) {
      clearTimeout(timeoutId);
      const errMsg = err.name === 'AbortError'
        ? '歩行者ルートの検索がタイムアウトしました'
        : err.message;
      console.warn('OSRM歩行者ルーティング失敗:', errMsg);
      return this.generateFallbackRoute(startLat, startLon, endLat, endLon, errMsg);
    }
  },

  /**
   * OSRMステップを日本語ナビゲーション形式にパースし、ルートポリライン頂点と紐付け
   */
  parseSteps(rawSteps, coordinates, targetLat, targetLon) {
    if (!rawSteps || rawSteps.length === 0) {
      return [{
        stepIndex: 0,
        instruction: '目的地へ向かって進んでください',
        type: 'arrive',
        modifier: 'straight',
        actionIcon: '↑',
        distance: 0,
        formattedDistance: '0m',
        streetName: '目的地方向',
        location: [targetLat, targetLon],
        coordIndex: Math.max(0, coordinates.length - 1)
      }];
    }

    let searchFromIdx = 0;
    return rawSteps.map((step, idx) => {
      const maneuver = step.maneuver || {};
      const type = maneuver.type || 'turn';
      const modifier = maneuver.modifier || 'straight';
      const streetName = step.name ? step.name : (idx === rawSteps.length - 1 ? '目的地' : '道なり');
      const distance = Math.round(step.distance || 0);
      const loc = maneuver.location ? [maneuver.location[1], maneuver.location[0]] : [targetLat, targetLon];

      // このステップ地点に最も近いポリライン頂点インデックスを検索
      let bestCoordIdx = searchFromIdx;
      let bestDist = Infinity;
      for (let i = searchFromIdx; i < coordinates.length; i++) {
        const d = calculateDistance(loc[0], loc[1], coordinates[i][0], coordinates[i][1]);
        if (d < bestDist) {
          bestDist = d;
          bestCoordIdx = i;
        }
        if (d < 5) break;
      }
      searchFromIdx = bestCoordIdx;

      let actionIcon = '↑';
      let instruction = '';

      if (type === 'arrive') {
        actionIcon = '🏁';
        instruction = '目的地に到着します';
      } else if (type === 'depart') {
        actionIcon = '🚶';
        instruction = `${streetName}を出発します`;
      } else if (modifier.includes('right')) {
        actionIcon = modifier.includes('slight') ? '↗' : '↱';
        instruction = `${streetName}を右折`;
      } else if (modifier.includes('left')) {
        actionIcon = modifier.includes('slight') ? '↖' : '↰';
        instruction = `${streetName}を左折`;
      } else if (modifier === 'uturn') {
        actionIcon = '↷';
        instruction = 'Uターン';
      } else {
        actionIcon = '↑';
        instruction = `${streetName}を直進`;
      }

      return {
        stepIndex: idx,
        instruction,
        type,
        modifier,
        actionIcon,
        distance,
        formattedDistance: formatDistance(distance),
        streetName,
        location: loc,
        coordIndex: bestCoordIdx
      };
    });
  },

  /**
   * 現在地からルートポリラインまでの最短距離と最近傍インデックスを算出
   */
  getDistanceToRoute(lat, lon) {
    if (!this.currentRoute || !this.currentRoute.coordinates || this.currentRoute.coordinates.length < 2) {
      return { distanceMeters: 0, closestCoordIndex: 0 };
    }

    const coords = this.currentRoute.coordinates;
    let minDist = Infinity;
    let closestSegIdx = 0;

    for (let i = 0; i < coords.length - 1; i++) {
      const d = pointToSegmentDistance(
        lat,
        lon,
        coords[i][0],
        coords[i][1],
        coords[i + 1][0],
        coords[i + 1][1]
      );
      if (d < minDist) {
        minDist = d;
        closestSegIdx = i;
      }
    }

    const dStart = calculateDistance(lat, lon, coords[closestSegIdx][0], coords[closestSegIdx][1]);
    const dEnd = calculateDistance(lat, lon, coords[closestSegIdx + 1][0], coords[closestSegIdx + 1][1]);
    const closestCoordIndex = dEnd < dStart ? closestSegIdx + 1 : closestSegIdx;

    return {
      distanceMeters: minDist,
      closestSegmentIndex: closestSegIdx,
      closestCoordIndex
    };
  },

  /**
   * ルートポリライン上の残り実歩行距離を算出
   */
  getRemainingRouteDistance(lat, lon, routeMatch) {
    if (!this.currentRoute || !this.currentRoute.coordinates || this.currentRoute.coordinates.length < 2) {
      return null;
    }

    const coords = this.currentRoute.coordinates;
    const match = routeMatch || this.getDistanceToRoute(lat, lon);
    const nextIdx = Math.min(coords.length - 1, (match.closestSegmentIndex || 0) + 1);

    let remaining = calculateDistance(lat, lon, coords[nextIdx][0], coords[nextIdx][1]);
    for (let i = nextIdx; i < coords.length - 1; i++) {
      remaining += calculateDistance(coords[i][0], coords[i][1], coords[i + 1][0], coords[i + 1][1]);
    }
    return Math.round(remaining);
  },

  /**
   * 現在地に基づいて次の案内ステップ（Next Waypoint）と残り距離を更新
   */
  updateCurrentStep(currentLocation) {
    if (!this.currentRoute || !this.currentRoute.steps || this.currentRoute.steps.length === 0) {
      return null;
    }

    const steps = this.currentRoute.steps;
    const accuracy = currentLocation.accuracy || 18;
    const reachThreshold = Math.max(18, Math.min(35, accuracy));

    if (this.activeStepIndex === 0 && steps.length > 1) {
      this.activeStepIndex = 1;
    }

    const routeMatch = this.getDistanceToRoute(currentLocation.latitude, currentLocation.longitude);
    if (routeMatch.closestCoordIndex > this.lastMatchedCoordIndex) {
      this.lastMatchedCoordIndex = routeMatch.closestCoordIndex;
    }

    let targetStep = steps[this.activeStepIndex];
    if (!targetStep) return null;

    let distToStep = calculateDistance(
      currentLocation.latitude,
      currentLocation.longitude,
      targetStep.location[0],
      targetStep.location[1]
    );

    // ウェイポイント到達、またはポリライン進捗が既にこのステップを明確に通過した場合に次ステップへ移行
    while (this.activeStepIndex < steps.length - 1) {
      const passedAlongRoute =
        typeof targetStep.coordIndex === 'number' &&
        routeMatch.distanceMeters <= Math.max(25, accuracy + 10) &&
        routeMatch.closestCoordIndex > targetStep.coordIndex + 1;

      if (distToStep <= reachThreshold || passedAlongRoute) {
        this.activeStepIndex++;
        targetStep = steps[this.activeStepIndex];
        distToStep = calculateDistance(
          currentLocation.latitude,
          currentLocation.longitude,
          targetStep.location[0],
          targetStep.location[1]
        );
      } else {
        break;
      }
    }

    const remainingRouteDistance = this.getRemainingRouteDistance(
      currentLocation.latitude,
      currentLocation.longitude,
      routeMatch
    );

    return {
      stepIndex: this.activeStepIndex,
      totalSteps: steps.length,
      currentStep: targetStep,
      distanceToNextStep: Math.round(distToStep),
      formattedDistanceToNextStep: formatDistance(distToStep),
      remainingRouteDistance,
      distanceFromRoute: Math.round(routeMatch.distanceMeters),
      totalRouteDistance: this.currentRoute.distance,
      walkingMinutes: Math.max(1, Math.ceil((remainingRouteDistance || this.currentRoute.distance) / 80)),
      isArrival: this.activeStepIndex >= steps.length - 1
    };
  },

  /**
   * API利用不能時の直線フォールバックルート生成 (エラー情報を保持)
   */
  generateFallbackRoute(startLat, startLon, endLat, endLon, errorMessage = 'ルート取得失敗') {
    const dist = Math.round(calculateDistance(startLat, startLon, endLat, endLon));
    this.currentRoute = {
      distance: dist,
      duration: dist / 1.33,
      walkingMinutes: Math.max(1, Math.ceil(dist / 80)),
      coordinates: [
        [startLat, startLon],
        [endLat, endLon]
      ],
      steps: [
        {
          stepIndex: 0,
          instruction: '目的地方向へ進んでください',
          type: 'depart',
          modifier: 'straight',
          actionIcon: '↑',
          distance: dist,
          formattedDistance: formatDistance(dist),
          streetName: '直線方向',
          location: [endLat, endLon],
          coordIndex: 0
        },
        {
          stepIndex: 1,
          instruction: '目的地に到着します',
          type: 'arrive',
          modifier: 'straight',
          actionIcon: '🏁',
          distance: 0,
          formattedDistance: '0m',
          streetName: '目的地',
          location: [endLat, endLon],
          coordIndex: 1
        }
      ],
      isRoadNetwork: false,
      routeError: errorMessage
    };
    this.activeStepIndex = 1;
    this.lastMatchedCoordIndex = 0;
    return this.currentRoute;
  }
};
