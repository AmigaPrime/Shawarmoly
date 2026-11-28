export interface MizrahiTrack {
  id: string;
  title: string;
  artist: string;
  badge: string;
}

export const MIZRAHI_PLAYLIST: readonly MizrahiTrack[] = [
  {
    id: 'a2Kb4iZ-Nu8',
    title: '90s Mizrahi Nostalgia Set',
    artist: 'סט מזרחית נוסטלגיה שנות ה-90',
    badge: '90s MIX',
  },
  {
    id: 'zf6hoke7qcs',
    title: 'Mizrahi Classics Megamix',
    artist: 'סט להיטים נוסטלגיה מזרחית',
    badge: 'MIX',
  },
  {
    id: 'xo2N_FRlOjk',
    title: 'Old-School Hafla Set',
    artist: 'סט חפלה מזרחית של פעם',
    badge: 'HAFLA',
  },
  {
    id: 'oKLLyDOczbY',
    title: 'Tzlil Meitar (צליל מיתר)',
    artist: 'Eyal Golan • אייל גולן',
    badge: 'CLASSIC',
  },
  {
    id: 'rP_xugs9nzA',
    title: 'Hayiti BeGan Eden (הייתי בגן עדן)',
    artist: 'Sarit Hadad • שרית חדד',
    badge: '1999',
  },
  {
    id: '238KG6mIHFw',
    title: 'Tipat Mazal (טיפת מזל)',
    artist: 'Zehava Ben • זהבה בן',
    badge: '90s ICON',
  },
  {
    id: 'vcpgpEUlKfk',
    title: 'HaPerach BeGani (הפרח בגני)',
    artist: 'Zohar Argov • זוהר ארגוב',
    badge: 'KING',
  },
];

export interface YTPlayerEvent {
  target: YTPlayer;
}

export interface YTOnStateChangeEvent {
  target: YTPlayer;
  data: number;
}

export interface YTOnErrorEvent {
  target: YTPlayer;
  data: number;
}

export interface YTPlayerVars {
  autoplay?: 0 | 1;
  controls?: 0 | 1;
  rel?: 0 | 1;
  modestbranding?: 0 | 1;
  playsinline?: 0 | 1;
  origin?: string;
}

export interface YTPlayerOptions {
  width?: number | string;
  height?: number | string;
  videoId?: string;
  playerVars?: YTPlayerVars;
  events?: {
    onReady?: (event: YTPlayerEvent) => void;
    onStateChange?: (event: YTOnStateChangeEvent) => void;
    onError?: (event: YTOnErrorEvent) => void;
  };
}

export interface YTPlayer {
  playVideo(): void;
  pauseVideo(): void;
  stopVideo(): void;
  loadVideoById(videoId: string): void;
  cueVideoById(videoId: string): void;
  setVolume(volume: number): void;
  getVolume(): number;
  mute(): void;
  unMute(): void;
  isMuted(): boolean;
  getPlayerState(): number;
  destroy(): void;
}

export interface YTNamespace {
  Player: new (element: HTMLElement | string, options: YTPlayerOptions) => YTPlayer;
}

declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

const STORAGE_ENABLED_KEY = 'shawarmoly_radio_enabled';
const STORAGE_VOLUME_KEY = 'shawarmoly_radio_volume';
const STORAGE_TRACK_KEY = 'shawarmoly_radio_track';
const DEFAULT_VOLUME = 32;
const YOUTUBE_API_SRC = 'https://www.youtube.com/iframe_api';
const VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;

const YT_STATE_ENDED = 0;
const YT_STATE_PLAYING = 1;
const YT_STATE_PAUSED = 2;

export function extractYouTubeVideoId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (VIDEO_ID_REGEX.test(trimmed)) {
    return trimmed;
  }

  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }

  const host = url.hostname.toLowerCase().replace(/^(?:www\.|m\.)/, '');
  const segments = url.pathname.split('/').filter(Boolean);

  if (host === 'youtu.be') {
    const id = segments[0] ?? '';
    return VIDEO_ID_REGEX.test(id) ? id : null;
  }

  if (host === 'youtube.com' || host === 'music.youtube.com' || host === 'youtube-nocookie.com') {
    if (url.pathname === '/watch' || url.pathname.startsWith('/watch/')) {
      const id = url.searchParams.get('v')?.trim() ?? '';
      return VIDEO_ID_REGEX.test(id) ? id : null;
    }

    const prefix = segments[0]?.toLowerCase();
    if (prefix === 'embed' || prefix === 'shorts' || prefix === 'live' || prefix === 'v') {
      const id = segments[1] ?? '';
      return VIDEO_ID_REGEX.test(id) ? id : null;
    }
  }

  return null;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function readStorage(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage errors in restricted environments
  }
}

