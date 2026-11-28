import '../doubles-wheel.css';

import { DOUBLES_WHEEL_OPTIONS } from '../../shared/doublesWheel';
import type { DoublesWheelResult } from '../../shared/types';

const SVG_NS = 'http://www.w3.org/2000/svg';
const SPIN_MS = 1400;
const RESULT_MS = 4000;
const UNOBSTRUCTED_RESULT_MS = 1200;
const WEDGE_DEGREES = 360 / DOUBLES_WHEEL_OPTIONS.length;
const CENTER = 80;
const RADIUS = 69;

function rimPoint(degrees: number): string {
  const radians = (degrees * Math.PI) / 180;
  return `${CENTER + RADIUS * Math.sin(radians)} ${CENTER - RADIUS * Math.cos(radians)}`;
}

function signedCash(amount: number): string {
  const sign = amount > 0 ? '+' : amount < 0 ? '−' : '';
  return `${sign}₪${Math.abs(amount)}`;
}

export class DoublesWheelView {
  private readonly root: HTMLElement;
  private readonly disc: SVGSVGElement;
  private readonly chef: HTMLElement;
  private readonly label: HTMLElement;
  private readonly payout: HTMLElement;
  private readonly cap: HTMLElement;
  private readonly announcement: HTMLElement;
  private readonly slices: SVGGElement[] = [];
  private readonly entries: HTMLLIElement[] = [];
  private readonly reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  private animation: Animation | null = null;
  private timer: number | null = null;
  private selectedIndex: number | null = null;

  constructor(private readonly onPresented: () => void) {
    this.root = document.createElement('section');
    this.root.id = 'doubles-wheel';
    this.root.className = 'doubles-wheel';
    this.root.hidden = true;
    this.root.setAttribute('aria-labelledby', 'doubles-wheel-title');
    this.root.innerHTML = `
      <header class="doubles-wheel__header">
        <h2 id="doubles-wheel-title">Doubles Wheel</h2>
        <span class="doubles-wheel__station">Shuk TV · ’96</span>
      </header>
      <div class="doubles-wheel__board">
        <div class="doubles-wheel__dial" aria-hidden="true">
          <svg class="doubles-wheel__disc" viewBox="0 0 160 160">
            <circle class="doubles-wheel__rim" cx="80" cy="80" r="77" />
            <g class="doubles-wheel__slices"></g>
            <circle class="doubles-wheel__hub" cx="80" cy="80" r="19" />
            <path class="doubles-wheel__hub-bolt" d="m82 67-11 14h8l-2 12 12-16h-9z" />
          </svg>
          <svg class="doubles-wheel__pointer" viewBox="0 0 26 26">
            <path d="M2 3h22L13 24z" />
          </svg>
        </div>
        <ol class="doubles-wheel__legend" aria-label="Wheel outcomes" role="list"></ol>
      </div>
      <div class="doubles-wheel__result">
        <div class="doubles-wheel__result-copy">
          <span class="doubles-wheel__chef" dir="auto"></span>
          <strong class="doubles-wheel__label"></strong>
        </div>
        <div class="doubles-wheel__cash">
          <strong class="doubles-wheel__payout" dir="ltr"></strong>
          <span class="doubles-wheel__cap" hidden>Capped</span>
        </div>
      </div>`;

    this.disc = this.root.querySelector<SVGSVGElement>('.doubles-wheel__disc')!;
    this.chef = this.root.querySelector<HTMLElement>('.doubles-wheel__chef')!;
    this.label = this.root.querySelector<HTMLElement>('.doubles-wheel__label')!;
    this.payout = this.root.querySelector<HTMLElement>('.doubles-wheel__payout')!;
    this.cap = this.root.querySelector<HTMLElement>('.doubles-wheel__cap')!;
    const slices = this.root.querySelector('.doubles-wheel__slices')!;
    const legend = this.root.querySelector('.doubles-wheel__legend')!;

    DOUBLES_WHEEL_OPTIONS.forEach((option, index) => {
      // The first wedge is centered at twelve o’clock. SVG and CSS rotation both go clockwise.
      const middle = index * WEDGE_DEGREES;
      const start = rimPoint(middle - WEDGE_DEGREES / 2);
      const end = rimPoint(middle + WEDGE_DEGREES / 2);
      const tone = option.amount > 0 ? 'win' : option.amount < 0 ? 'fee' : 'even';
      const number = String(index + 1);

      const slice = document.createElementNS(SVG_NS, 'g');
      slice.dataset.tone = tone;
      const wedge = document.createElementNS(SVG_NS, 'path');
      wedge.setAttribute('d', `M${CENTER} ${CENTER} L${start} A${RADIUS} ${RADIUS} 0 0 1 ${end} Z`);
      const digit = document.createElementNS(SVG_NS, 'text');
      digit.setAttribute('x', String(CENTER));
      digit.setAttribute('y', '29');
      digit.setAttribute('transform', `rotate(${middle} ${CENTER} ${CENTER})`);
      digit.textContent = number;
      slice.append(wedge, digit);
      slices.append(slice);
      this.slices.push(slice);

      const entry = document.createElement('li');
      entry.dataset.tone = tone;
      const key = document.createElement('span');
      key.className = 'doubles-wheel__key';
      key.textContent = number;
      const name = document.createElement('span');
      name.textContent = option.label;
      const cash = document.createElement('span');
      cash.className = 'doubles-wheel__option-cash';
      cash.dir = 'ltr';
      cash.textContent = signedCash(option.amount);
      entry.append(key, name, cash);
      legend.append(entry);
      this.entries.push(entry);
    });

    this.announcement = document.createElement('div');
    this.announcement.id = 'doubles-wheel-announcement';
    this.announcement.className = 'doubles-wheel__announcement';
    this.announcement.setAttribute('role', 'status');
    this.announcement.setAttribute('aria-live', 'polite');
    this.announcement.setAttribute('aria-atomic', 'true');
    document.body.append(this.root, this.announcement);
  }

