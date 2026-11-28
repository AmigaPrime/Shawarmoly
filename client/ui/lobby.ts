import {
  CURRENCY_SYMBOL,
  DEFAULT_GAME_ROUNDS,
  DEFAULT_STARTING_CASH,
  MAX_GAME_ROUNDS,
  MAX_PLAYERS,
  MIN_GAME_ROUNDS,
  MIN_PLAYERS,
  PIECE_CATALOG,
} from '../../shared/constants';
import type { GameSettings, GameState, PieceId } from '../../shared/types';

export interface LobbyCallbacks {
  onCreateRoom(name: string, piece: PieceId, settings: Partial<GameSettings>): void;
  onJoinRoom(code: string, name: string, piece: PieceId): void;
  onSelectPiece(piece: PieceId): void;
  onToggleReady(ready: boolean): void;
  onUpdateSettings(settings: Partial<GameSettings>): void;
  onAddBot(): void;
  onRemoveBot(botId: string): void;
  onStartGame(): void;
  onLeaveRoom(): void;
}

const DEFAULT_CHEF_NAMES = [
  'Chef Amba',
  'King Laffa',
  'Bamba Boss',
  'Shuk Master',
  'Toum Tycoon',
  'Pita Legend',
  'Skhug Ninja',
  'Krembo Kid',
];

const STORAGE_NAME_KEY = 'shawarmoly_chef_name';