function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_VOLUME;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function normalizeTrackIndex(index: number): number {
  const len = MIZRAHI_PLAYLIST.length;
  if (!Number.isFinite(index)) return 0;
  return ((Math.trunc(index) % len) + len) % len;
}

export class MizrahiRadio {
  private root: HTMLElement;
  private enabled: boolean;
  private volume: number;
  private lastNonZeroVolume: number;
  private trackIndex: number;
  private customTrack: MizrahiTrack | null = null;

  private playing = false;
  private drawerOpen = false;
  private showVideo = false;
  private player: YTPlayer | null = null;
  private playerReady = false;
  private pendingAutoStart = false;
  private gestureUnlocked = false;
  private consecutiveErrors = 0;
  private statusNote = '';
  private disposed = false;

  private widgetEl!: HTMLElement;
  private drawerEl!: HTMLElement;
  private playerShellEl!: HTMLElement;
  private playerMountEl!: HTMLElement;

  private pillPlayBtn!: HTMLButtonElement;
  private pillPlayIconEl!: HTMLElement;
  private pillEqEl!: HTMLElement;
  private pillTrackEl!: HTMLElement;
  private pillDrawerBtn!: HTMLButtonElement;

  private drawerStatusEl!: HTMLElement;
  private drawerPlayBtn!: HTMLButtonElement;
  private videoToggleBtn!: HTMLButtonElement;
  private muteBtn!: HTMLButtonElement;
  private volumeInput!: HTMLInputElement;
  private volumeValEl!: HTMLElement;
  private trackButtons: HTMLButtonElement[] = [];
  private customForm!: HTMLFormElement;
  private customInput!: HTMLInputElement;

  private readonly handleGestureCapture = (event: Event): void => {
    this.removeGestureListeners();
    this.gestureUnlocked = true;

    const target = event.target;
    const isPlayToggleClick =
      event.type === 'pointerdown' &&
      target instanceof Element &&
      target.closest('[data-radio-action="toggle-play"]') !== null;

    if (!isPlayToggleClick && this.enabled) {
      this.startPlaybackWhenReady();
    }
    this.updateUI();
  };

  constructor(root: HTMLElement) {
    this.root = root;

    const storedEnabled = readStorage(STORAGE_ENABLED_KEY);
    this.enabled = storedEnabled === null ? true : storedEnabled !== 'false';

    const storedVolume = readStorage(STORAGE_VOLUME_KEY);
    this.volume = storedVolume === null ? DEFAULT_VOLUME : clampVolume(Number(storedVolume));
    this.lastNonZeroVolume = this.volume > 0 ? this.volume : DEFAULT_VOLUME;

    const storedTrack = readStorage(STORAGE_TRACK_KEY);
    this.trackIndex = storedTrack === null ? 0 : normalizeTrackIndex(Number(storedTrack));

    this.buildDom();
    this.updateUI();
    this.attachGestureListeners();
    this.loadYouTubeApi();
  }

  openTuner(): void {
    this.drawerOpen = true;
    this.updateUI();
    this.drawerEl.querySelector<HTMLButtonElement>('[data-radio-action="close-drawer"]')?.focus();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.removeGestureListeners();
    if (this.player) {
      try {
        this.player.destroy();
      } catch {
        // Ignore teardown errors
      }
      this.player = null;
    }
    this.root.innerHTML = '';
  }

  private getActiveTrack(): MizrahiTrack {
    return this.customTrack ?? MIZRAHI_PLAYLIST[this.trackIndex] ?? MIZRAHI_PLAYLIST[0];
  }

