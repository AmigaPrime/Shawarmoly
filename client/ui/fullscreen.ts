const DISMISSAL_KEY = 'shawarmoly:fullscreen-dismissed:';
const handheld = window.matchMedia(
  '(pointer: coarse) and (max-width: 1024px), (pointer: coarse) and (max-height: 1024px)',
);
const standalone = window.matchMedia('(display-mode: standalone)');

function isStandalone(): boolean {
  return (
    standalone.matches || (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

function supportsFullscreen(): boolean {
  return (
    document.fullscreenEnabled === true &&
    typeof document.documentElement.requestFullscreen === 'function' &&
    typeof document.exitFullscreen === 'function'
  );
}

function isIOS(): boolean {
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

export class FullscreenPrompt {
  private roomCode: string | null = null;
  private readonly dismissedRooms = new Set<string>();

  constructor(
    private readonly root: HTMLElement,
    private readonly onUnavailable: () => void,
  ) {}

  static isAvailable(): boolean {
    return supportsFullscreen() && !isStandalone();
  }

  showForGame(roomCode: string): void {
    if (this.roomCode === roomCode) return;
    this.hide();
    this.roomCode = roomCode;

    if (
      !handheld.matches ||
      document.fullscreenElement ||
      isStandalone() ||
      this.wasDismissed(roomCode)
    ) {
      return;
    }
    const canEnter = supportsFullscreen();
    if (!canEnter && !isIOS()) return;

    this.root.innerHTML = `
      <section class="cartoon-panel fullscreen-prompt" aria-labelledby="fullscreen-prompt-title">
        <div>
          <h2 id="fullscreen-prompt-title">${canEnter ? 'Play fullscreen?' : 'Fullscreen isn’t available here'}</h2>
          <p>${
            canEnter
              ? 'Make more room for the board.'
              : 'In Safari, choose Share → Add to Home Screen, then open the game from there.'
          }</p>
        </div>
        <div class="fullscreen-prompt-actions">
          ${canEnter ? '<button type="button" class="btn btn-sm btn-primary" data-fullscreen-enter>Go fullscreen</button>' : ''}
          <button type="button" class="btn btn-sm btn-cream" data-fullscreen-dismiss>Not now</button>
        </div>
      </section>`;
    this.root.querySelector('[data-fullscreen-enter]')?.addEventListener('click', () => {
      void this.changeFullscreen(true);
    });
    this.root
      .querySelector('[data-fullscreen-dismiss]')
      ?.addEventListener('click', () => this.dismiss());
  }

  hide(): void {
    if (this.roomCode === null) return;
    this.roomCode = null;
    this.root.replaceChildren();
  }

  toggle(): void {
    void this.changeFullscreen(!document.fullscreenElement);
  }

  private wasDismissed(roomCode: string): boolean {
    if (this.dismissedRooms.has(roomCode)) return true;
    try {
      return sessionStorage.getItem(DISMISSAL_KEY + roomCode) === '1';
    } catch {
      return false;
    }
  }

  private dismiss(): void {
    if (this.roomCode === null) return;
    this.dismissedRooms.add(this.roomCode);
    try {
      sessionStorage.setItem(DISMISSAL_KEY + this.roomCode, '1');
    } catch {
      // The in-memory set still avoids repeat prompts when storage is blocked.
    }
    this.root.replaceChildren();
  }

  private async changeFullscreen(enter: boolean): Promise<void> {
    if (!FullscreenPrompt.isAvailable()) {
      this.onUnavailable();
      return;
    }
    if (enter && this.root.firstElementChild) this.dismiss();
    try {
      if (enter) await document.documentElement.requestFullscreen();
      else await document.exitFullscreen();
    } catch {
      this.onUnavailable();
    }
  }
}
