/**
 * app.js - CoolNavi アプリケーション全体制御
 */

window.CoolNaviApp = {
  currentTab: 'home',
  currentLocation: null,
  selectedPlace: null,
  currentRoute: null,
  weatherData: null,
  activeSort: 'recommend', // 'recommend' | 'distance'
  activeFilterChip: 'all',  // 'all' | 'cool' | 'water' | 'seat' | 'empty'
  arGpsPollTimer: null,
  notifiedWeatherError: false,

  async init() {
    this.bindEvents();

    MapManager.initMap('map-container', (place) => {
      this.onPlaceMarkerClicked(place);
    });

    HomeMiniMap.init('home-mini-map', () => {
      this.switchTab('map');
    });

    const arVideo = document.getElementById('ar-video');
    ARManager.init(
      arVideo,
      (state) => this.renderAROverlay(state),
      (loc, dest) => this.handleOffRoute(loc, dest)
    );

    await this.refreshLocation(false);
  },

  formatEquipmentState(val) {
    if (val === true) return 'あり';
    if (val === false) return 'なし';
    return '不明';
  },

  formatEquipmentPill(icon, name, val) {
    if (val === true) {
      return `<span class="tag-pill-glow ac">${icon} ${name}: あり</span>`;
    }
    if (val === false) {
      return `<span class="tag-pill-glow unavailable">${icon} ${name}: なし</span>`;
    }
    return `<span class="tag-pill-glow unknown">${icon} ${name}: 不明</span>`;
  },

  officialMapNote() {
    return `<div class="official-map-note" style="margin:12px 4px;font-size:12px;opacity:.8;line-height:1.6;">
      ℹ️ 施設情報は OpenStreetMap などの公開データです。正式な指定暑熱避難施設は、
      <a href="https://www.erca.go.jp/heatstroke/shonetsu/index.html" target="_blank" rel="noopener" style="color:inherit;text-decoration:underline;">環境再生保全機構(ERCA)のクーリングシェルターマップ</a>
      でも確認できます。開放は熱中症特別警戒アラート発表時に限られる場合があります。
    </div>`;
  },

  formatOpenBadge(isOpenNow) {
    if (isOpenNow === true) return '<span class="crowd-status crowd-low">🟢 営業中</span>';
    if (isOpenNow === false) return '<span class="crowd-status crowd-high">🔴 営業時間外</span>';
    return '<span class="crowd-status">⚪ 営業時間: 不明</span>';
  },

  formatCrowdBadge(crowdLevel) {
    if (crowdLevel === 'low') return '<span class="crowd-status crowd-low">🟢 空きあり(報告)</span>';
    if (crowdLevel === 'medium') return '<span class="crowd-status crowd-medium">🟡 適度(報告)</span>';
    if (crowdLevel === 'high') return '<span class="crowd-status crowd-high">🔴 混雑/満席(報告)</span>';
    return '<span class="crowd-status">⚪ 混雑: 不明</span>';
  },

  escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  },

  bindEvents() {
    // ボトムナビ
    document.querySelectorAll('.nav-item').forEach(item => {
      item.addEventListener('click', (e) => {
        const tab = e.currentTarget.dataset.tab;
        if (!tab) return;
        if (tab === 'ar') {
          const targetPlace = this.selectedPlace || PlacesManager.getTopRecommendedPlace(this.currentLocation);
          if (targetPlace && this.currentLocation) {
            this.startARForPlace(targetPlace.id);
          } else {
            this.showToast('案内可能な施設が見つかっていません');
            this.switchTab('list');
          }
          return;
        }
        this.switchTab(tab);
      });
    });

    // メインCTA
    const btnFindPlaces = document.getElementById('btn-find-places');
    if (btnFindPlaces) {
      btnFindPlaces.addEventListener('click', () => this.switchTab('list'));
    }

    const btnQuickMap = document.getElementById('btn-quick-map');
    if (btnQuickMap) {
      btnQuickMap.addEventListener('click', () => this.switchTab('map'));
    }

    const btnQuickAR = document.getElementById('btn-quick-ar');
    if (btnQuickAR) {
      btnQuickAR.addEventListener('click', async () => {
        if (!this.currentLocation) {
          this.showToast('現在地を取得してからお試しください');
          return;
        }
        const topPlace = PlacesManager.getTopRecommendedPlace(this.currentLocation);
        if (topPlace) {
          await this.startARForPlace(topPlace.id);
        } else {
          this.showToast('周辺に案内可能な施設が見つかっていません');
          this.switchTab('list');
        }
      });
    }

    // 現在地更新
    const btnRefreshLocation = document.getElementById('btn-refresh-location');
    if (btnRefreshLocation) {
      btnRefreshLocation.addEventListener('click', () => this.refreshLocation(true));
    }

    const btnFetchOpenData = document.getElementById('btn-fetch-opendata');
    if (btnFetchOpenData) {
      btnFetchOpenData.addEventListener('click', async () => {
        if (!this.currentLocation) {
          this.refreshLocation(true);
          return;
        }
        await this.searchPlacesWithRadius(2000, true);
      });
    }

    // ソートタブ
    const sortRecommendBtn = document.getElementById('sort-recommend-btn');
    const sortDistanceBtn = document.getElementById('sort-distance-btn');
    if (sortRecommendBtn && sortDistanceBtn) {
      sortRecommendBtn.addEventListener('click', () => {
        sortRecommendBtn.classList.add('active');
        sortDistanceBtn.classList.remove('active');
        this.activeSort = 'recommend';
        this.renderPlacesList();
      });
      sortDistanceBtn.addEventListener('click', () => {
        sortDistanceBtn.classList.add('active');
        sortRecommendBtn.classList.remove('active');
        this.activeSort = 'distance';
        this.renderPlacesList();
      });
    }

    // スマートフィルターチップ
    document.querySelectorAll('.filter-chip').forEach(chip => {
      chip.addEventListener('click', (e) => {
        document.querySelectorAll('.filter-chip').forEach(c => c.classList.remove('active'));
        e.currentTarget.classList.add('active');
        this.activeFilterChip = e.currentTarget.dataset.filter;
        this.renderPlacesList();
      });
    });

    // 地図センターボタン
    const btnMapCenter = document.getElementById('btn-map-center');
    if (btnMapCenter) {
      btnMapCenter.addEventListener('click', () => {
        if (this.currentLocation) {
          MapManager.updateCurrentLocation(this.currentLocation, true);
        } else {
          this.refreshLocation(true);
        }
      });
    }

    // AR終了 / 地図に戻る
    const btnCloseAR = document.getElementById('btn-close-ar');
    if (btnCloseAR) {
      btnCloseAR.addEventListener('click', () => {
        this.stopARGpsMonitor();
        ARManager.stopAR();
        this.switchTab('map');
      });
    }

    const btnLiveBack = document.getElementById('btn-live-ar-back');
    if (btnLiveBack) {
      btnLiveBack.addEventListener('click', () => {
        this.stopARGpsMonitor();
        ARManager.stopAR();
        this.switchTab('map');
      });
    }

    // モーダル
    document.querySelectorAll('.modal-close, .modal-close-glass').forEach(btn => {
      btn.addEventListener('click', () => this.closeAllModals());
    });
    document.querySelectorAll('.modal-overlay').forEach(overlay => {
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) this.closeAllModals();
      });
    });

    // 状況報告
    document.querySelectorAll('.report-choice-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const reportType = e.currentTarget.dataset.type;
        if (this.selectedPlace && reportType) {
          PlacesManager.addReport(this.selectedPlace.id, reportType);
          this.showToast('状況報告を受理しました。ありがとうございます！');
          this.closeAllModals();
          this.renderAllViews();
        }
      });
    });
  },

  async searchPlacesWithRadius(radius = 2000, showToastMsg = false) {
    if (!this.currentLocation) return;
    if (showToastMsg) this.showToast(`半径${radius >= 1000 ? (radius / 1000) + 'km' : radius + 'm'}以内の施設を検索中...`);

    await PlacesManager.fetchPlacesByLocation(
      this.currentLocation.latitude,
      this.currentLocation.longitude,
      radius
    );
    this.renderAllViews();

    if (PlacesManager.fetchStatus === 'error') {
      this.showToast(`⚠️ 施設検索に失敗しました: ${PlacesManager.fetchError}`);
    } else if (PlacesManager.fetchStatus === 'empty') {
      this.showToast(`半径${radius >= 1000 ? (radius / 1000) + 'km' : radius + 'm'}以内に該当施設が見つかりませんでした`);
    } else if (showToastMsg) {
      this.showToast(`${PlacesManager.places.length}件の実在施設を取得しました`);
    }
  },

  async retryWeather() {
    if (!this.currentLocation) {
      this.refreshLocation(true);
      return;
    }
    this.showToast('気象データを再取得しています...');
    this.notifiedWeatherError = false;
    await PlacesManager.fetchLiveWeather(this.currentLocation.latitude, this.currentLocation.longitude);
    this.weatherData = PlacesManager.weather;
    this.renderWeather(this.weatherData);
    if (!this.weatherData.isError) {
      this.showToast('最新の気象データを取得しました');
    }
  },

  async refreshLocation(showFeedback = false) {
    const locStatusText = document.getElementById('current-location-status');
    const homeCard = document.getElementById('home-top-place-card');

    if (locStatusText) locStatusText.innerHTML = '<span class="loc-spinner"></span> <strong>現在地GPSを高精度測位中...</strong>';
    if (homeCard) {
      homeCard.innerHTML = `
        <div class="loading-spinner-wrap">
          <div class="shimmer-circle"></div>
          <p>あなたの周辺の施設を探索中...</p>
        </div>
      `;
    }

    try {
      const position = await LocationManager.getCurrentPosition();
      this.currentLocation = position;

      if (locStatusText) {
        locStatusText.innerHTML = `📍 <strong>現在地取得完了</strong> <span class="loc-acc">±${Math.round(position.accuracy)}m</span>`;
      }

      MapManager.updateCurrentLocation(this.currentLocation, true);

      await Promise.all([
        PlacesManager.fetchLiveWeather(position.latitude, position.longitude),
        PlacesManager.fetchPlacesByLocation(position.latitude, position.longitude)
      ]);

      this.weatherData = PlacesManager.weather;
      this.notifiedWeatherError = false;
      this.renderWeather(this.weatherData);
      this.renderAllViews();

      // 移動中のリアルタイムGPS追跡を開始
      this.startContinuousLocationTracking();

      if (PlacesManager.fetchStatus === 'error') {
        this.showToast('⚠️ 周辺施設の検索に失敗しました');
      } else if (showFeedback) {
        this.showToast('現在地と周辺施設情報を更新しました');
      }
    } catch (error) {
      console.warn('現在地取得エラー:', error.errorType, error.message);

      let statusLabel = '位置情報の取得に失敗しました';
      let errorHeading = error.title || '現在地を取得できませんでした';
      let errorIcon = '📍';

      if (error.errorType === 'permission_denied') {
        statusLabel = '位置情報の許可が必要です';
        errorHeading = '位置情報の利用が許可されていません';
        errorIcon = '🔒';
      } else if (error.errorType === 'timeout') {
        statusLabel = '位置情報の取得がタイムアウトしました';
        errorHeading = '位置情報の取得がタイムアウトしました';
        errorIcon = '⏱️';
      } else if (error.errorType === 'unavailable') {
        statusLabel = '現在地を測位できません (GPS圏外等)';
        errorHeading = '現在地を測位できませんでした';
        errorIcon = '📡';
      } else if (error.errorType === 'unsupported') {
        statusLabel = '位置情報非対応のブラウザです';
        errorHeading = '位置情報に非対応のブラウザです';
        errorIcon = '⚠️';
      }

      if (locStatusText) {
        locStatusText.innerHTML = `⚠️ <strong>${this.escapeHtml(statusLabel)}</strong>`;
      }
      if (homeCard) {
        homeCard.innerHTML = `
          <div class="empty-list-card">
            <div class="empty-icon">${errorIcon}</div>
            <h4>${this.escapeHtml(errorHeading)}</h4>
            <p>${this.escapeHtml(error.message)}</p>
            <button class="btn-primary-glow" onclick="window.CoolNaviApp.refreshLocation(true)">
              🔄 再試行する
            </button>
          </div>
        `;
      }

      const listEl = document.getElementById('places-list-container');
      if (listEl) {
        listEl.innerHTML = `
          <div class="empty-list-card">
            <div class="empty-icon">${errorIcon}</div>
            <h4>${this.escapeHtml(errorHeading)}</h4>
            <p>${this.escapeHtml(error.message)}</p>
            <button class="btn-primary-glow" onclick="window.CoolNaviApp.refreshLocation(true)">
              🔄 再試行する
            </button>
          </div>
        `;
      }

      if (showFeedback) {
        this.showToast(`⚠️ ${statusLabel}`);
      }
    }
  },

  renderWeather(weather) {
    if (!weather) return;
    const tempEl = document.getElementById('weather-temp');
    const maxTempEl = document.getElementById('weather-max-temp');
    const alertEl = document.getElementById('weather-alert-badge');
    const msgEl = document.getElementById('weather-message');
    const humidityEl = document.getElementById('weather-humidity');
    const wbgtEl = document.getElementById('weather-wbgt');
    const recEnvEl = document.getElementById('weather-recommended-env');
    const artEl = document.getElementById('weather-art');
    const wbgtNoteEl = document.getElementById('weather-wbgt-note');
    const errorActionEl = document.getElementById('weather-error-action');

    if (weather.isError) {
      if (tempEl) tempEl.textContent = '--℃';
      if (maxTempEl) maxTempEl.textContent = '最高 --℃';
      if (humidityEl) humidityEl.textContent = '--%';
      if (wbgtEl) wbgtEl.textContent = '--';
      if (recEnvEl) recEnvEl.textContent = '不明';
      if (artEl) artEl.textContent = '⚠️';
      if (alertEl) {
        alertEl.textContent = weather.heatStrokeAlert || '気象情報 取得失敗';
        alertEl.className = 'weather-alert-pill danger';
      }
      if (wbgtNoteEl) {
        wbgtNoteEl.textContent = weather.wbgtNote || 'リアルタイム気象情報の取得に失敗しました';
      }
      if (msgEl) msgEl.textContent = weather.message;
      if (errorActionEl) errorActionEl.style.display = 'block';

      if (!this.notifiedWeatherError) {
        this.notifiedWeatherError = true;
        this.showToast('⚠️ 気象情報の取得に失敗しました');
      }
      return;
    }

    if (errorActionEl) errorActionEl.style.display = 'none';
    if (tempEl) tempEl.textContent = weather.currentTemp !== null ? `${weather.currentTemp}℃` : '--℃';
    if (maxTempEl) maxTempEl.textContent = weather.maxTemp !== null ? `最高 ${weather.maxTemp}℃` : '最高 不明';
    if (humidityEl) humidityEl.textContent = weather.humidity !== null ? `${weather.humidity}%` : '不明';
    if (wbgtEl) wbgtEl.textContent = weather.wbgt !== null ? `${weather.wbgt}℃` : '不明';
    if (recEnvEl) recEnvEl.textContent = weather.recommendedEnv || '不明';

    if (artEl) {
      artEl.textContent = weather.currentTemp >= 31 ? '☀️' : weather.currentTemp >= 24 ? '🌤️' : '🍃';
    }

    if (wbgtNoteEl) {
      wbgtNoteEl.textContent = weather.wbgtNote || '※参考WBGTは気温・湿度からの簡易推計値であり、環境省公式WBGTではありません';
    }

    if (alertEl) {
      alertEl.textContent = weather.heatStrokeAlert;
      let badgeClass = 'weather-alert-pill safe';
      if (weather.heatStrokeAlert.includes('危険')) {
        badgeClass = 'weather-alert-pill danger-high';
      } else if (weather.heatStrokeAlert.includes('厳重')) {
        badgeClass = 'weather-alert-pill danger';
      } else if (weather.heatStrokeAlert.includes('警戒')) {
        badgeClass = 'weather-alert-pill warning';
      } else if (weather.heatStrokeAlert.includes('注意')) {
        badgeClass = 'weather-alert-pill notice';
      }
      alertEl.className = badgeClass;
    }
    if (msgEl) msgEl.textContent = weather.message;
  },

  /**
   * 歩行中のリアルタイムGPS追跡
   */
  startContinuousLocationTracking() {
    LocationManager.startWatch(
      (newLocation) => {
        this.currentLocation = newLocation;

        const locStatusText = document.getElementById('current-location-status');
        if (locStatusText && newLocation.accuracy) {
          locStatusText.innerHTML = `📍 <strong>現在地追跡中</strong> <span class="loc-acc">±${Math.round(newLocation.accuracy)}m</span>`;
        }

        if (this.currentTab === 'map') {
          MapManager.updateCurrentLocation(newLocation, false);
        }

        if (this.currentTab === 'ar') {
          ARManager.updateLocation(newLocation);
        }
      },
      (err) => {
        console.warn('GPSリアルタイム追跡エラー:', err.errorType, err.message);
        if (err.errorType === 'permission_denied' && this.currentTab === 'ar') {
          this.showToast('⚠️ 位置情報の許可がオフのため現在地を更新できません');
        }
      }
    );
  },

  /**
   * AR中のGPS更新停止対策 (SafariなどでwatchPositionが休止した際の自動補完)
   */
  startARGpsMonitor() {
    this.stopARGpsMonitor();
    this.arGpsPollTimer = setInterval(async () => {
      if (this.currentTab !== 'ar') {
        this.stopARGpsMonitor();
        return;
      }

      if (!LocationManager.isWatching) {
        this.startContinuousLocationTracking();
      }

      const elapsed = Date.now() - (LocationManager.lastUpdateTimestamp || 0);
      if (elapsed > 6000) {
        try {
          const freshPos = await LocationManager.getCurrentPosition();
          this.currentLocation = freshPos;
          ARManager.updateLocation(freshPos);
        } catch (e) {
          // 既にAR画面上のGPS精度/エラー表示で処理される
        }
      }
    }, 5000);
  },

  stopARGpsMonitor() {
    if (this.arGpsPollTimer) {
      clearInterval(this.arGpsPollTimer);
      this.arGpsPollTimer = null;
    }
  },

  async handleOffRoute(currentLocation, destination) {
    if (!currentLocation || !destination) return;
    this.showToast('⚠️ ルートから外れました。再検索しています...');

    const newRoute = await RoutingManager.getWalkingRoute(
      currentLocation.latitude,
      currentLocation.longitude,
      destination.latitude,
      destination.longitude
    );

    this.currentRoute = newRoute;
    ARManager.updateRoute(newRoute);
    MapManager.drawRoadRoute(newRoute, false);

    if (newRoute.isRoadNetwork) {
      this.showToast('新しい歩行者ルートを再設定しました');
    } else {
      this.showToast('⚠️ 再検索に失敗したため直線方向で案内します');
    }
  },

  async retryARRoute() {
    if (!this.currentLocation || !this.selectedPlace) return;
    this.showToast('歩行者ルートを再検索しています...');
    const route = await RoutingManager.getWalkingRoute(
      this.currentLocation.latitude,
      this.currentLocation.longitude,
      this.selectedPlace.latitude,
      this.selectedPlace.longitude
    );
    this.currentRoute = route;
    ARManager.updateRoute(route);
    MapManager.drawRoadRoute(route, false);
    if (route.isRoadNetwork) {
      this.showToast('道路ルートを取得しました');
    } else {
      this.showToast(`⚠️ ルート取得失敗: ${route.routeError || '通信エラー'}`);
    }
  },

  async retryMapRoute() {
    if (this.selectedPlace) {
      this.showToast('歩行者ルートを再取得中...');
      await this.loadAndDrawRoute(this.selectedPlace);
    }
  },

  async requestCompassPermissionAgain() {
    const ok = await ARManager.startOrientationTracking();
    if (ok) {
      this.showToast('方位センサーを有効にしました');
    } else {
      this.showToast('方位センサーを許可できませんでした。Safariの設定をご確認ください');
    }
  },

  renderAllViews() {
    this.renderHomeTopPlace();
    this.renderHomeMiniMap();
    this.renderPlacesList();
    this.renderMapPlaces();
  },

  renderHomeMiniMap() {
    if (!this.currentLocation) return;
    const list = PlacesManager.getEvaluatedPlaces(this.currentLocation, 'recommend');
    HomeMiniMap.update(this.currentLocation, list);
  },

  renderHomeTopPlace() {
    const topPlace = PlacesManager.getTopRecommendedPlace(this.currentLocation);
    const cardEl = document.getElementById('home-top-place-card');
    if (!cardEl) return;

    if (PlacesManager.fetchStatus === 'error') {
      cardEl.innerHTML = `
        <div class="empty-list-card">
          <div class="empty-icon">⚠️</div>
          <h4>周辺施設の検索に失敗しました</h4>
          <p>${this.escapeHtml(PlacesManager.fetchError || '通信エラーが発生しました。')}</p>
          <button class="btn-primary-glow" onclick="window.CoolNaviApp.searchPlacesWithRadius(2000, true)">
            🔄 再検索する
          </button>
        </div>
      `;
      return;
    }

    if (PlacesManager.fetchStatus === 'empty' || !topPlace) {
      const kmLabel = (PlacesManager.lastSearchRadius / 1000).toFixed(0);
      cardEl.innerHTML = `
        <div class="empty-list-card">
          <div class="empty-icon">🔍</div>
          <h4>近くに該当する施設が見つかりませんでした</h4>
          <p>現在地から半径${kmLabel}km以内にOpenStreetMapへ登録された避難施設・公共施設が見つかりませんでした。</p>
          <button class="btn-primary-glow" onclick="window.CoolNaviApp.searchPlacesWithRadius(5000, true)">
            🌐 半径5kmに広げて検索
          </button>
        </div>
      `;
      return;
    }

    const evalData = topPlace.evaluation;
    const bearing = calculateBearing(this.currentLocation.latitude, this.currentLocation.longitude, topPlace.latitude, topPlace.longitude);
    const shade = getShadeAdvice(bearing, this.currentLocation.latitude, this.currentLocation.longitude);
    const capDisplay = topPlace.capacity !== null ? `${topPlace.capacity}<small>名</small>` : '不明';
    const addrDisplay = topPlace.address ? this.escapeHtml(topPlace.address) : '不明';

    cardEl.innerHTML = `
      <div class="top-place-glass">
        <div class="top-place-ribbon">
          <span class="ribbon-glow">🥇 最寄りおすすめ候補</span>
          <span class="score-badge">${evalData.score}点</span>
        </div>

        <h3 class="top-place-name">${this.escapeHtml(topPlace.name)}</h3>
        <p class="top-place-desc" style="margin-bottom:10px;">📍 住所: ${addrDisplay} / 種別: ${this.escapeHtml(topPlace.facilityType || '不明')}</p>

        <div class="top-place-metrics">
          <div class="metric-col">
            <span class="metric-val">約${evalData.walkingMinutes}<small>分</small></span>
            <span class="metric-lbl">徒歩目安</span>
          </div>
          <div class="metric-col">
            <span class="metric-val">${evalData.formattedDistance}</span>
            <span class="metric-lbl">直線距離</span>
          </div>
          <div class="metric-col">
            <span class="metric-val">${capDisplay}</span>
            <span class="metric-lbl">受入定員</span>
          </div>
        </div>

        <div class="shade-advice-pill">
          <span class="shade-icon">☂️</span>
          <span class="shade-text"><strong>日陰ナビ:</strong> ${this.escapeHtml(shade.text)}</span>
        </div>

        <div class="feature-tags-glow">
          ${this.formatEquipmentPill('❄️', '冷房', topPlace.airConditioner)}
          ${this.formatEquipmentPill('💧', '給水', topPlace.waterDispenser)}
          ${this.formatEquipmentPill('🪑', '座席', topPlace.seat)}
          ${this.formatOpenBadge(topPlace.isOpenNow)}
          ${this.formatCrowdBadge(topPlace.crowdLevel)}
        </div>

        ${topPlace.recentReport ? `
          <div class="recent-report-chip">
            💬 直近の状況: <strong>${this.escapeHtml(topPlace.recentReport.label)}</strong> (${this.escapeHtml(topPlace.recentReport.timeFormatted)})
          </div>
        ` : ''}

        <div class="top-place-actions">
          <button class="btn-primary-glow" onclick="window.CoolNaviApp.startARForPlace('${topPlace.id}')">
            🧭 ARで道案内を開始
          </button>
          <button class="btn-secondary-glass" onclick="window.CoolNaviApp.showPlaceDetail('${topPlace.id}')">
            詳細・設備
          </button>
        </div>
      </div>
    `;
  },

  renderPlacesList() {
    const listEl = document.getElementById('places-list-container');
    if (!listEl) return;

    if (PlacesManager.fetchStatus === 'error') {
      listEl.innerHTML = `
        <div class="empty-list-card">
          <div class="empty-icon">⚠️</div>
          <h4>周辺施設の検索に失敗しました</h4>
          <p>${this.escapeHtml(PlacesManager.fetchError || '通信エラーが発生しました。')}</p>
          <button class="btn-primary-glow" onclick="window.CoolNaviApp.searchPlacesWithRadius(2000, true)">
            🔄 再検索する
          </button>
        </div>
      `;
      return;
    }

    if (PlacesManager.fetchStatus === 'empty' || PlacesManager.places.length === 0) {
      const kmLabel = (PlacesManager.lastSearchRadius / 1000).toFixed(0);
      listEl.innerHTML = `
        <div class="empty-list-card">
          <div class="empty-icon">🔍</div>
          <h4>該当する施設が見つかりませんでした</h4>
          <p>現在地から半径${kmLabel}km以内にOpenStreetMap上の施設が見つかりませんでした。</p>
          <button class="btn-primary-glow" onclick="window.CoolNaviApp.searchPlacesWithRadius(5000, true)">
            🌐 半径5kmに広げて検索
          </button>
        </div>
      `;
      return;
    }

    let evaluatedList = PlacesManager.getEvaluatedPlaces(this.currentLocation, this.activeSort);

    if (this.activeFilterChip === 'cool') {
      evaluatedList = evaluatedList.filter(p => p.airConditioner === true);
    } else if (this.activeFilterChip === 'water') {
      evaluatedList = evaluatedList.filter(p => p.waterDispenser === true);
    } else if (this.activeFilterChip === 'seat') {
      evaluatedList = evaluatedList.filter(p => p.seat === true);
    } else if (this.activeFilterChip === 'empty') {
      evaluatedList = evaluatedList.filter(p => p.crowdLevel === 'low');
    }

    if (evaluatedList.length === 0) {
      listEl.innerHTML = '<div class="empty-list-card"><p>選択した条件が確認されている施設が見つかりませんでした（OSM未記載の項目は「不明」扱いとなります）。</p></div>';
      return;
    }

    listEl.innerHTML = evaluatedList.map((place, index) => {
      const evalData = place.evaluation;
      const rankNumber = index + 1;
      const rankIcon = rankNumber === 1 ? '🥇' : rankNumber === 2 ? '🥈' : rankNumber === 3 ? '🥉' : `${rankNumber}.`;
      const capText = place.capacity !== null ? `${place.capacity}名` : '不明';
      const authText = place.designatedAuthority || place.facilityType || '不明';

      return `
        <div class="place-glass-card" data-id="${place.id}">
          <div class="place-card-top">
            <span class="place-rank-badge">${rankIcon}</span>
            <div class="place-title-wrap">
              <h4 class="place-name">${this.escapeHtml(place.name)}</h4>
              <div class="place-sub-badges">
                <span class="badge-cooling-score">適合度 ${evalData.score}%</span>
                <span class="shelter-authority-pill">${this.escapeHtml(authText)}</span>
              </div>
            </div>
          </div>

          <div class="place-metrics-bar">
            <span class="metric-dist">🚶 <strong>約${evalData.walkingMinutes}分</strong> (${evalData.formattedDistance})</span>
            <span class="metric-capacity">定員: ${capText}</span>
            ${this.formatOpenBadge(place.isOpenNow)}
            ${this.formatCrowdBadge(place.crowdLevel)}
          </div>

          <div class="feature-tags-glow mini">
            ${this.formatEquipmentPill('❄️', '冷房', place.airConditioner)}
            ${this.formatEquipmentPill('💧', '給水', place.waterDispenser)}
            ${this.formatEquipmentPill('🪑', '座席', place.seat)}
            ${this.formatEquipmentPill('🚻', 'トイレ', place.toilet)}
          </div>

          ${place.recentReport ? `
            <div class="recent-report-chip compact">
              💬 状況: <strong>${this.escapeHtml(place.recentReport.label)}</strong>
            </div>
          ` : ''}

          <div class="place-card-actions">
            <button class="card-btn-glass" onclick="window.CoolNaviApp.showPlaceDetail('${place.id}')">
              詳細
            </button>
            <button class="card-btn-glass outline" onclick="window.CoolNaviApp.showOnMap('${place.id}')">
              🗺️ 経路
            </button>
            <button class="card-btn-glow" onclick="window.CoolNaviApp.startARForPlace('${place.id}')">
              🧭 ARナビ
            </button>
          </div>
        </div>
      `;
    }).join('') + this.officialMapNote();
  },

  renderMapPlaces() {
    const list = PlacesManager.getEvaluatedPlaces(this.currentLocation, 'recommend');
    MapManager.renderPlaceMarkers(list);
  },

  switchTab(tabName) {
    if (this.currentTab === 'ar' && tabName !== 'ar') {
      this.stopARGpsMonitor();
      ARManager.stopAR();
    }

    this.currentTab = tabName;
    document.body.classList.toggle('in-ar-mode', tabName === 'ar');

    document.querySelectorAll('.tab-view').forEach(view => view.classList.remove('active'));
    const targetView = document.getElementById(`tab-view-${tabName}`);
    if (targetView) targetView.classList.add('active');

    document.querySelectorAll('.nav-item').forEach(item => {
      if (item.dataset.tab === tabName) item.classList.add('active');
      else item.classList.remove('active');
    });

    if (tabName === 'map') {
      MapManager.invalidateSize(true);
      if (this.selectedPlace) {
        this.loadAndDrawRoute(this.selectedPlace);
      } else if (this.currentLocation) {
        const top = PlacesManager.getTopRecommendedPlace(this.currentLocation);
        if (top) {
          this.selectedPlace = top;
          this.showMapPlaceBanner(top);
          this.loadAndDrawRoute(top);
        } else {
          MapManager.clearRoute();
          const warnEl = document.getElementById('map-route-warning');
          if (warnEl) warnEl.style.display = 'none';
        }
      }
    } else if (tabName === 'home') {
      HomeMiniMap.invalidate();
    }
  },

  async onPlaceMarkerClicked(place) {
    this.selectedPlace = place;
    this.showMapPlaceBanner(place);
    await this.loadAndDrawRoute(place);
  },

  async loadAndDrawRoute(place) {
    if (!this.currentLocation || !place) return;
    const warnEl = document.getElementById('map-route-warning');

    const route = await RoutingManager.getWalkingRoute(
      this.currentLocation.latitude,
      this.currentLocation.longitude,
      place.latitude,
      place.longitude
    );
    route.destinationId = place.id;
    this.currentRoute = route;
    MapManager.drawRoadRoute(route, true);

    if (!route.isRoadNetwork) {
      this.showToast('⚠️ 道路ルートの取得に失敗しました（直線ルートを表示中）');
      if (warnEl) {
        warnEl.innerHTML = `
          <span>⚠️ 道路ルート取得失敗 (${this.escapeHtml(route.routeError || '通信エラー')}) — 直線案内中</span>
          <button class="ar-warn-btn" onclick="window.CoolNaviApp.retryMapRoute()">再試行</button>
        `;
        warnEl.style.display = 'flex';
      }
    } else if (warnEl) {
      warnEl.style.display = 'none';
    }
  },

  showMapPlaceBanner(place) {
    const banner = document.getElementById('map-bottom-banner');
    if (!banner) return;

    const evalData = place.evaluation || calculateRecommendationScore(place, this.currentLocation);
    const capText = place.capacity !== null ? `${place.capacity}名` : '不明';

    banner.innerHTML = `
      <div class="map-banner-glass">
        <div class="map-banner-header">
          <div>
            <h4>${this.escapeHtml(place.name)}</h4>
            <span class="meta">🚶 徒歩目安 約${evalData.walkingMinutes}分 (${evalData.formattedDistance}) / 定員: ${capText}</span>
          </div>
          <button class="banner-close-btn" onclick="document.getElementById('map-bottom-banner').classList.remove('active')">✕</button>
        </div>
        <div class="map-banner-actions">
          <button class="btn-primary-glow" onclick="window.CoolNaviApp.startARForPlace('${place.id}')">
            🧭 ARで道案内を開始
          </button>
          <button class="btn-secondary-glass" onclick="window.CoolNaviApp.showPlaceDetail('${place.id}')">
            施設詳細
          </button>
        </div>
      </div>
    `;
    banner.classList.add('active');
  },

  async selectPlaceFromMap(placeId) {
    const place = PlacesManager.getPlaceById(placeId);
    if (!place) return;
    this.selectedPlace = place;
    this.showMapPlaceBanner(place);
    await this.loadAndDrawRoute(place);
  },

  async showOnMap(placeId) {
    const place = PlacesManager.getPlaceById(placeId);
    if (!place) return;
    this.selectedPlace = place;
    this.switchTab('map');
    MapManager.selectDestination(place);
    this.showMapPlaceBanner(place);
    await this.loadAndDrawRoute(place);
  },

  showPlaceDetail(placeId) {
    const place = PlacesManager.getPlaceById(placeId);
    if (!place) return;

    this.selectedPlace = place;
    const evalData = calculateRecommendationScore(place, this.currentLocation);
    const reports = PlacesManager.getReportsForPlace(place.id);

    const modalBody = document.getElementById('modal-place-detail-body');
    if (!modalBody) return;

    const distScore = evalData.distance <= 150 ? 35 : evalData.distance <= 350 ? 30 : evalData.distance <= 700 ? 24 : evalData.distance <= 1200 ? 15 : 8;
    const acScore = place.airConditioner === true ? 25 : 0;
    const csScore = place.coolingShelter === true ? 15 : 0;
    const seatScore = place.seat === true ? 10 : 0;
    const waterScore = place.waterDispenser === true ? 5 : 0;

    const capText = place.capacity !== null ? `${place.capacity}名` : '不明';
    const authText = place.designatedAuthority || place.facilityType || '不明';
    const hoursText = place.openingHours || place.openingHoursText || '不明';
    const initialAddressText = place.address
      ? this.escapeHtml(place.address)
      : (!place._addressLookupAttempted ? '住所を確認中...' : '不明');

    modalBody.innerHTML = `
      <div class="detail-header-glass">
        <div class="shelter-badge-glow">🏛️ ${this.escapeHtml(authText)}</div>
        <h2>${this.escapeHtml(place.name)}</h2>
        <div class="detail-meta-row">
          <span>🚶 徒歩目安 約<strong>${evalData.walkingMinutes}分</strong> (${evalData.formattedDistance})</span>
          <span>受入定員: <strong>${capText}</strong></span>
        </div>
      </div>

      <div class="detail-section glass-box">
        <h4>📊 適合度スコア (確認済み情報ベース): <strong>${evalData.score}点</strong></h4>
        <div class="score-bars-glow">
          <div class="score-bar-row">
            <div class="score-label-flex">
              <span>距離・近さ</span>
              <span>${distScore}/35点</span>
            </div>
            <div class="bar-track"><div class="bar-fill dist" style="width: ${(distScore / 35) * 100}%;"></div></div>
          </div>
          <div class="score-bar-row">
            <div class="score-label-flex">
              <span>冷房設備 (${this.formatEquipmentState(place.airConditioner)})</span>
              <span>${acScore}/25点</span>
            </div>
            <div class="bar-track"><div class="bar-fill ac" style="width: ${(acScore / 25) * 100}%;"></div></div>
          </div>
          <div class="score-bar-row">
            <div class="score-label-flex">
              <span>公的指定・座席 (${this.formatEquipmentState(place.seat)})</span>
              <span>${csScore + seatScore}/25点</span>
            </div>
            <div class="bar-track"><div class="bar-fill seat" style="width: ${((csScore + seatScore) / 25) * 100}%;"></div></div>
          </div>
          <div class="score-bar-row">
            <div class="score-label-flex">
              <span>給水設備 (${this.formatEquipmentState(place.waterDispenser)})</span>
              <span>${waterScore}/5点</span>
            </div>
            <div class="bar-track"><div class="bar-fill water" style="width: ${(waterScore / 5) * 100}%;"></div></div>
          </div>
        </div>
      </div>

      <div class="detail-section glass-box">
        <h4>🏢 設備情報 (OpenStreetMap実データ)</h4>
        <div class="detail-grid-modern">
          <div class="grid-pill ${place.airConditioner === true ? 'active' : ''}">
            <span class="icon">❄️</span>
            <span class="text">冷房: ${this.formatEquipmentState(place.airConditioner)}</span>
          </div>
          <div class="grid-pill ${place.seat === true ? 'active' : ''}">
            <span class="icon">🪑</span>
            <span class="text">座席: ${this.formatEquipmentState(place.seat)}</span>
          </div>
          <div class="grid-pill ${place.waterDispenser === true ? 'active' : ''}">
            <span class="icon">💧</span>
            <span class="text">給水: ${this.formatEquipmentState(place.waterDispenser)}</span>
          </div>
          <div class="grid-pill ${place.toilet === true ? 'active' : ''}">
            <span class="icon">🚻</span>
            <span class="text">トイレ: ${this.formatEquipmentState(place.toilet)}</span>
          </div>
        </div>
      </div>

      <div class="detail-section glass-box">
        <h4>ℹ️ 施設概要</h4>
        <table class="detail-table-clean">
          <tr><th>施設種別</th><td>${this.escapeHtml(place.facilityType || '不明')}</td></tr>
          <tr><th>所在地</th><td id="detail-address-cell">${initialAddressText}</td></tr>
          <tr><th>営業時間</th><td>${this.escapeHtml(hoursText)}<br>${this.formatOpenBadge(OpeningHours.isOpenNow(place.openingHours))}</td></tr>
          <tr><th>受入定員</th><td>${capText}</td></tr>
        </table>
        ${place.description ? `<p class="detail-desc-box">${this.escapeHtml(place.description)}</p>` : ''}
      </div>

      <div class="detail-section glass-box">
        <div class="report-header-flex">
          <h4>💬 現在の利用状況報告</h4>
          <button class="btn-sm-report-glow" onclick="window.CoolNaviApp.openReportModal()">
            ＋ 状況を投稿
          </button>
        </div>
        ${reports.length > 0 ? `
          <div class="reports-mini-list">
            ${reports.map(r => `
              <div class="report-pill-item">
                <span class="report-tag">${this.escapeHtml(r.label)}</span>
                <span class="report-time">${this.escapeHtml(r.timeFormatted || '最近')}</span>
              </div>
            `).join('')}
          </div>
        ` : `
          <p class="empty-reports-text">直近の報告はありません（混雑状況: 不明）。利用された際は状況を共有してください。</p>
        `}
      </div>

      <div class="detail-actions-fixed">
        <button class="btn-primary-glow" onclick="window.CoolNaviApp.startARForPlace('${place.id}')">
          🧭 ARで道案内を開始
        </button>
        <button class="btn-secondary-glass" onclick="window.CoolNaviApp.showOnMap('${place.id}')">
          🗺️ 経路地図
        </button>
      </div>
    `;

    document.getElementById('modal-place-detail').classList.add('active');

    // OSMタグに住所がない場合、座標から逆ジオコーディングで実住所を取得
    if (!place.address && !place._addressLookupAttempted) {
      PlacesManager.resolveAddress(place).then(resolved => {
        const addrCell = document.getElementById('detail-address-cell');
        if (addrCell) {
          addrCell.textContent = resolved || '不明';
        }
      });
    }
  },

  openReportModal() {
    if (!this.selectedPlace) return;
    document.getElementById('modal-report-target-name').textContent = this.selectedPlace.name;
    document.getElementById('modal-report').classList.add('active');
  },

  closeAllModals() {
    document.querySelectorAll('.modal-overlay').forEach(el => el.classList.remove('active'));
  },

  async startARForPlace(placeId) {
    const place = PlacesManager.getPlaceById(placeId);
    if (!place) {
      this.showToast('対象の施設が見つかりません');
      return;
    }
    if (!this.currentLocation) {
      this.showToast('現在地が未取得のためARナビを開始できません');
      return;
    }

    this.selectedPlace = place;
    this.closeAllModals();
    this.switchTab('ar');

    const arTargetName = document.getElementById('ar-target-name');
    if (arTargetName) arTargetName.textContent = place.name;

    let route = (this.currentRoute && this.currentRoute.destinationId === place.id && this.currentRoute.isRoadNetwork)
      ? this.currentRoute
      : null;

    // 先に目的地をセットし、ユーザー操作のコンテキスト内でARセンサー/カメラ許可を即時リクエスト
    ARManager.setNavigation(place, this.currentLocation, route);
    const arPromise = ARManager.startAR();

    if (!route) {
      route = await RoutingManager.getWalkingRoute(
        this.currentLocation.latitude,
        this.currentLocation.longitude,
        place.latitude,
        place.longitude
      );
      route.destinationId = place.id;
      this.currentRoute = route;
      ARManager.updateRoute(route);
    }

    if (!route.isRoadNetwork) {
      this.showToast('⚠️ 道路ルートの取得に失敗しました。直線方向で案内します。');
    }

    try {
      const result = await arPromise;
      const container = document.getElementById('ar-container');

      if (!result.camera) {
        container.classList.add('radar-only-mode');
        this.showToast('カメラ不使用（レーダー案内）で表示します');
      } else {
        container.classList.remove('radar-only-mode');
      }

      if (!result.orientation) {
        this.showToast('⚠️ 方位センサーが利用できません。画面の案内を確認してください');
      }
    } catch (e) {
      console.warn('AR起動例外:', e);
    }

    this.startContinuousLocationTracking();
    this.startARGpsMonitor();
  },

  renderAROverlay(state) {
    const instructionEl = document.getElementById('live-ar-instruction');
    const subtextEl = document.getElementById('live-ar-subtext');
    const distNumEl = document.getElementById('live-ar-distance-num');
    const distUnitEl = document.getElementById('live-ar-distance-unit');
    const arrowStageEl = document.getElementById('live-ar-arrow-stage');
    const floatingPin = document.getElementById('ar-floating-pin');
    const radarIndicator = document.getElementById('radar-target-dot');
    const telemetryEl = document.getElementById('live-ar-telemetry');

    const arrivalBanner = document.getElementById('ar-arrival-banner');
    const gpsWarning = document.getElementById('ar-gps-warning');
    const compassWarning = document.getElementById('ar-compass-warning');
    const routeWarning = document.getElementById('ar-route-warning');

    // 1. 到着バナー
    if (arrivalBanner) {
      arrivalBanner.style.display = state.hasArrived ? 'flex' : 'none';
    }

    // 2. GPS精度警告
    if (gpsWarning) {
      if (state.isLowGpsAccuracy) {
        const accStr = state.gpsAccuracy !== null ? `±${Math.round(state.gpsAccuracy)}m` : '未確定';
        gpsWarning.style.display = 'flex';
        gpsWarning.innerHTML = `<span>⚠️ GPS精度が低下しています (${accStr})。位置や曲がり角の案内がずれる場合があります。</span>`;
      } else {
        gpsWarning.style.display = 'none';
      }
    }

    // 3. 方位センサー利用拒否・非対応・精度低下の案内
    if (compassWarning) {
      if (state.orientationStatus === 'denied') {
        compassWarning.style.display = 'flex';
        compassWarning.innerHTML = `
          <span>🧭 方位(コンパス)の利用が拒否されました。正確な方向案内のため「動作と方向へのアクセス」を許可してください。</span>
          <button class="ar-warn-btn" onclick="window.CoolNaviApp.requestCompassPermissionAgain()">方位センサーを許可</button>
        `;
      } else if (state.orientationStatus === 'unsupported' || state.orientationStatus === 'no_signal') {
        compassWarning.style.display = 'flex';
        compassWarning.innerHTML = `<span>🧭 方位センサーの信号を取得できていません。端末のコンパス機能やSafari設定をご確認ください。</span>`;
      } else if (state.isLowCompassAccuracy) {
        compassWarning.style.display = 'flex';
        compassWarning.innerHTML = `<span>🧭 コンパス精度が低下しています。端末を8の字に動かして補正してください。</span>`;
      } else {
        compassWarning.style.display = 'none';
      }
    }

    // 4. ルート逸脱 / ルート取得失敗警告
    if (routeWarning) {
      if (state.isOffRoute) {
        routeWarning.style.display = 'flex';
        routeWarning.innerHTML = `<span>↪️ ルートから約${state.offRouteDistance}m外れました。${state.isRerouting ? '新しいルートを再検索中...' : '再検索を試みます。'}</span>`;
      } else if (!state.isRoadNetworkRoute) {
        routeWarning.style.display = 'flex';
        routeWarning.innerHTML = `
          <span>⚠️ 歩行者ルートを取得できませんでした (${this.escapeHtml(state.routeError || '通信エラー')})。直線方向で案内中です。</span>
          <button class="ar-warn-btn" onclick="window.CoolNaviApp.retryARRoute()">ルート再取得</button>
        `;
      } else {
        routeWarning.style.display = 'none';
      }
    }

    // 5. メイン道案内テキスト・サブ案内・残り距離
    if (instructionEl) instructionEl.textContent = state.mainInstruction;
    if (subtextEl) subtextEl.textContent = state.turnSubtext || '';
    if (distNumEl) distNumEl.textContent = state.distNum;
    if (distUnitEl) distUnitEl.textContent = state.distUnit;

    if (telemetryEl) {
      const declSign = state.magneticDeclination >= 0 ? '+' : '';
      const accLabel = state.gpsAccuracy !== null ? `±${Math.round(state.gpsAccuracy)}m` : '不明';
      telemetryEl.textContent = `真北偏角補正 ${declSign}${state.magneticDeclination}° | GPS精度 ${accLabel}`;
    }

    // 6. 路面3Dプロジェクション矢印
    if (arrowStageEl && state.groundAnchor) {
      const g = state.groundAnchor;
      arrowStageEl.className = `live-ar-arrow-stage ${state.arrowMode}`;
      arrowStageEl.style.opacity = state.hasArrived ? 0 : g.opacity;

      if (state.arrowMode === 'straight') {
        const subtleAngle = Math.max(-20, Math.min(20, state.relativeAngle * 0.5));
        arrowStageEl.style.transform = `translate3d(${g.x}px, ${g.y}px, 0) rotateZ(${g.roll}deg) rotateX(${g.tiltX}deg) rotateZ(${subtleAngle}deg)`;
      } else {
        arrowStageEl.style.transform = `translate3d(${g.x}px, ${g.y}px, 0) rotateZ(${g.roll}deg) rotateX(${g.tiltX}deg)`;
      }
    }

    // 7. 3D空間浮遊ピン
    if (floatingPin) {
      if (state.isVisibleInScreen && state.isCameraActive) {
        floatingPin.style.display = 'flex';
        floatingPin.style.transform = `translate(${state.screenXPercent * 3.8}px, ${state.screenYPercent * 2.2}px)`;
        const pinTitle = floatingPin.querySelector('.pin-title');
        const pinDist = floatingPin.querySelector('.pin-dist');
        if (pinTitle) pinTitle.textContent = state.destination.name;
        if (pinDist) pinDist.textContent = state.hasArrived ? '到着' : `あと ${state.formattedFinalDistance}`;
      } else {
        floatingPin.style.display = 'none';
      }
    }

    // 8. 2Dレーダーインジケーター
    if (radarIndicator) {
      const rad = (state.relativeAngle - 90) * (Math.PI / 180);
      const radius = 64;
      const x = Math.cos(rad) * radius;
      const y = Math.sin(rad) * radius;
      radarIndicator.style.transform = `translate(${x}px, ${y}px)`;
    }
  },

  showToast(message) {
    const existing = document.querySelector('.cool-toast');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.className = 'cool-toast';
    toast.textContent = message;
    document.body.appendChild(toast);

    setTimeout(() => toast.classList.add('visible'), 10);
    setTimeout(() => {
      toast.classList.remove('visible');
      setTimeout(() => toast.remove(), 300);
    }, 3000);
  }
};

document.addEventListener('DOMContentLoaded', () => {
  window.CoolNaviApp.init();
});