  private buildDom(): void {
    const playlistHtml = MIZRAHI_PLAYLIST.map(
      (track, idx) => `
        <button
          type="button"
          class="radio-track-item"
          data-radio-track="${idx}"
          title="${escapeHtml(track.title)} — ${escapeHtml(track.artist)}"
        >
          <span class="radio-track-badge">${escapeHtml(track.badge)}</span>
          <span class="radio-track-meta">
            <span class="radio-track-title">${escapeHtml(track.title)}</span>
            <span class="radio-track-artist">${escapeHtml(track.artist)}</span>
          </span>
          <span class="radio-track-indicator" aria-hidden="true">♪</span>
        </button>
      `,
    ).join('');

    this.root.innerHTML = `
      <div class="radio-widget">
        <div class="radio-drawer" aria-hidden="true">
          <div class="radio-drawer-head">
            <div class="radio-drawer-brand">
              <span class="radio-station-tag">📻 90s MIZRAHI FM</span>
              <span class="radio-drawer-status"></span>
            </div>
            <button
              type="button"
              class="radio-icon-btn radio-close-btn"
              data-radio-action="close-drawer"
              title="Collapse Radio"
              aria-label="Collapse Radio"
            >
              ✕
            </button>
          </div>

          <div class="radio-player-shell">
            <div class="radio-yt-mount"></div>
          </div>

          <div class="radio-drawer-body">
            <div class="radio-controls-row">
              <button
                type="button"
                class="btn btn-cream btn-sm radio-ctrl-btn"
                data-radio-action="prev"
                title="Previous Track"
                aria-label="Previous Track"
              >
                ⏮
              </button>
              <button
                type="button"
                class="btn btn-saffron btn-sm radio-ctrl-btn radio-ctrl-play"
                data-radio-action="toggle-play"
                title="Play / Pause"
              >
                ▶ Play
              </button>
              <button
                type="button"
                class="btn btn-cream btn-sm radio-ctrl-btn"
                data-radio-action="next"
                title="Next Track"
                aria-label="Next Track"
              >
                ⏭
              </button>
              <button
                type="button"
                class="btn btn-cream btn-sm radio-video-btn"
                data-radio-action="toggle-video"
                title="Show or Hide YouTube Video"
              >
                Show Video 📺
              </button>
            </div>

            <div class="radio-volume-row">
              <button
                type="button"
                class="radio-icon-btn radio-mute-btn"
                data-radio-action="toggle-mute"
                title="Mute / Unmute"
                aria-label="Mute or Unmute Radio"
              >
                🔊
              </button>
              <input
                type="range"
                class="radio-volume-slider"
                min="0"
                max="100"
                step="1"
                value="${this.volume}"
                aria-label="Radio Volume"
              />
              <span class="radio-volume-val">${this.volume}%</span>
            </div>

            <div class="radio-playlist" role="list">
              ${playlistHtml}
            </div>

            <form class="radio-custom-form">
              <input
                type="text"
                class="cartoon-input radio-custom-input"
                placeholder="Paste YouTube URL or ID..."
                aria-label="Custom YouTube URL or Video ID"
                autocomplete="off"
                spellcheck="false"
              />
              <button type="submit" class="btn btn-gold btn-sm radio-custom-play">
                Play
              </button>
            </form>
          </div>
        </div>

        <div class="radio-pill" role="region" aria-label="90s Mizrahi FM Radio">
          <button
            type="button"
            class="radio-pill-play"
            data-radio-action="toggle-play"
            title="Play / Pause 90s Mizrahi FM"
            aria-label="Play or Pause Radio"
          >
            <span class="radio-pill-play-icon">▶</span>
            <span class="radio-eq" aria-hidden="true">
              <span class="radio-eq-bar"></span>
              <span class="radio-eq-bar"></span>
              <span class="radio-eq-bar"></span>
            </span>
          </button>

          <div class="radio-pill-info" data-radio-action="toggle-drawer">
            <div class="radio-pill-station">📻 90s MIZRAHI FM</div>
            <div class="radio-pill-track"></div>
          </div>

          <button
            type="button"
            class="radio-icon-btn radio-pill-next"
            data-radio-action="next"
            title="Next Track"
            aria-label="Next Track"
          >
            ⏭
          </button>

          <button
            type="button"
            class="radio-icon-btn radio-pill-drawer"
            data-radio-action="toggle-drawer"
            title="Open Radio Tuner"
            aria-label="Open Radio Tuner"
            aria-expanded="false"
          >
            🎚️
          </button>
        </div>
      </div>
    `;

    this.widgetEl = this.root.querySelector('.radio-widget') as HTMLElement;
    this.drawerEl = this.root.querySelector('.radio-drawer') as HTMLElement;
    this.playerShellEl = this.root.querySelector('.radio-player-shell') as HTMLElement;
    this.playerMountEl = this.root.querySelector('.radio-yt-mount') as HTMLElement;

    this.pillPlayBtn = this.root.querySelector('.radio-pill-play') as HTMLButtonElement;
    this.pillPlayIconEl = this.root.querySelector('.radio-pill-play-icon') as HTMLElement;
    this.pillEqEl = this.root.querySelector('.radio-eq') as HTMLElement;
    this.pillTrackEl = this.root.querySelector('.radio-pill-track') as HTMLElement;
    this.pillDrawerBtn = this.root.querySelector('.radio-pill-drawer') as HTMLButtonElement;

    this.drawerStatusEl = this.root.querySelector('.radio-drawer-status') as HTMLElement;
    this.drawerPlayBtn = this.root.querySelector('.radio-ctrl-play') as HTMLButtonElement;
    this.videoToggleBtn = this.root.querySelector('.radio-video-btn') as HTMLButtonElement;
    this.muteBtn = this.root.querySelector('.radio-mute-btn') as HTMLButtonElement;
    this.volumeInput = this.root.querySelector('.radio-volume-slider') as HTMLInputElement;
    this.volumeValEl = this.root.querySelector('.radio-volume-val') as HTMLElement;
    this.trackButtons = Array.from(
      this.root.querySelectorAll<HTMLButtonElement>('[data-radio-track]'),
    );
    this.customForm = this.root.querySelector('.radio-custom-form') as HTMLFormElement;
    this.customInput = this.root.querySelector('.radio-custom-input') as HTMLInputElement;

    this.bindEvents();
  }

