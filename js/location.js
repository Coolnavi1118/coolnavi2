/**
 * location.js - Geolocation API 管理
 * 
 * ユーザーのリアルな現在地(GPS)を正確に取得します。
 * 東京駅などの固定モックデータは使用せず、端末の位置情報を直接利用します。
 */

const LocationManager = {
  currentLocation: null,
  watchId: null,
  lastUpdateTimestamp: 0,
  isWatching: false,

  buildError(error) {
    let errorType = 'unknown';
    let title = '現在地を取得できませんでした';
    let message = '位置情報の取得中にエラーが発生しました。';

    if (error && typeof error.code === 'number') {
      switch (error.code) {
        case 1: // PERMISSION_DENIED
          errorType = 'permission_denied';
          title = '位置情報の利用が許可されていません';
          message = '現在地周辺の施設を検索するには、ブラウザや端末の設定で位置情報の利用を「許可」してください。';
          break;
        case 2: // POSITION_UNAVAILABLE
          errorType = 'unavailable';
          title = '現在地を測位できませんでした';
          message = 'GPS信号を受信できませんでした。屋内や地下にいる場合は、窓際や屋外へ移動して再試行してください。';
          break;
        case 3: // TIMEOUT
          errorType = 'timeout';
          title = '位置情報の取得がタイムアウトしました';
          message = '測位に時間がかかりすぎました。電波状況の良い場所で「再試行する」を押してください。';
          break;
      }
    } else if (error && error.message) {
      message = error.message;
    }

    const err = new Error(message);
    err.code = error ? error.code : undefined;
    err.errorType = errorType;
    err.title = title;
    return err;
  },

  /**
   * 現在地(GPS)を取得する
   * @returns {Promise<Object>} { latitude, longitude, accuracy, timestamp }
   */
  async getCurrentPosition() {
    if (!navigator.geolocation) {
      const err = new Error('お使いの端末・ブラウザは位置情報(Geolocation API)に対応していません。');
      err.errorType = 'unsupported';
      err.title = '位置情報に非対応のブラウザです';
      throw err;
    }

    return new Promise((resolve, reject) => {
      const options = {
        enableHighAccuracy: true, // 高精度GPS
        timeout: 12000,           // 最大12秒待機
        maximumAge: 0             // キャッシュを使わず最新の現在地を取得
      };

      navigator.geolocation.getCurrentPosition(
        (position) => {
          this.currentLocation = {
            latitude: position.coords.latitude,
            longitude: position.coords.longitude,
            accuracy: position.coords.accuracy,
            speed: position.coords.speed,
            heading: position.coords.heading,
            timestamp: position.timestamp || Date.now()
          };
          this.lastUpdateTimestamp = Date.now();
          resolve(this.currentLocation);
        },
        (error) => {
          reject(this.buildError(error));
        },
        options
      );
    });
  },

  /**
   * 移動中のリアルタイム位置追跡
   */
  startWatch(onUpdate, onError) {
    if (this.watchId !== null) {
      this.stopWatch();
    }

    if (!navigator.geolocation) {
      const err = new Error('位置情報非対応ブラウザです。');
      err.errorType = 'unsupported';
      err.title = '位置情報に非対応のブラウザです';
      if (onError) onError(err);
      return;
    }

    this.isWatching = true;
    this.watchId = navigator.geolocation.watchPosition(
      (position) => {
        this.currentLocation = {
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          accuracy: position.coords.accuracy,
          speed: position.coords.speed,
          heading: position.coords.heading,
          timestamp: position.timestamp || Date.now()
        };
        this.lastUpdateTimestamp = Date.now();
        if (onUpdate) onUpdate(this.currentLocation);
      },
      (error) => {
        const mapped = this.buildError(error);
        if (onError) onError(mapped);
      },
      {
        enableHighAccuracy: true,
        timeout: 15000,
        maximumAge: 1000
      }
    );
  },

  stopWatch() {
    if (this.watchId !== null) {
      navigator.geolocation.clearWatch(this.watchId);
      this.watchId = null;
    }
    this.isWatching = false;
  }
};