  show(playerName: string, result: DoublesWheelResult): void {
    this.hide();
    const { index, amount } = result;
    const option = DOUBLES_WHEEL_OPTIONS[index];
    const rotation = `rotate(${4 * 360 - WEDGE_DEGREES * index}deg)`;
    this.disc.style.transform = rotation;
    this.chef.textContent = playerName;
    this.label.textContent = 'Spinning…';
    this.root.dataset.phase = 'spinning';
    this.root.hidden = false;

    const land = (): void => {
      this.animation = null;
      this.selectedIndex = index;
      this.slices[index].classList.add('is-selected');
      this.entries[index].setAttribute('aria-current', 'true');
      this.label.textContent = option.label;
      this.payout.textContent = signedCash(amount);
      const capped = option.amount !== amount;
      this.cap.hidden = !capped;
      this.root.dataset.phase = 'landed';

      let outcome = 'No cash change.';
      if (amount > 0) outcome = `Gained ₪${amount}.`;
      else if (amount < 0) outcome = `Paid ₪${-amount}.`;
      this.announcement.textContent = `Doubles Wheel: ${playerName} — ${option.label}. ${outcome}${capped ? ' The amount was capped.' : ''}`;
      this.timer = window.setTimeout(() => {
        this.timer = window.setTimeout(() => this.hide(), RESULT_MS - UNOBSTRUCTED_RESULT_MS);
        this.onPresented();
      }, UNOBSTRUCTED_RESULT_MS);
    };

    if (this.reducedMotion.matches) {
      this.timer = window.setTimeout(land, 0);
      return;
    }
    this.animation = this.disc.animate([{ transform: 'rotate(0deg)' }, { transform: rotation }], {
      duration: SPIN_MS,
      easing: 'cubic-bezier(0.14, 0.72, 0.22, 1)',
    });
    this.animation.onfinish = land;
  }

  hide(): void {
    if (this.root.hidden) return;
    this.root.hidden = true;
    delete this.root.dataset.phase;
    if (this.animation !== null) {
      this.animation.onfinish = null;
      this.animation.cancel();
      this.animation = null;
    }
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.selectedIndex !== null) {
      this.slices[this.selectedIndex].classList.remove('is-selected');
      this.entries[this.selectedIndex].removeAttribute('aria-current');
      this.selectedIndex = null;
    }
    this.disc.style.transform = '';
    this.chef.textContent = '';
    this.label.textContent = '';
    this.cap.hidden = true;
    this.payout.textContent = '';
    this.announcement.textContent = '';
  }
}