  private bindEvents(): void {
    this.widgetEl.addEventListener('click', (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;

      const trackBtn = target.closest<HTMLButtonElement>('[data-radio-track]');
      if (trackBtn) {
        const idx = Number(trackBtn.dataset.radioTrack);
        if (Number.isInteger(idx)) {
          this.selectTrack(idx);
        }
        return;
      }

      const actionEl = target.closest<HTMLElement>('[data-radio-action]');
      if (!actionEl) return;

      switch (actionEl.dataset.radioAction) {
        case 'toggle-play':
          this.togglePlay();
          break;
        case 'next':
          this.nextTrack(false);
          break;
        case 'prev':
          this.prevTrack();
          break;
        case 'toggle-drawer':
          this.toggleDrawer();
          break;
        case 'close-drawer':
          if (this.drawerOpen) {
            this.drawerOpen = false;
            this.updateUI();
          }
          break;
        case 'toggle-video':
          this.showVideo = !this.showVideo;
          this.updateUI();
          break;
        case 'toggle-mute':
          this.toggleMuteVolume();
          break;
      }
    });

    this.volumeInput.addEventListener('input', () => {
      this.setVolume(Number(this.volumeInput.value));
    });

    this.customForm.addEventListener('submit', (event) => {
      event.preventDefault();
      this.playCustomUrl(this.customInput.value);
    });
  }

  private attachGestureListeners(): void {
    window.addEventListener('pointerdown', this.handleGestureCapture, { capture: true });
    window.addEventListener('keydown', this.handleGestureCapture, { capture: true });
  }

  private removeGestureListeners(): void {
    window.removeEventListener('pointerdown', this.handleGestureCapture, { capture: true });
    window.removeEventListener('keydown', this.handleGestureCapture, { capture: true });
  }

  private loadYouTubeApi(): void {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return;
    }

    if (window.YT?.Player) {
      this.initPlayer();
      return;
    }

