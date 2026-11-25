/**
 * ar.js - 未来型高性能ARナビゲーション (HUD / ジャイロ地平線 / クリスタルサウンド / ハプティクス)
 */

const SoundFX = {
  ctx: null,

  init() {
    if (!this.ctx && (window.AudioContext || window.webkitAudioContext)) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx();
    }
  },

  // 涼やかで透明感のあるクリスタル音 (起動・ロックオン時)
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

  // 正面ロックオン音
  playLockOn() {
    this.playChime(1046.5, 'sine', 0.15); // C6 高音
  }
};

const ARManager = {
  videoElement: null,
  stream: null,
  isCameraActive: false,
  isOrientationActive: false,
  orientationPermissionGranted: false,

  currentDestination: null,
  currentLocation: null,
  currentRoute: null,
  navMode: 'road',

  deviceHeading: 0,
  devicePitch: 0,
  deviceRoll: 0,

  wasStraight: false, // 前フレームで正面だったか (ロックオン音のトリガー)
  onUpdateCallback: null,

  init(videoEl, onUpdate = null) {
    this.videoElement = videoEl;
    this.onUpdateCallback = onUpdate;
  },

  setNavigation(destination, currentLocation, route = null) {
    this.currentDestination = destination;
    this.currentLocation = currentLocation;
    this.currentRoute = route;
    this.updateARState();
  },

  updateLocation(location) {
    this.currentLocation = location;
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
      SoundFX.playChime(659.25, 'sine', 0.35); // 起動音
    } catch (e) {
      console.warn("カメラ起動スキップ/失敗:", e);
      cameraSuccess = false;
    }

    return { camera: cameraSuccess, orientation: orientationSuccess };
  },

  async startCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error("カメラAPI非対応です。");
    }

    this.stopCamera();

    const constraints = {
      video: {
        facingMode: { ideal: "environment" },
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
    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
      try {
        const permission = await DeviceOrientationEvent.requestPermission();
        if (permission === 'granted') {
          this.orientationPermissionGranted = true;
        } else {
          return false;
        }
      } catch (err) {
        return false;
      }
    } else {
      this.orientationPermissionGranted = true;
    }

    this.handleOrientation = this.handleOrientation.bind(this);
    window.addEventListener('deviceorientation', this.handleOrientation, true);
    if ('ondeviceorientationabsolute' in window) {
      window.addEventListener('deviceorientationabsolute', this.handleOrientation, true);
    }

    this.isOrientationActive = true;
    return true;
  },

  handleOrientation(event) {
    let heading = null;

    if (event.webkitCompassHeading !== undefined && event.webkitCompassHeading !== null) {
      heading = event.webkitCompassHeading;
    } else if (event.alpha !== null && event.alpha !== undefined) {
      heading = (360 - event.alpha) % 360;
    }

    if (heading !== null) {
      this.deviceHeading = heading;
      this.devicePitch = event.beta || 0;
      this.deviceRoll = event.gamma || 0;
      this.updateARState();
    }
  },

  stopOrientationTracking() {
    if (this.handleOrientation) {
      window.removeEventListener('deviceorientation', this.handleOrientation, true);
      window.removeEventListener('deviceorientationabsolute', this.handleOrientation, true);
    }
    this.isOrientationActive = false;
  },

  stopAR() {
    this.stopCamera();
    this.stopOrientationTracking();
  },

  toggleNavMode() {
    this.navMode = (this.navMode === 'road') ? 'direct' : 'road';
    this.updateARState();
    return this.navMode;
  },

  updateARState() {
    if (!this.currentDestination || !this.currentLocation) {
      return;
    }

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
    let turnAction = "straight";
    let turnIcon = "↑";
    let stepInstruction = "避難シェルターへ向かって進んでください";

    if (this.navMode === 'road' && this.currentRoute && this.currentRoute.steps) {
      const stepState = RoutingManager.updateCurrentStep(this.currentLocation);
      if (stepState && stepState.currentStep) {
        currentStepInfo = stepState;
        const step = stepState.currentStep;
        targetLat = step.location[0];
        targetLon = step.location[1];
        targetBearing = calculateBearing(
          this.currentLocation.latitude,
          this.currentLocation.longitude,
          targetLat,
          targetLon
        );
        stepInstruction = step.instruction;
        turnIcon = step.actionIcon;
        turnAction = step.modifier;
      }
    }

    let relativeAngle = (targetBearing - this.deviceHeading + 360) % 360;
    if (relativeAngle > 180) relativeAngle -= 360;

    let mainInstruction = "この道を直進してください";
    let arrowMode = "straight";
    let isStraight = false;

    // 1. 目的地に到着したか判定 (15m以内)
    if (finalDistance <= 15) {
      mainInstruction = "目的地に到着しました";
      arrowMode = "straight";
      isStraight = true;
    }
    // 2. 道路ルートが存在する場合の交差点案内判定
    else if (currentStepInfo && currentStepInfo.currentStep) {
      const distToNextManeuver = currentStepInfo.distanceToNextStep;
      const isTurningAction = turnAction.includes('right') || turnAction.includes('left') || turnAction === 'uturn';

      // 曲がり角(交差点)の手前 35m 以内に近づいた場合 -> 実際に曲がる指示を出す
      if (distToNextManeuver <= 35 && isTurningAction) {
        if (turnAction.includes('right')) {
          mainInstruction = "右に曲がってください";
          arrowMode = "right";
        } else if (turnAction.includes('left')) {
          mainInstruction = "左に曲がってください";
          arrowMode = "left";
        } else if (turnAction === 'uturn') {
          mainInstruction = "後ろを向いてください";
          arrowMode = "back";
        }
      } else {
        // まだ曲がり角まで距離がある、あるいは直進道路を進んでいる場合
        // スマホの向きと道路進行方向(targetBearing)の角度差から判定
        if (Math.abs(relativeAngle) <= 35) {
          mainInstruction = "この道を直進してください";
          arrowMode = "straight";
          isStraight = true;
          if (!this.wasStraight) {
            SoundFX.playLockOn();
            if (navigator.vibrate) navigator.vibrate(20);
          }
        } else if (relativeAngle > 35 && relativeAngle <= 125) {
          mainInstruction = "右を向いてください";
          arrowMode = "right";
        } else if (relativeAngle < -35 && relativeAngle >= -125) {
          mainInstruction = "左を向いてください";
          arrowMode = "left";
        } else {
          mainInstruction = "後ろを向いてください";
          arrowMode = "back";
        }
      }
    }
    // 3. 直線ルート等のフォールバック時
    else {
      if (Math.abs(relativeAngle) <= 35) {
        mainInstruction = "この道を直進してください";
        arrowMode = "straight";
        isStraight = true;
        if (!this.wasStraight) {
          SoundFX.playLockOn();
          if (navigator.vibrate) navigator.vibrate(20);
        }
      } else if (relativeAngle > 35 && relativeAngle <= 125) {
        mainInstruction = "右を向いてください";
        arrowMode = "right";
      } else if (relativeAngle < -35 && relativeAngle >= -125) {
        mainInstruction = "左を向いてください";
        arrowMode = "left";
      } else {
        mainInstruction = "後ろを向いてください";
        arrowMode = "back";
      }
    }

    this.wasStraight = isStraight;

    // 画面に表示する残り距離 (目的地までの実際の残り距離をリアルタイム表示)
    let distNum = Math.round(finalDistance);
    let distUnit = "m";
    if (finalDistance >= 1000) {
      distNum = (finalDistance / 1000).toFixed(1);
      distUnit = "km";
    }

    // 3D空間浮遊ピンのスクリーン投影 (FOV 65度)
    const horizontalFov = 65;
    let screenXPercent = (relativeAngle / (horizontalFov / 2)) * 50;
    const isVisibleInScreen = Math.abs(relativeAngle) < (horizontalFov / 2);

    const targetPitch = 75; // スマホ垂直持ち
    const pitchDiff = (this.devicePitch - targetPitch);
    let screenYPercent = Math.max(-38, Math.min(38, pitchDiff * 0.7));

    // ==========================================
    // 道路・路面アンカー (Virtual Ground Plane) 計算
    // ==========================================
    // 歩行時の標準見下ろし角度 (約58〜62度) を基準に、
    // 端末の上下傾き(Pitch)・左右向き(Heading)・水平傾き(Roll)から
    // 実際の地面の位置に矢印をピタッと固定する座標を計算
    const standardWalkPitch = 60;
    const pitchDelta = this.devicePitch - standardWalkPitch;

    // 地面アンカー Y座標 (上下傾き追従: 上を向くと地面は下へ、下を向くと地面は上へ)
    const groundAnchorY = Math.max(-180, Math.min(220, pitchDelta * 5.5));

    // 地面アンカー X座標 (左右向き追従: 道路がある方角の地面に固定)
    const groundAnchorX = Math.max(-260, Math.min(260, (relativeAngle / 28) * 160));

    // 路面上の遠近チルト角 (見下ろし角度に応じた寝そべり感)
    const groundTiltX = Math.max(30, Math.min(72, 58 - (pitchDelta * 0.35)));

    // ロール補正 (スマホが傾いても地面の水平をキープ)
    const groundRoll = -this.deviceRoll;

    // 視界追従・透明度 (空を向いた時や道路から大きく視線が外れた時はスムーズにフェード)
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

    // 日陰歩行アドバイス
    const shadeAdvice = getShadeAdvice(targetBearing, this.currentLocation.latitude, this.currentLocation.longitude);

    const state = {
      destination: this.currentDestination,
      navMode: this.navMode,
      targetDistance,
      formattedTargetDistance: formatDistance(targetDistance),
      distNum,
      distUnit,
      mainInstruction,
      arrowMode,
      groundAnchor,
      finalDistance,
      formattedFinalDistance: formatDistance(finalDistance),
      walkingMinutes: calculateWalkingMinutes(finalDistance),
      targetBearing,
      finalBearing,
      heading: this.deviceHeading,
      pitch: this.devicePitch,
      roll: this.deviceRoll,
      relativeAngle,
      directionText: mainInstruction,
      turnIcon,
      turnAction,
      stepInstruction,
      currentStepInfo,
      isStraight,
      screenXPercent,
      screenYPercent,
      isVisibleInScreen,
      shadeAdvice,
      isCameraActive: this.isCameraActive,
      isOrientationActive: this.isOrientationActive
    };

    if (this.onUpdateCallback) {
      this.onUpdateCallback(state);
    }

    return state;
  }
};