function roundLimitField(id: string, selected: number, disabled = false): string {
  const options = [];
  for (let rounds = MIN_GAME_ROUNDS; rounds <= MAX_GAME_ROUNDS; rounds++) {
    options.push(
      `<option value="${rounds}"${rounds === selected ? ' selected' : ''}>${rounds}</option>`,
    );
  }
  return `
    <div>
      <label class="field-label" for="${id}">Rounds</label>
      <select id="${id}" class="cartoon-input round-limit-select"${disabled ? ' disabled' : ''}>
        ${options.join('')}
      </select>
    </div>
  `;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getDefaultChefName(): string {
  try {
    const saved = localStorage.getItem(STORAGE_NAME_KEY);
    if (saved?.trim()) {
      return saved.trim().slice(0, 20);
    }
  } catch {
    // Ignore storage access errors
  }
  const idx = Math.floor(Math.random() * DEFAULT_CHEF_NAMES.length);
  return DEFAULT_CHEF_NAMES[idx];
}

export class LobbyView {
  private root: HTMLElement;
  private callbacks: LobbyCallbacks;

  private mode: 'hidden' | 'landing' | 'restoring' | 'waiting' = 'hidden';
  private activeTab: 'create' | 'join' = 'create';
  private chefName: string = getDefaultChefName();
  private selectedPiece: PieceId = 'chef-hat';
  private roomCodeInput = '';
  private createSettings: GameSettings = {
    roundLimit: DEFAULT_GAME_ROUNDS,
    startingCash: DEFAULT_STARTING_CASH,
    freeParkingPot: true,
    doubleGoBonus: false,
    roguelikeMode: true,
  };

  private errorMsg: string | null = null;
  private connecting = false;
  private lastState: GameState | null = null;
  private lastPlayerId: string | null = null;
  private copiedInvite = false;

  // Persistent landing elements so typing never loses focus
  private landingNameInput: HTMLInputElement | null = null;
  private landingCodeInput: HTMLInputElement | null = null;
  private landingErrorBox: HTMLElement | null = null;
  private landingSubmitButtons: HTMLButtonElement[] = [];

  constructor(root: HTMLElement, invitedRoom: string | undefined, callbacks: LobbyCallbacks) {
    this.root = root;
    this.callbacks = callbacks;
    if (invitedRoom) {
      this.roomCodeInput = invitedRoom;
      this.activeTab = 'join';
    }
  }

  render(state: GameState | null, playerId: string | null, restoringRoomCode: string | null): void {
    const previousRoomCode = this.lastState?.roomCode;
    this.lastState = state;
    this.lastPlayerId = playerId;

    if (state !== null && state.status !== 'lobby') {
      if (this.mode !== 'hidden') {
        this.mode = 'hidden';
        this.root.innerHTML = '';
        this.root.classList.add('is-hidden');
        this.clearLandingRefs();
      }
      return;
    }

    this.root.classList.remove('is-hidden');

    if (!state && restoringRoomCode) {
      if (this.mode !== 'restoring') {
        this.mode = 'restoring';
        this.clearLandingRefs();
        this.root.innerHTML = `
          <div class="lobby-backdrop">
            <div class="lobby-shell lobby-shell-restoring is-entering" role="status">
              <strong>Resuming kitchen ${escapeHtml(restoringRoomCode)}…</strong>
              <p class="lobby-tagline">Reconnecting to your seat.</p>
            </div>
          </div>
        `;
      }
      return;
    }

    if (state === null) {
      if (this.mode !== 'landing') {
        this.mountLanding();
      } else {
        this.syncLandingDynamic();
      }
      return;
    }

    // Waiting Room (state.status === 'lobby')
    const entering = this.mode !== 'waiting' || state.roomCode !== previousRoomCode;
    this.mode = 'waiting';
    this.clearLandingRefs();
    this.renderWaitingRoom(state, playerId, entering);
  }

  setError(msg: string | null): void {
    this.errorMsg = msg;
    if (this.mode === 'landing') {
      this.syncLandingError();
    } else if (this.mode === 'waiting' && this.lastState) {
      this.renderWaitingRoom(this.lastState, this.lastPlayerId);
    }
  }

  setConnecting(connecting: boolean): void {
    this.connecting = connecting;
    if (this.mode === 'landing') {
      this.syncLandingButtons();
    } else if (this.mode === 'waiting' && this.lastState) {
      this.renderWaitingRoom(this.lastState, this.lastPlayerId);
    }
  }

  private clearLandingRefs(): void {
    this.landingNameInput = null;
    this.landingCodeInput = null;
    this.landingErrorBox = null;
    this.landingSubmitButtons = [];
  }

  private saveChefName(name: string): void {
    this.chefName = name;
    try {
      localStorage.setItem(STORAGE_NAME_KEY, name);
    } catch {
      // Ignore storage errors
    }
  }

  private mountLanding(): void {
    this.mode = 'landing';
    this.root.innerHTML = `
      <div class="lobby-backdrop">
        <div class="lobby-shell lobby-shell-landing is-entering">
          <div class="lobby-hero">
            <h1 class="lobby-logo">🥙 SHAWARMOLY</h1>
            <p class="lobby-subtitle">SHAWARMA WARS • ISRAEL 90s EDITION</p>
            <p class="lobby-tagline">Rule the Shuk, Stack Pita Bastas &amp; Conquer the Spit! (Up to 8 Chefs Online)</p>
          </div>
          <div id="lobby-error-slot"></div>
          <div class="lobby-grid">
            <div class="lobby-section">
              <h2 class="lobby-section-title">👨‍🍳 Chef Identity &amp; Mascot</h2>
              <label class="field-label" for="lobby-chef-name">Chef Name</label>
              <input
                id="lobby-chef-name"
                class="cartoon-input"
                type="text"
                maxlength="20"
                placeholder="Enter your chef name..."
              />
              <div class="lobby-piece-field" style="margin-top: 14px;">
                <span class="field-label">Pick Your 3D Kitchen Token</span>
                <div class="piece-grid" id="lobby-piece-grid"></div>
              </div>
            </div>

            <div class="lobby-section">
              <div class="lobby-tabs">
                <button type="button" class="lobby-tab" data-tab="create">🔥 Host Kitchen</button>
                <button type="button" class="lobby-tab" data-tab="join">🚪 Join Kitchen</button>
              </div>
              <div id="lobby-tab-create">
                <div class="settings-row">
                  <div class="settings-match-length">
                    <div>
                      <span class="field-label">Starting Cash</span>
                      <div class="pill-group" id="landing-cash-pills">
                        <button type="button" class="pill-choice" data-cash="1500">${CURRENCY_SYMBOL}1,500</button>
                        <button type="button" class="pill-choice" data-cash="2000">${CURRENCY_SYMBOL}2,000</button>
                        <button type="button" class="pill-choice" data-cash="2500">${CURRENCY_SYMBOL}2,500</button>
                      </div>
                    </div>
                    ${roundLimitField('landing-round-limit', this.createSettings.roundLimit)}
                  </div>
                  <label class="toggle-line">
                    <span>🥭 Free Amba &amp; Chips Pot (Taxes go to pot!)</span>
                    <input type="checkbox" id="landing-pot-toggle" />
                  </label>
                  <label class="toggle-line">
                    <span>✨ Double Tahana Merkazit GO (${CURRENCY_SYMBOL}400 exact land)</span>
                    <input type="checkbox" id="landing-go-toggle" />
                  </label>
                  <label class="toggle-line toggle-line-roguelike">
                    <span>⚡ Hades Roguelike Mode (God Boons &amp; Hafla Heat)</span>
                    <input type="checkbox" id="landing-roguelike-toggle" />
                  </label>
                </div>
                <button type="button" id="btn-create-room" class="btn btn-primary btn-lg" style="width: 100%;">
                  🍳 Open New Kitchen Room
                </button>
              </div>

              <div id="lobby-tab-join">
                <label class="field-label" for="lobby-room-code">4-Letter Room Code</label>
                <input
                  id="lobby-room-code"
                  class="cartoon-input room-code-input"
                  type="text"
                  autocapitalize="characters"
                  autocomplete="off"
                  spellcheck="false"
                  maxlength="4"
                  placeholder="AMBA"
                />
                <p style="margin: 10px 0 14px; font-size: 0.84rem; font-weight: 700; color: var(--espresso-soft);">
                  Use the host's invite link or room code. You can join a game already in progress if there's an open seat.
                </p>
                <button type="button" id="btn-join-room" class="btn btn-saffron btn-lg" style="width: 100%;">
                  🛵 Join Kitchen Room
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    this.landingNameInput = this.root.querySelector<HTMLInputElement>('#lobby-chef-name');
    this.landingCodeInput = this.root.querySelector<HTMLInputElement>('#lobby-room-code');
    this.landingErrorBox = this.root.querySelector<HTMLElement>('#lobby-error-slot');
    const createBtn = this.root.querySelector<HTMLButtonElement>('#btn-create-room');
    const joinBtn = this.root.querySelector<HTMLButtonElement>('#btn-join-room');
    this.landingSubmitButtons = [createBtn, joinBtn].filter(
      (b): b is HTMLButtonElement => b !== null,
    );

    if (this.landingNameInput) {
      this.landingNameInput.value = this.chefName;
      this.landingNameInput.addEventListener('input', (e) => {
        const val = (e.target as HTMLInputElement).value;
        this.saveChefName(val);
      });
    }

    if (this.landingCodeInput) {
      this.landingCodeInput.value = this.roomCodeInput;
      this.landingCodeInput.addEventListener('input', (e) => {
        const input = e.target as HTMLInputElement;
        const cleaned = input.value
          .toUpperCase()
          .replace(/[^A-Z0-9]/g, '')
          .slice(0, 4);
        if (input.value !== cleaned) {
          input.value = cleaned;
        }
        this.roomCodeInput = cleaned;
      });
      this.landingCodeInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          this.handleJoinSubmit();
        }
      });
    }

    const pieceGrid = this.root.querySelector<HTMLElement>('#lobby-piece-grid');
    if (pieceGrid) {
      pieceGrid.innerHTML = PIECE_CATALOG.map(
        (p) => `
          <button type="button" class="piece-card" data-piece="${p.id}">
            <span class="piece-swatch" style="background: ${p.color};">${p.emoji}</span>
            <span class="piece-name">${escapeHtml(p.name)}</span>
          </button>
        `,
      ).join('');
      for (const btn of pieceGrid.querySelectorAll<HTMLButtonElement>('[data-piece]')) {
        btn.addEventListener('click', () => {
          const id = btn.dataset.piece as PieceId | undefined;
          if (id) {
            this.selectedPiece = id;
            this.syncLandingDynamic();
          }
        });
      }
    }

    for (const tabBtn of this.root.querySelectorAll<HTMLButtonElement>('[data-tab]')) {
      tabBtn.addEventListener('click', () => {
        const tab = tabBtn.dataset.tab as 'create' | 'join';
        this.activeTab = tab;
        this.syncLandingDynamic();
      });
    }

    for (const btn of this.root.querySelectorAll<HTMLButtonElement>(
      '#landing-cash-pills [data-cash]',
    )) {
      btn.addEventListener('click', () => {
        const cash = Number(btn.dataset.cash);
        if (Number.isFinite(cash) && cash > 0) {
          this.createSettings.startingCash = cash;
          this.syncLandingDynamic();
        }
      });
    }

    const roundLimit = this.root.querySelector<HTMLSelectElement>('#landing-round-limit');
    roundLimit?.addEventListener('change', () => {
      this.createSettings.roundLimit = Number(roundLimit.value);
    });

    const potToggle = this.root.querySelector<HTMLInputElement>('#landing-pot-toggle');
    if (potToggle) {
      potToggle.checked = this.createSettings.freeParkingPot;
      potToggle.addEventListener('change', () => {
        this.createSettings.freeParkingPot = potToggle.checked;
      });
    }

    const goToggle = this.root.querySelector<HTMLInputElement>('#landing-go-toggle');
    if (goToggle) {
      goToggle.checked = this.createSettings.doubleGoBonus;
      goToggle.addEventListener('change', () => {
        this.createSettings.doubleGoBonus = goToggle.checked;
      });
    }

    const roguelikeToggle = this.root.querySelector<HTMLInputElement>('#landing-roguelike-toggle');
    if (roguelikeToggle) {
      roguelikeToggle.checked = this.createSettings.roguelikeMode;
      roguelikeToggle.addEventListener('change', () => {
        this.createSettings.roguelikeMode = roguelikeToggle.checked;
      });
    }

    createBtn?.addEventListener('click', () => {
      const name = (this.landingNameInput?.value ?? this.chefName).trim() || getDefaultChefName();
      this.saveChefName(name);
      this.errorMsg = null;
      this.callbacks.onCreateRoom(name, this.selectedPiece, { ...this.createSettings });
    });

    joinBtn?.addEventListener('click', () => this.handleJoinSubmit());

    this.syncLandingDynamic();
  }

  private handleJoinSubmit(): void {
    if (this.connecting) return;
    const name = (this.landingNameInput?.value ?? this.chefName).trim() || getDefaultChefName();
    const code = (this.landingCodeInput?.value ?? this.roomCodeInput).trim().toUpperCase();
    this.saveChefName(name);
    if (code.length < 4) {
      this.setError('Please enter a 4-letter kitchen room code!');
      return;
    }
    this.errorMsg = null;
    this.callbacks.onJoinRoom(code, name, this.selectedPiece);
  }

  private syncLandingDynamic(): void {
    for (const btn of this.root.querySelectorAll<HTMLButtonElement>(
      '#lobby-piece-grid [data-piece]',
    )) {
      btn.classList.toggle('is-selected', btn.dataset.piece === this.selectedPiece);
    }

    for (const btn of this.root.querySelectorAll<HTMLButtonElement>('[data-tab]')) {
      btn.classList.toggle('is-active', btn.dataset.tab === this.activeTab);
    }

    const createPanel = this.root.querySelector<HTMLElement>('#lobby-tab-create');
    const joinPanel = this.root.querySelector<HTMLElement>('#lobby-tab-join');
    createPanel?.classList.toggle('is-hidden', this.activeTab !== 'create');
    joinPanel?.classList.toggle('is-hidden', this.activeTab !== 'join');

    for (const btn of this.root.querySelectorAll<HTMLButtonElement>(
      '#landing-cash-pills [data-cash]',
    )) {
      btn.classList.toggle(
        'is-active',
        Number(btn.dataset.cash) === this.createSettings.startingCash,
      );
    }

    this.syncLandingError();
    this.syncLandingButtons();
  }

  private syncLandingError(): void {
    if (!this.landingErrorBox) return;
    if (!this.errorMsg) {
      this.landingErrorBox.innerHTML = '';
      return;
    }
    this.landingErrorBox.innerHTML = `
      <div class="lobby-error">
        <span>⚠️ ${escapeHtml(this.errorMsg)}</span>
        <button type="button" class="btn btn-sm btn-cream" id="btn-dismiss-lobby-err">✕</button>
      </div>
    `;
    this.landingErrorBox
      .querySelector('#btn-dismiss-lobby-err')
      ?.addEventListener('click', () => this.setError(null));
  }

  private syncLandingButtons(): void {
    for (const btn of this.landingSubmitButtons) {
      btn.disabled = this.connecting;
    }
  }

  private renderWaitingRoom(state: GameState, playerId: string | null, entering = false): void {
    let shell = entering ? null : this.root.querySelector<HTMLElement>('.lobby-shell-waiting');
    if (!shell) {
      const backdrop = document.createElement('div');
      backdrop.className = 'lobby-backdrop';
      shell = document.createElement('div');
      shell.className = 'lobby-shell lobby-shell-waiting is-entering';
      backdrop.append(shell);
      this.root.replaceChildren(backdrop);
    }
    const shellScroll = shell.scrollTop;
    const contentScroll = shell.querySelector<HTMLElement>('.waiting-content')?.scrollTop ?? 0;
    const roundLimitHadFocus = document.activeElement === shell.querySelector('#wait-round-limit');
    const me = state.players.find((p) => p.id === playerId) ?? null;
    const isHost = Boolean(playerId && state.hostId === playerId);
    const takenPieces = new Set(state.players.filter((p) => p.id !== playerId).map((p) => p.piece));
    const canStart = isHost && state.players.length >= MIN_PLAYERS && !this.connecting;

    const seatsHtml: string[] = [];
    for (let i = 0; i < MAX_PLAYERS; i++) {
      const p = state.players[i];
      if (!p) {
        seatsHtml.push(`
          <div class="seat-card is-empty">
            <span>🍽️ Open Seat ${i + 1}</span>
          </div>
        `);
        continue;
      }
      const pieceDef = PIECE_CATALOG.find((x) => x.id === p.piece) ?? PIECE_CATALOG[0];
      const isSeatHost = p.id === state.hostId;
      const isMe = p.id === playerId;
      seatsHtml.push(`
        <div class="seat-card ${isMe ? 'is-me' : ''}">
          ${
            isHost && p.isBot
              ? `<button type="button" class="seat-remove" data-remove-bot="${escapeHtml(p.id)}" title="Remove Bot">×</button>`
              : ''
          }
          <div class="seat-top">
            <span class="seat-avatar" style="background: ${p.color};">${pieceDef.emoji}</span>
            <div style="min-width: 0; flex: 1;">
              <div class="seat-name">${escapeHtml(p.name)}${isMe ? ' (You)' : ''}</div>
              <div style="font-size: 0.74rem; font-weight: 700; color: var(--espresso-soft);">
                ${escapeHtml(pieceDef.name)}
              </div>
            </div>
          </div>
          <div class="seat-badges">
            ${isSeatHost ? '<span class="badge badge-host">👑 Host</span>' : ''}
            ${p.isBot ? '<span class="badge badge-bot">🤖 AI Chef</span>' : ''}
            ${!p.connected && !p.isBot ? '<span class="badge badge-offline">Offline</span>' : ''}
            ${p.ready ? '<span class="badge badge-ready">✓ Ready</span>' : '<span class="badge">Waiting</span>'}
          </div>
        </div>
      `);
    }

    const piecePickerHtml = PIECE_CATALOG.map((piece) => {
      const isMine = me?.piece === piece.id;
      const isTaken = takenPieces.has(piece.id);
      return `
        <button
          type="button"
          class="piece-card ${isMine ? 'is-selected' : ''}"
          data-switch-piece="${piece.id}"
          ${isTaken ? 'disabled title="Taken by another chef"' : ''}
        >
          <span class="piece-swatch" style="background: ${piece.color};">${piece.emoji}</span>
          <span class="piece-name">${escapeHtml(piece.name)}</span>
        </button>
      `;
    }).join('');

    const errorHtml = this.errorMsg
      ? `<div class="lobby-error">
          <span>⚠️ ${escapeHtml(this.errorMsg)}</span>
          <button type="button" class="btn btn-sm btn-cream" id="btn-dismiss-wait-err">✕</button>
        </div>`
      : '';

    shell.innerHTML = `
          <div class="waiting-content">
          <div class="waiting-header">
            <div style="display: flex; align-items: center; gap: 12px; flex-wrap: wrap;">
              <div class="room-code-pill">
                <span style="font-weight: 800; font-size: 0.82rem; color: var(--espresso-soft);">ROOM</span>
                <span class="room-code-digits">${escapeHtml(state.roomCode)}</span>
              </div>
              <button type="button" class="btn btn-gold btn-sm" id="btn-copy-invite">
                ${this.copiedInvite ? '✓ Invite Copied!' : '🔗 Copy Invite Link'}
              </button>
            </div>
            <div style="display: flex; align-items: center; gap: 8px;">
              <span class="badge">${state.players.length} / ${MAX_PLAYERS} Chefs</span>
              <button type="button" class="btn btn-cream btn-sm" id="btn-leave-lobby">🚪 Leave</button>
            </div>
          </div>

          ${errorHtml}

          <div class="roster-grid">${seatsHtml.join('')}</div>

          <div class="lobby-grid">
            <div class="lobby-section">
              <div class="waiting-mascot-header" style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px;">
                <h3 class="lobby-section-title" style="margin: 0;">🎭 Switch Mascot</h3>
                ${
                  isHost && state.players.length < MAX_PLAYERS
                    ? `<button type="button" class="btn btn-teal btn-sm" id="btn-add-bot">+ Add AI Chef Bot</button>`
                    : ''
                }
              </div>
              <div class="piece-grid">${piecePickerHtml}</div>
            </div>

            <div class="lobby-section">
              <h3 class="lobby-section-title">⚙️ Kitchen Rules ${isHost ? '' : '(Host Only)'}</h3>
              <div class="settings-row">
                <div class="settings-match-length">
                  <div>
                    <span class="field-label">Starting Cash</span>
                    <div class="pill-group">
                      ${[1500, 2000, 2500]
                        .map(
                          (cash) => `
                          <button
                            type="button"
                            class="pill-choice ${state.settings.startingCash === cash ? 'is-active' : ''}"
                            data-setting-cash="${cash}"
                            ${isHost ? '' : 'disabled'}
                          >${CURRENCY_SYMBOL}${cash.toLocaleString()}</button>
                        `,
                        )
                        .join('')}
                    </div>
                  </div>
                  ${roundLimitField('wait-round-limit', state.settings.roundLimit, !isHost)}
                </div>
                <label class="toggle-line">
                  <span>🥭 Free Amba &amp; Chips Pot</span>
                  <input
                    type="checkbox"
                    id="wait-pot-toggle"
                    ${state.settings.freeParkingPot ? 'checked' : ''}
                    ${isHost ? '' : 'disabled'}
                  />
                </label>
                <label class="toggle-line">
                  <span>✨ Double Tahana Merkazit GO (${CURRENCY_SYMBOL}400)</span>
                  <input
                    type="checkbox"
                    id="wait-go-toggle"
                    ${state.settings.doubleGoBonus ? 'checked' : ''}
                    ${isHost ? '' : 'disabled'}
                  />
                </label>
                <label class="toggle-line toggle-line-roguelike">
                  <span>⚡ Hades Roguelike Mode (God Boons &amp; Hafla Heat)</span>
                  <input
                    type="checkbox"
                    id="wait-roguelike-toggle"
                    ${state.settings.roguelikeMode ? 'checked' : ''}
                    ${isHost ? '' : 'disabled'}
                  />
                </label>
              </div>
            </div>
          </div>
          </div>

          <div class="waiting-footer">
            <button type="button" class="btn ${me?.ready ? 'btn-gold' : 'btn-cream'} btn-lg" id="btn-toggle-ready">
              ${me?.ready ? '✓ Ready! (Click to Unready)' : '✋ Mark Ready'}
            </button>

            ${
              isHost
                ? `<button type="button" class="btn btn-primary btn-lg" id="btn-start-game" ${canStart ? '' : 'disabled'}>
                    🚀 START SHAWARMA EMPIRE!
                  </button>`
                : `<div class="hud-pill" style="box-shadow: 0 3px 0 var(--espresso);">
                    ⏳ Waiting for Host to fire up the grill...
                  </div>`
            }
          </div>
    `;

    const content = shell.querySelector<HTMLElement>('.waiting-content');
    if (shellScroll) shell.scrollTop = shellScroll;
    if (contentScroll && content) content.scrollTop = contentScroll;

    this.root
      .querySelector('#btn-dismiss-wait-err')
      ?.addEventListener('click', () => this.setError(null));

    this.root.querySelector('#btn-copy-invite')?.addEventListener('click', () => {
      const url = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(state.roomCode)}`;
      navigator.clipboard?.writeText(url).catch(() => {});
      this.copiedInvite = true;
      this.renderWaitingRoom(state, playerId);
      setTimeout(() => {
        this.copiedInvite = false;
        if (this.mode === 'waiting' && this.lastState) {
          this.renderWaitingRoom(this.lastState, this.lastPlayerId);
        }
      }, 1800);
    });

    this.root.querySelector('#btn-leave-lobby')?.addEventListener('click', () => {
      this.callbacks.onLeaveRoom();
    });

    this.root.querySelector('#btn-add-bot')?.addEventListener('click', () => {
      this.callbacks.onAddBot();
    });

    for (const btn of this.root.querySelectorAll<HTMLButtonElement>('[data-remove-bot]')) {
      btn.addEventListener('click', () => {
        const botId = btn.dataset.removeBot;
        if (botId) this.callbacks.onRemoveBot(botId);
      });
    }

    for (const btn of this.root.querySelectorAll<HTMLButtonElement>('[data-switch-piece]')) {
      btn.addEventListener('click', () => {
        const piece = btn.dataset.switchPiece as PieceId | undefined;
        if (piece) this.callbacks.onSelectPiece(piece);
      });
    }

    for (const btn of this.root.querySelectorAll<HTMLButtonElement>('[data-setting-cash]')) {
      btn.addEventListener('click', () => {
        const cash = Number(btn.dataset.settingCash);
        if (isHost && Number.isFinite(cash)) {
          this.callbacks.onUpdateSettings({ startingCash: cash });
        }
      });
    }

    const roundLimit = shell.querySelector<HTMLSelectElement>('#wait-round-limit');
    if (isHost && roundLimit) {
      roundLimit.addEventListener('change', () => {
        this.callbacks.onUpdateSettings({ roundLimit: Number(roundLimit.value) });
      });
      if (roundLimitHadFocus) roundLimit.focus({ preventScroll: true });
    }

    this.root
      .querySelector<HTMLInputElement>('#wait-pot-toggle')
      ?.addEventListener('change', (e) => {
        if (isHost) {
          this.callbacks.onUpdateSettings({
            freeParkingPot: (e.target as HTMLInputElement).checked,
          });
        }
      });

    this.root
      .querySelector<HTMLInputElement>('#wait-go-toggle')
      ?.addEventListener('change', (e) => {
        if (isHost) {
          this.callbacks.onUpdateSettings({
            doubleGoBonus: (e.target as HTMLInputElement).checked,
          });
        }
      });

    this.root
      .querySelector<HTMLInputElement>('#wait-roguelike-toggle')
      ?.addEventListener('change', (e) => {
        if (isHost) {
          this.callbacks.onUpdateSettings({
            roguelikeMode: (e.target as HTMLInputElement).checked,
          });
        }
      });

    this.root.querySelector('#btn-toggle-ready')?.addEventListener('click', () => {
      this.callbacks.onToggleReady(!(me?.ready ?? false));
    });

    this.root.querySelector('#btn-start-game')?.addEventListener('click', () => {
      this.callbacks.onStartGame();
    });
  }
}