    const prevReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (prevReady) {
        prevReady();
      }
      if (!this.disposed) {
        this.initPlayer();
      }
    };

    const existingScript = document.querySelector<HTMLScriptElement>(
      `script[src="${YOUTUBE_API_SRC}"]`,
    );
    if (!existingScript) {
      const script = document.createElement('script');
      script.src = YOUTUBE_API_SRC;
      script.async = true;
      script.onerror = () => {
        if (this.disposed) return;
        this.statusNote = 'YouTube blocked — try custom URL';
        this.updateUI();
      };
      document.head.appendChild(script);
    }
  }

  private initPlayer(): void {
    if (this.disposed || this.player || !window.YT?.Player) {
      return;
    }

    const active = this.getActiveTrack();
    this.player = new window.YT.Player(this.playerMountEl, {
      width: '240',
      height: '135',
      videoId: active.id,
      playerVars: {
        autoplay: 0,
        controls: 1,
        rel: 0,
        modestbranding: 1,
        playsinline: 1,
        origin: window.location.origin,
      },
      events: {
        onReady: () => {
          if (this.disposed) return;
          this.playerReady = true;
          this.player?.setVolume(this.volume);
          if (this.volume === 0) {
            this.player?.mute();
          }
          if (this.pendingAutoStart && this.enabled) {
            this.pendingAutoStart = false;
            this.startPlaybackWhenReady();
          }
          this.updateUI();
        },
        onStateChange: (event) => {
          if (this.disposed) return;
          if (event.data === YT_STATE_PLAYING) {
            this.playing = true;
            this.consecutiveErrors = 0;
            this.statusNote = '';
            this.updateUI();
          } else if (event.data === YT_STATE_PAUSED) {
            this.playing = false;
            this.updateUI();
          } else if (event.data === YT_STATE_ENDED) {
            this.playing = false;
            this.nextTrack(true);
          }
        },
        onError: () => {
          if (this.disposed) return;
          this.consecutiveErrors += 1;
          if (this.consecutiveErrors < MIZRAHI_PLAYLIST.length) {
            this.statusNote = 'Skipping unavailable track...';
            this.nextTrack(true);
          } else {
            this.playing = false;
            this.pendingAutoStart = false;
            this.statusNote = 'YouTube blocked — try custom URL';
            this.updateUI();
          }
        },
      },
    });
  }

  private startPlaybackWhenReady(): void {
    if (this.disposed) return;
    if (this.player && this.playerReady) {
      this.player.setVolume(this.volume);
      if (this.volume > 0) {
        this.player.unMute();
      }
      this.player.playVideo();
    } else {
      this.pendingAutoStart = true;
    }
  }

  private loadActiveTrack(shouldPlay: boolean): void {
    const active = this.getActiveTrack();
    if (this.player && this.playerReady) {
      if (shouldPlay) {
        this.player.setVolume(this.volume);
        if (this.volume > 0) {
          this.player.unMute();
        }
        this.player.loadVideoById(active.id);
      } else {
        this.player.cueVideoById(active.id);
      }
    } else if (shouldPlay) {
      this.pendingAutoStart = true;
    }
    this.updateUI();
  }

  private togglePlay(): void {
    this.gestureUnlocked = true;
    this.removeGestureListeners();

    if (this.playing) {
      this.enabled = false;
      this.pendingAutoStart = false;
      this.playing = false;
      writeStorage(STORAGE_ENABLED_KEY, 'false');
      this.player?.pauseVideo();
      this.updateUI();
      return;
    }

    const wasBlocked = this.consecutiveErrors >= MIZRAHI_PLAYLIST.length;
    this.enabled = true;
    this.consecutiveErrors = 0;
    this.statusNote = '';
    writeStorage(STORAGE_ENABLED_KEY, 'true');

    if (wasBlocked) {
      this.loadActiveTrack(true);
      return;
    }

    this.startPlaybackWhenReady();
    this.updateUI();
  }

  private selectTrack(index: number): void {
    this.gestureUnlocked = true;
    this.removeGestureListeners();
    this.customTrack = null;
    this.trackIndex = normalizeTrackIndex(index);
    this.consecutiveErrors = 0;
    this.statusNote = '';
    this.enabled = true;
    writeStorage(STORAGE_TRACK_KEY, String(this.trackIndex));
    writeStorage(STORAGE_ENABLED_KEY, 'true');
    this.loadActiveTrack(true);
  }

  private nextTrack(fromAutoOrError: boolean): void {
    if (!fromAutoOrError) {
      this.gestureUnlocked = true;
      this.removeGestureListeners();
      this.consecutiveErrors = 0;
      this.statusNote = '';
      this.enabled = true;
      writeStorage(STORAGE_ENABLED_KEY, 'true');
    }
    this.customTrack = null;
    this.trackIndex = normalizeTrackIndex(this.trackIndex + 1);
    writeStorage(STORAGE_TRACK_KEY, String(this.trackIndex));
    this.loadActiveTrack(this.enabled);
  }

  private prevTrack(): void {
    this.gestureUnlocked = true;
    this.removeGestureListeners();
    this.customTrack = null;
    this.trackIndex = normalizeTrackIndex(this.trackIndex - 1);
    this.consecutiveErrors = 0;
    this.statusNote = '';
    this.enabled = true;
    writeStorage(STORAGE_TRACK_KEY, String(this.trackIndex));
    writeStorage(STORAGE_ENABLED_KEY, 'true');
    this.loadActiveTrack(true);
  }

  private setVolume(nextVolume: number): void {
    const clamped = clampVolume(nextVolume);
    this.volume = clamped;
    if (clamped > 0) {
      this.lastNonZeroVolume = clamped;
    }
    writeStorage(STORAGE_VOLUME_KEY, String(clamped));
    if (this.player && this.playerReady) {
      this.player.setVolume(clamped);
      if (clamped === 0) {
        this.player.mute();
      } else {
        this.player.unMute();
      }
    }
    this.updateUI();
  }

  private toggleMuteVolume(): void {
    if (this.volume > 0) {
      this.lastNonZeroVolume = this.volume;
      this.setVolume(0);
    } else {
      this.setVolume(this.lastNonZeroVolume || DEFAULT_VOLUME);
    }
  }

  private toggleDrawer(): void {
    this.drawerOpen = !this.drawerOpen;
    this.updateUI();
  }

  private playCustomUrl(rawInput: string): void {
    const videoId = extractYouTubeVideoId(rawInput);
    if (!videoId) {
      this.statusNote = 'Invalid YouTube URL or 11-char ID';
      this.updateUI();
      return;
    }

    this.gestureUnlocked = true;
    this.removeGestureListeners();
    this.customTrack = {
      id: videoId,
      title: `Custom Stream (${videoId})`,
      artist: 'YouTube Custom URL',
      badge: 'CUSTOM',
    };
    this.consecutiveErrors = 0;
    this.statusNote = '';
    this.enabled = true;
    writeStorage(STORAGE_ENABLED_KEY, 'true');
    this.loadActiveTrack(true);
  }

  private getStatusSubtitle(): string {
    if (this.statusNote) {
      return this.statusNote;
    }
    if (this.playing) {
      return this.volume === 0 ? 'Playing (Muted)' : 'On Air • Live 90s FM';
    }
    if (!this.enabled) {
      return 'Paused • Press ▶ to play';
    }
    if (!this.gestureUnlocked) {
      return 'Tap anywhere or ▶ to tune in';
    }
    return this.playerReady ? 'Ready • Press ▶ to play' : 'Tuning FM signal...';
  }

  private updateUI(): void {
    const active = this.getActiveTrack();

    this.drawerEl.classList.toggle('is-open', this.drawerOpen);
    this.drawerEl.setAttribute('aria-hidden', String(!this.drawerOpen));
    this.pillDrawerBtn.setAttribute('aria-expanded', String(this.drawerOpen));
    this.pillDrawerBtn.classList.toggle('is-active', this.drawerOpen);

    this.playerShellEl.classList.toggle('is-visible', this.drawerOpen && this.showVideo);
    this.videoToggleBtn.classList.toggle('is-active', this.showVideo);
    this.videoToggleBtn.textContent = this.showVideo ? 'Hide Video 📺' : 'Show Video 📺';

    this.pillPlayBtn.classList.toggle('is-playing', this.playing);
    this.pillPlayIconEl.textContent = this.playing ? '⏸' : '▶';
    this.pillEqEl.classList.toggle('is-active', this.playing);
    this.pillTrackEl.textContent = active.title;
    this.pillTrackEl.title = `${active.title} — ${active.artist}`;

    this.drawerPlayBtn.textContent = this.playing ? '⏸ Pause' : '▶ Play';
    this.drawerStatusEl.textContent = this.getStatusSubtitle();
    this.drawerStatusEl.classList.toggle(
      'is-error',
      this.statusNote.includes('blocked') || this.statusNote.includes('Invalid'),
    );

    if (document.activeElement !== this.volumeInput) {
      this.volumeInput.value = String(this.volume);
    }
    this.volumeValEl.textContent = `${this.volume}%`;
    this.muteBtn.textContent = this.volume === 0 ? '🔇' : this.volume < 45 ? '🔉' : '🔊';

    for (const btn of this.trackButtons) {
      const idx = Number(btn.dataset.radioTrack);
      const isSelected = this.customTrack === null && idx === this.trackIndex;
      btn.classList.toggle('is-active', isSelected);
      btn.classList.toggle('is-playing', isSelected && this.playing);
    }
  }
}
