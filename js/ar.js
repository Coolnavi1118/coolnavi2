/**
 * ar.js - ARナビゲーション制御 (磁気偏角補正・方位許可検知・路面アンカー・ルート逸脱検知・到着判定)
 */

const SoundFX = {
  ctx: null,

  init() {
    if (!this.ctx && (window.AudioContext || window.webkitAudioContext)) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx();
    }
  },

  playChime(freq = 880, type = 'sine', duration = 0.25) {
    try {
      this.init();
      if (!this.ctx) return;
      if (this.ctx.state === 'suspended') this.ctx.resume();

      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();

      osc.type = type;
      osc.frequency.setValueAtTime(freq, this.ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(freq * 1.5, this.ctx.currentTime + duration);

      gain.gain.setValueAtTime(0.12, this.ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + duration);

      osc.connect(gain);
      gain.connect(this.ctx.destination);

      osc.start();
      osc.stop(this.ctx.currentTime + duration);
    } catch (e) {}
  },

  playLockOn() {
    this.playChime(1046.5, 'sine', 0.15);
  },

  playArrival() {
    this.playChime(783.99, 'sine', 0.2);
    setTimeout(() => this.playChime(1046.5, 'sine', 0.35), 180);
  }
};

const ARManager = {
  videoElement: null,
  stream: null,
  isCameraActive: false,
  isOrientationActive: false,
  orientationStatus: 'idle', // 'idle' | 'granted' | 'denied' | 'unsupported' | 'no_signal'
  orientationPermissionGranted: false,
  hasReceivedOrientationEvent: false,
  orientationCheckTimer: null,

  currentDestination: null,
  currentLocation: null,
  currentRoute: null,
  navMode: 'road',

  deviceHeading: 0,       // 真北補正済み方位 (0-360)
  rawMagneticHeading: 0,  // 補正前の磁気方位
  magneticDeclination: 0, // 磁気偏角 (度)
  compassAccuracy: null,  // iOS webkitCompassAccuracy (負値や35超は精度低)
  devicePitch: 60,
  deviceRoll: 0,

  wasStraight: false,
  hasArrived: false,
  isOffRoute: false,
  isRerouting: false,
  lastRerouteTime: 0,
  offRouteDistance: 0,

  onUpdateCallback: null,
  onOffRouteCallback: null,

  init(videoEl, onUpdate = null, onOffRoute = null) {
    this.videoElement = videoEl;
    this.onUpdateCallback = onUpdate;
    this.onOffRouteCallback = onOffRoute;
  },

  setNavigation(destination, currentLocation, route = null) {
    this.currentDestination = destination;
    this.currentLocation = currentLocation;
    this.currentRoute = route;
    this.hasArrived = false;
    this.isOffRoute = false;
    this.isRerouting = false;
    this.updateDeclination();
    this.updateARState();
  },

  updateRoute(route) {
    this.currentRoute = route;
    this.isRerouting = false;
    this.isOffRoute = false;
    this.updateARState();
  },

  updateDeclination() {
    if (this.currentLocation && typeof getMagneticDeclination === 'function') {
      this.magneticDeclination = getMagneticDeclination(
        this.currentLocation.latitude,
        this.currentLocation.longitude
      );
    } else {
      this.magneticDeclination = 0;
    }
  },

  updateLocation(location) {
    this.currentLocation = location;
    this.updateDeclination();
    if (this.currentRoute && this.navMode === 'road') {
      RoutingManager.updateCurrentStep(location);
    }
    this.updateARState();
  },

  async startAR() {
    let cameraSuccess = false;
    let orientationSuccess = false;

    SoundFX.init();
    orientationSuccess = await this.startOrientationTracking();

    try {
      cameraSuccess = await this.startCamera();
      SoundFX.playChime(659.25, 'sine', 0.35);
    } catch (e) {
      console.warn('カメラ起動スキップ/失敗:', e);
      cameraSuccess = false;
    }

    this.updateARState();
    return {
      camera: cameraSuccess,
      orientation: orientationSuccess,
      orientationStatus: this.orientationStatus
    };
  },

  async startCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('カメラAPI非対応です。');
    }

    this.stopCamera();

    const constraints = {
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1920 },
        height: { ideal: 1080 }
      },
      audio: false
    };

    this.stream = await navigator.mediaDevices.getUserMedia(constraints);
    if (this.videoElement) {
      this.videoElement.srcObject = this.stream;
      this.videoElement.setAttribute('playsinline', 'true');
      await this.videoElement.play();
    }
    this.isCameraActive = true;
    return true;
  },

  stopCamera() {
    if (this.stream) {
      this.stream.getTracks().forEach(track => track.stop());
      this.stream = null;
    }
    if (this.videoElement) {
      this.videoElement.srcObject = null;
    }
    this.isCameraActive = false;
  },

  async startOrientationTracking() {
    this.stopOrientationTracking();
    this.hasReceivedOrientationEvent = false;

    if (typeof DeviceOrientationEvent === 'undefined') {
      this.orientationStatus = 'unsupported';
      this.orientationPermissionGranted = false;
      this.updateARState();
      return false;
    }

    if (typeof DeviceOrientationEvent.requestPermission === 'function') {
      try {
        const permission = await DeviceOrientationEvent.requestPermission();
        if (permission === 'granted') {
          this.orientationPermissionGranted = true;
          this.orientationStatus = 'granted';
        } else {
          this.orientationPermissionGranted = false;
          this.orientationStatus = 'denied';
          this.updateARState();
          return false;
        }
      } catch (err) {
        this.orientationPermissionGranted = false;
        this.orientationStatus = 'denied';
        this.updateARState();
        return false;
      }
    } else {
      this.orientationPermissionGranted = true;
      this.orientationStatus = 'granted';
    }

    this.boundHandleOrientation = this.handleOrientation.bind(this);
    window.addEventListener('deviceorientation', this.boundHandleOrientation, true);
    if ('ondeviceorientationabsolute' in window) {
      window.addEventListener('deviceorientationabsolute', this.boundHandleOrientation, true);
    }

    this.isOrientationActive = true;

    // 2.5秒経ってもセンサー値が一度も届かない場合は「センサー信号なし」として警告表示
    this.orientationCheckTimer = setTimeout(() => {
      if (!this.hasReceivedOrientationEvent && this.orientationStatus === 'granted') {
        this.orientationStatus = 'no_signal';
        this.updateARState();
      }
    }, 2500);

    return true;
  },

  handleOrientation(event) {
    let rawHeading = null;

    if (event.webkitCompassHeading !== undefined && event.webkitCompassHeading !== null) {
      // iOS Safari: 磁北基準の時計回り角度 (0-360)
      rawHeading = event.webkitCompassHeading;
      if (typeof event.webkitCompassAccuracy === 'number') {
        this.compassAccuracy = event.webkitCompassAccuracy;
      }
    } else if (event.alpha !== null && event.alpha !== undefined) {
      // Android / 汎用ブラウザ: 画面向き補正を加えて時計回り方位を算出
      const screenAngle = (window.screen && window.screen.orientation && typeof window.screen.orientation.angle === 'number')
        ? window.screen.orientation.angle
        : (typeof window.orientation === 'number' ? window.orientation : 0);
      rawHeading = (360 - event.alpha + screenAngle + 360) % 360;
    }

    if (rawHeading !== null && !isNaN(rawHeading)) {
      this.hasReceivedOrientationEvent = true;
      if (this.orientationStatus === 'no_signal') {
        this.orientationStatus = 'granted';
      }

      this.rawMagneticHeading = rawHeading;
      // 磁気偏角を適用して真北方位へ補正 (日本の西偏約-7〜-9度を考慮)
      const correctedHeading = (rawHeading + this.magneticDeclination + 360) % 360;

      // 円周上の指数移動平均でコンパス微振動を軽減
      const prevRad = this.deviceHeading * Math.PI / 180;
      const nextRad = correctedHeading * Math.PI / 180;
      const smoothSin = Math.sin(prevRad) * 0.5 + Math.sin(nextRad) * 0.5;
      const smoothCos = Math.cos(prevRad) * 0.5 + Math.cos(nextRad) * 0.5;
      this.deviceHeading = (Math.atan2(smoothSin, smoothCos) * 180 / Math.PI + 360) % 360;

      if (typeof event.beta === 'number') this.devicePitch = event.beta;
      if (typeof event.gamma === 'number') this.deviceRoll = event.gamma;
      this.updateARState();
    }
  },

  stopOrientationTracking() {
    if (this.orientationCheckTimer) {
      clearTimeout(this.orientationCheckTimer);
      this.orientationCheckTimer = null;
    }
    if (this.boundHandleOrientation) {
      window.removeEventListener('deviceorientation', this.boundHandleOrientation, true);
      window.removeEventListener('deviceorientationabsolute', this.boundHandleOrientation, true);
    }
    this.isOrientationActive = false;
  },

  stopAR() {
    this.stopCamera();
    this.stopOrientationTracking();
  },

  toggleNavMode() {
    this.navMode = (this.navMode === 'road') ? 'direct' : 'road';
    this.isOffRoute = false;
    this.updateARState();
    return this.navMode;
  },

  updateARState() {
    if (!this.currentDestination || !this.currentLocation) {
      return;
    }

    const gpsAccuracy = (typeof this.currentLocation.accuracy === 'number') ? this.currentLocation.accuracy : null;
    const isLowGpsAccuracy = gpsAccuracy === null || gpsAccuracy > 30;

    const finalDistance = calculateDistance(
      this.currentLocation.latitude,
      this.currentLocation.longitude,
      this.currentDestination.latitude,
      this.currentDestination.longitude
    );
    const finalBearing = calculateBearing(
      this.currentLocation.latitude,
      this.currentLocation.longitude,
      this.currentDestination.latitude,
      this.currentDestination.longitude
    );

    let targetLat = this.currentDestination.latitude;
    let targetLon = this.currentDestination.longitude;
    let targetDistance = finalDistance;
    let targetBearing = finalBearing;
    let currentStepInfo = null;
    let turnAction = 'straight';
    let turnIcon = '↑';
    let stepInstruction = '目的地へ向かって進んでください';
    let displayRemainingDistance = finalDistance;

    const isRoadNetworkRoute = Boolean(this.currentRoute && this.currentRoute.isRoadNetwork);
    const routeError = this.currentRoute ? this.currentRoute.routeError : null;

    if (this.navMode === 'road' && this.currentRoute && this.currentRoute.steps) {
      const stepState = RoutingManager.updateCurrentStep(this.currentLocation);
      if (stepState && stepState.currentStep) {
        currentStepInfo = stepState;
        const step = stepState.currentStep;
        targetLat = step.location[0];
        targetLon = step.location[1];
        targetDistance = stepState.distanceToNextStep;
        targetBearing = calculateBearing(
          this.currentLocation.latitude,
          this.currentLocation.longitude,
          targetLat,
          targetLon
        );
        stepInstruction = step.instruction;
        turnIcon = step.actionIcon;
        turnAction = step.modifier;

        if (isRoadNetworkRoute && typeof stepState.remainingRouteDistance === 'number') {
          displayRemainingDistance = stepState.remainingRouteDistance;
        }
      }
    }

    // 到着判定 (GPS精度を加味し 15〜25m 以内)
    const arrivalRadius = Math.max(15, Math.min(25, gpsAccuracy || 15));
    const arrivedNow = finalDistance <= arrivalRadius;
    if (arrivedNow && !this.hasArrived) {
      this.hasArrived = true;
      SoundFX.playArrival();
      if (navigator.vibrate) navigator.vibrate([100, 50, 100]);
    } else if (!arrivedNow && finalDistance > arrivalRadius + 15) {
      this.hasArrived = false;
    }

    // ルート逸脱検知 (道路ルート案内中・未到着時)
    this.isOffRoute = false;
    this.offRouteDistance = 0;
    if (!this.hasArrived && this.navMode === 'road' && isRoadNetworkRoute && currentStepInfo) {
      this.offRouteDistance = currentStepInfo.distanceFromRoute || 0;
      const offRouteThreshold = Math.max(40, (gpsAccuracy || 15) + 20);

      if (this.offRouteDistance > offRouteThreshold) {
        this.isOffRoute = true;
        // 逸脱時は再検索中または目的地方向へ一時誘導
        targetBearing = finalBearing;

        if (!this.isRerouting && this.onOffRouteCallback && Date.now() - this.lastRerouteTime > 10000) {
          this.isRerouting = true;
          this.lastRerouteTime = Date.now();
          this.onOffRouteCallback(this.currentLocation, this.currentDestination);
        }
      }
    }

    let relativeAngle = (targetBearing - this.deviceHeading + 360) % 360;
    if (relativeAngle > 180) relativeAngle -= 360;

    let mainInstruction = 'この道を直進してください';
    let turnSubtext = '';
    let arrowMode = 'straight';
    let isStraight = false;

    if (this.hasArrived) {
      mainInstruction = '目的地に到着しました';
      turnSubtext = 'お疲れさまでした。施設内で安全に休息してください。';
      arrowMode = 'straight';
      isStraight = true;
      displayRemainingDistance = 0;
    } else if (this.isOffRoute) {
      mainInstruction = this.isRerouting ? 'ルートを再検索中...' : 'ルートから外れています';
      turnSubtext = `元のルートから約${this.offRouteDistance}m離れています`;
      if (Math.abs(relativeAngle) <= 35) {
        arrowMode = 'straight';
      } else if (relativeAngle > 35 && relativeAngle <= 125) {
        arrowMode = 'right';
      } else if (relativeAngle < -35 && relativeAngle >= -125) {
        arrowMode = 'left';
      } else {
        arrowMode = 'back';
      }
    } else if (currentStepInfo && currentStepInfo.currentStep && isRoadNetworkRoute) {
      const distToNextManeuver = currentStepInfo.distanceToNextStep;
      const isTurningAction = turnAction.includes('right') || turnAction.includes('left') || turnAction === 'uturn';

      // 曲がり角の手前 40m 以内 -> 具体的な距離と曲がる方向を大きく指示
      if (distToNextManeuver <= 40 && isTurningAction) {
        const distLabel = distToNextManeuver <= 12 ? 'この先' : `約${distToNextManeuver}m先`;
        if (turnAction.includes('right')) {
          mainInstruction = `${distLabel} 右に曲がってください`;
          arrowMode = 'right';
        } else if (turnAction.includes('left')) {
          mainInstruction = `${distLabel} 左に曲がってください`;
          arrowMode = 'left';
        } else if (turnAction === 'uturn') {
          mainInstruction = `${distLabel} 後ろに折り返してください`;
          arrowMode = 'back';
        }
        turnSubtext = currentStepInfo.currentStep.instruction;
      } else {
        if (isTurningAction) {
          const turnDirLabel = turnAction.includes('right') ? '右折' : turnAction.includes('left') ? '左折' : 'Uターン';
          turnSubtext = `次の案内: ${formatDistance(distToNextManeuver)}先 ${turnDirLabel}`;
        } else {
          turnSubtext = currentStepInfo.currentStep.instruction;
        }

        if (Math.abs(relativeAngle) <= 35) {
          mainInstruction = 'この道を直進してください';
          arrowMode = 'straight';
          isStraight = true;
          if (!this.wasStraight) {
            SoundFX.playLockOn();
            if (navigator.vibrate) navigator.vibrate(20);
          }
        } else if (relativeAngle > 35 && relativeAngle <= 125) {
          mainInstruction = '右を向いてください';
          arrowMode = 'right';
        } else if (relativeAngle < -35 && relativeAngle >= -125) {
          mainInstruction = '左を向いてください';
          arrowMode = 'left';
        } else {
          mainInstruction = '後ろを向いてください';
          arrowMode = 'back';
        }
      }
    } else {
      // 直線案内 / ルート取得失敗フォールバック時
      turnSubtext = routeError ? '※道路ルート取得失敗のため直線方向で案内中' : '目的地方向を直接案内中';
      if (Math.abs(relativeAngle) <= 35) {
        mainInstruction = 'この方向へ進んでください';
        arrowMode = 'straight';
        isStraight = true;
        if (!this.wasStraight) {
          SoundFX.playLockOn();
          if (navigator.vibrate) navigator.vibrate(20);
        }
      } else if (relativeAngle > 35 && relativeAngle <= 125) {
        mainInstruction = '右を向いてください';
        arrowMode = 'right';
      } else if (relativeAngle < -35 && relativeAngle >= -125) {
        mainInstruction = '左を向いてください';
        arrowMode = 'left';
      } else {
        mainInstruction = '後ろを向いてください';
        arrowMode = 'back';
      }
    }

    this.wasStraight = isStraight;

    let distNum = Math.round(displayRemainingDistance);
    let distUnit = 'm';
    if (displayRemainingDistance >= 1000) {
      distNum = (displayRemainingDistance / 1000).toFixed(1);
      distUnit = 'km';
    }

    const horizontalFov = 65;
    const screenXPercent = (relativeAngle / (horizontalFov / 2)) * 50;
    const isVisibleInScreen = Math.abs(relativeAngle) < (horizontalFov / 2);

    const targetPitch = 75;
    const pitchDiff = (this.devicePitch - targetPitch);
    const screenYPercent = Math.max(-38, Math.min(38, pitchDiff * 0.7));

    // 仮想路面アンカー計算
    const standardWalkPitch = 60;
    const pitchDelta = this.devicePitch - standardWalkPitch;
    const groundAnchorY = Math.max(-180, Math.min(220, pitchDelta * 5.5));
    const groundAnchorX = Math.max(-260, Math.min(260, (relativeAngle / 28) * 160));
    const groundTiltX = Math.max(30, Math.min(72, 58 - (pitchDelta * 0.35)));
    const groundRoll = -this.deviceRoll;

    let groundOpacity = 1;
    if (this.devicePitch >= 82) {
      groundOpacity = Math.max(0, 1 - (this.devicePitch - 82) / 8);
    } else if (Math.abs(relativeAngle) > 38) {
      groundOpacity = Math.max(0, 1 - (Math.abs(relativeAngle) - 38) / 18);
    }

    const groundAnchor = {
      x: groundAnchorX,
      y: groundAnchorY,
      tiltX: groundTiltX,
      roll: groundRoll,
      opacity: groundOpacity
    };

    const isLowCompassAccuracy = this.compassAccuracy !== null && (this.compassAccuracy < 0 || this.compassAccuracy > 35);

    const state = {
      destination: this.currentDestination,
      navMode: this.navMode,
      targetDistance,
      formattedTargetDistance: formatDistance(targetDistance),
      distNum,
      distUnit,
      mainInstruction,
      turnSubtext,
      arrowMode,
      groundAnchor,
      finalDistance,
      displayRemainingDistance,
      formattedFinalDistance: formatDistance(displayRemainingDistance),
      walkingMinutes: calculateWalkingMinutes(displayRemainingDistance),
      targetBearing,
      finalBearing,
      heading: this.deviceHeading,
      rawMagneticHeading: this.rawMagneticHeading,
      magneticDeclination: this.magneticDeclination,
      compassAccuracy: this.compassAccuracy,
      isLowCompassAccuracy,
      orientationStatus: this.orientationStatus,
      pitch: this.devicePitch,
      roll: this.deviceRoll,
      relativeAngle,
      directionText: mainInstruction,
      turnIcon,
      turnAction,
      stepInstruction,
      currentStepInfo,
      isStraight,
      hasArrived: this.hasArrived,
      isOffRoute: this.isOffRoute,
      isRerouting: this.isRerouting,
      offRouteDistance: this.offRouteDistance,
      isRoadNetworkRoute,
      routeError,
      gpsAccuracy,
      isLowGpsAccuracy,
      screenXPercent,
      screenYPercent,
      isVisibleInScreen,
      isCameraActive: this.isCameraActive,
      isOrientationActive: this.isOrientationActive
    };

    if (this.onUpdateCallback) {
      this.onUpdateCallback(state);
    }

    return state;
  }
};
