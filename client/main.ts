import './styles.css';
import './fullscreen.css';
import './mobile-board.css';
import './mobile-overlays.css';

import { getTile } from '../shared/boardData';
import { CURRENCY_SYMBOL } from '../shared/constants';
import type { GameEvent, GameSettings, GameState, PieceId, TradeOffer } from '../shared/types';
import { SoundEngine } from './audio';
import { MizrahiRadio } from './music';
import { GameNetwork } from './network';
import { COMPACT_VIEWPORT, type CameraPreset, ShawarmolyScene } from './three/sceneManager';
import { DoublesWheelView } from './ui/doublesWheel';
import { FullscreenPrompt } from './ui/fullscreen';
import { type AnimationHudStatus, HudView } from './ui/hud';
import { LobbyView } from './ui/lobby';
import { ModalManager } from './ui/modals';

const CAMERA_PRESETS: readonly CameraPreset[] = ['isometric', 'follow', 'top', 'plaza'];
const CAMERA_LABELS: Record<CameraPreset, string> = {
  isometric: 'Isometric View',
  follow: 'Follow Active Chef',
  top: 'Top-Down Board',
  plaza: 'Rotisserie Plaza',
};

function readInitialRoomCode(): string | undefined {
  const params = new URLSearchParams(window.location.search);
  const code = params
    .get('room')
    ?.toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  return code ? code.slice(0, 4) : undefined;
}

function updateRoomUrl(roomCode: string | null): void {
  try {
    const url = new URL(window.location.href);
    if (roomCode) {
      url.searchParams.set('room', roomCode);
    } else {
      url.searchParams.delete('room');
    }
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  } catch {
    // Ignore history errors
  }
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function bootstrap(): void {
  const sceneContainer = document.getElementById('scene-container');
  const lobbyRoot = document.getElementById('lobby-root');
  const hudRoot = document.getElementById('hud-root');
  const modalRoot = document.getElementById('modal-root');
  const radioRoot = document.getElementById('radio-root');
  const fullscreenRoot = document.getElementById('fullscreen-root');

  if (!sceneContainer || !lobbyRoot || !hudRoot || !modalRoot || !radioRoot || !fullscreenRoot) {
    throw new Error('Required root DOM containers are missing from index.html');
  }

  let gameState: GameState | null = null;
  let playerId: string | null = null;
  let cameraPreset: CameraPreset = 'isometric';
  const initialRoomCode = readInitialRoomCode();
  const compactViewport = window.matchMedia(COMPACT_VIEWPORT);

  let animPhase: 'idle' | 'rolling' | 'moving' = 'idle';
  let diceRevealed = false;
  let animMessage = '';
  let activeRollerId: string | null = null;
  let activeRollerName = 'Chef';
  let deferredEvents: GameEvent[] = [];
  let safetyReleaseTimer: number | null = null;
  let wheelPresenting = false;

  const sound = new SoundEngine();
  const radio = new MizrahiRadio(radioRoot);
  const doublesWheel = new DoublesWheelView(() => {
    wheelPresenting = false;
    if (animPhase === 'idle') modals.setAnimationHold(false);
  });

  const clearSafetyTimer = (): void => {
    if (safetyReleaseTimer !== null) {
      window.clearTimeout(safetyReleaseTimer);
      safetyReleaseTimer = null;
    }
  };

  const getAnimationStatus = (): AnimationHudStatus | null => {
    if (animPhase === 'idle') return null;
    return {
      phase: animPhase,
      diceRevealed,
      message: animMessage,
    };
  };

  const scene = new ShawarmolyScene(sceneContainer, {
    onTileClick: (tileIndex) => {
      sound.playClick();
      scene.setSelectedTile(tileIndex);
      if (!compactViewport.matches && cameraPreset !== 'follow') scene.focusTile(tileIndex);
      if (gameState && gameState.status !== 'lobby') {
        modals.openTileInspector(tileIndex);
      }
    },
    onDiceSettled: ({ dice: [d1, d2], playerId: rollerId, wheel }) => {
      if (wheel && gameState && gameState.status !== 'lobby') {
        const name = gameState.players.find((p) => p.id === rollerId)?.name ?? activeRollerName;
        wheelPresenting = true;
        if (animPhase === 'idle') modals.setAnimationHold(true);
        doublesWheel.show(name, wheel);
      }
      if (animPhase === 'idle') return;
      animPhase = 'moving';
      diceRevealed = true;
      const total = d1 + d2;
      const doublesTag = d1 === d2 ? ' (DOUBLES!)' : '';
      const roller = activeRollerId
        ? gameState?.players.find((p) => p.id === activeRollerId)
        : undefined;
      const destTileName = roller ? getTile(roller.position).shortName : null;
      animMessage = destTileName
        ? `👟 ${activeRollerName} rolled ${d1} + ${d2} = ${total}${doublesTag} — hopping to ${destTileName}...`
        : `👟 ${activeRollerName} rolled ${d1} + ${d2} = ${total}${doublesTag} — moving...`;
      hud.showToast(
        `🎲 ${activeRollerName} rolled ${d1} + ${d2} = ${total}${d1 === d2 ? ' — DOUBLES!' : ''}!`,
        'info',
      );
      renderAll();
    },
    onStepHop: () => {
      sound.playHop();
    },
    onTurnAnimationComplete: () => {
      finishTurnAnimation();
    },
  });

  document.getElementById('board-zoom-out')?.addEventListener('click', () => scene.zoomBy(1.18));
  document.getElementById('board-zoom-in')?.addEventListener('click', () => scene.zoomBy(1 / 1.18));
  document.getElementById('board-center')?.addEventListener('click', () => {
    sound.playClick();
    cameraPreset = 'isometric';
    scene.setCameraPreset(cameraPreset);
    renderAll();
  });

  const renderAll = (): void => {
    lobby.render(gameState, playerId, restoringRoomCode);
    if (gameState && playerId && gameState.status !== 'lobby') {
      if (gameState.status === 'playing' && !document.body.classList.contains('is-playing')) {
        cameraPreset = 'follow';
        scene.setCameraPreset(cameraPreset);
      }
      hud.render(gameState, playerId, sound.isMuted(), cameraPreset, getAnimationStatus());
      document.body.classList.add('is-playing');
      modals.syncState(gameState, playerId);
      if (gameState.status === 'playing') fullscreen.showForGame(gameState.roomCode);
      else fullscreen.hide();
    } else {
      if (document.body.classList.contains('is-playing')) {
        cameraPreset = 'isometric';
        scene.setCameraPreset(cameraPreset);
      }
      document.body.classList.remove('is-playing');
      hud.hide();
      fullscreen.hide();
      if (!gameState || gameState.status === 'lobby') {
        modals.closeAll();
      }
    }
  };

  const resetTurnAnimation = (): void => {
    clearSafetyTimer();
    wheelPresenting = false;
    doublesWheel.hide();
    deferredEvents = [];
    animPhase = 'idle';
    diceRevealed = false;
    animMessage = '';
    activeRollerId = null;
    activeRollerName = 'Chef';
  };

  const finishTurnAnimation = (): void => {
    clearSafetyTimer();
    const flushed = deferredEvents.splice(0, deferredEvents.length);
    animPhase = 'idle';
    diceRevealed = false;
    animMessage = '';
    activeRollerId = null;
    if (gameState && flushed.length > 0 && gameState.status !== 'lobby') {
      handleEvents(gameState, flushed);
    }
    modals.setAnimationHold(wheelPresenting);
    renderAll();
  };

  const leaveRoom = (): void => {
    resetTurnAnimation();
    network.send({ type: 'leaveRoom' });
    gameState = null;
    playerId = null;
    updateRoomUrl(null);
    modals.closeAll();
    scene.setSelectedTile(null);
    renderAll();
  };

  const cycleCamera = (): void => {
    const idx = CAMERA_PRESETS.indexOf(cameraPreset);
    cameraPreset = CAMERA_PRESETS[(idx + 1) % CAMERA_PRESETS.length];
    scene.setCameraPreset(cameraPreset);
    if (gameState && gameState.status !== 'lobby') {
      hud.showToast(`Camera: ${CAMERA_LABELS[cameraPreset]}`, 'info');
    }
    renderAll();
  };

  const handleEvents = (state: GameState, events: GameEvent[]): void => {
    const nameOf = (id?: string): string => state.players.find((p) => p.id === id)?.name ?? 'Chef';

    for (const ev of events) {
      switch (ev.type) {
        case 'diceRolled': {
          sound.playDice();
          break;
        }
        case 'playerMoved': {
          // Hop SFX is driven per-hop by sceneManager's onStepHop callback
          break;
        }
        case 'propertyBought': {
          sound.playBuy();
          const tileName = ev.tileIndex !== undefined ? getTile(ev.tileIndex).name : 'property';
          hud.showToast(`${nameOf(ev.playerId)} bought ${tileName}!`, 'money');
          break;
        }
        case 'rentPaid': {
          sound.playCash();
          hud.showToast(
            `${nameOf(ev.playerId)} paid ${CURRENCY_SYMBOL}${ev.amount ?? 0} rent to ${nameOf(ev.targetPlayerId)}`,
            'money',
          );
          break;
        }
        case 'cardDrawn': {
          sound.playCard();
          if (ev.message) {
            hud.showToast(ev.message, 'card');
          }
          break;
        }
        case 'jailed': {
          sound.playJail();
          hud.showToast(`${nameOf(ev.playerId)} sent to Misrad HaBriut (Audit)!`, 'danger');
          break;
        }
        case 'upgraded': {
          sound.playBuild();
          const tileName = ev.tileIndex !== undefined ? getTile(ev.tileIndex).name : 'basta';
          hud.showToast(`${nameOf(ev.playerId)} upgraded ${tileName}!`, 'money');
          break;
        }
        case 'auctionStarted': {
          sound.playAuctionBid();
          const tileName = ev.tileIndex !== undefined ? getTile(ev.tileIndex).name : 'property';
          hud.showToast(`Live auction started for ${tileName}!`, 'info');
          break;
        }
        case 'auctionBid': {
          sound.playAuctionBid();
          break;
        }
        case 'auctionWon': {
          sound.playBuy();
          const tileName = ev.tileIndex !== undefined ? getTile(ev.tileIndex).name : 'property';
          hud.showToast(
            `${nameOf(ev.playerId)} won ${tileName} for ${CURRENCY_SYMBOL}${ev.amount ?? 0}!`,
            'money',
          );
          break;
        }
        case 'tradeProposed': {
          sound.playCard();
          if (ev.targetPlayerId === playerId) {
            hud.showToast(`${nameOf(ev.playerId)} sent you a trade offer!`, 'info');
          }
          break;
        }
        case 'tradeCompleted': {
          sound.playCash();
          hud.showToast('Trade deal sealed!', 'money');
          break;
        }
        case 'bankrupt': {
          sound.playJail();
          hud.showToast(`${nameOf(ev.playerId)} went bankrupt!`, 'danger');
          break;
        }
        case 'gameWon': {
          sound.playFanfare();
          hud.showToast(ev.message ?? 'The kitchen is closed!', 'win');
          break;
        }
        case 'boonOffered': {
          sound.playBoonOffer();
          if (ev.message) {
            hud.showToast(ev.message, 'info');
          }
          break;
        }
        case 'boonChosen': {
          sound.playBoonPick();
          hud.showToast(ev.message ?? `${nameOf(ev.playerId)} claimed a Shawarma Boon!`, 'win');
          break;
        }
        case 'critRent': {
          sound.playCrit();
          hud.showToast(
            ev.message ? `🔥 CRITICAL RENT! ${ev.message}` : '🔥 CRITICAL RENT!',
            'danger',
          );
          break;
        }
        case 'lightningZap': {
          sound.playLightning();
          hud.showToast(`⚡ ${ev.message ?? 'Amba lightning zapped rivals!'}`, 'money');
          break;
        }
        case 'haflaHeatUp': {
          sound.playHeatUp();
          hud.showToast(`🔥 ${ev.message ?? `Hafla Heat rose to Lv.${state.heatLevel}!`}`, 'card');
          break;
        }
        case 'diceRerolled': {
          sound.playDice();
          hud.showToast(`⚡ ${nameOf(ev.playerId)} used Fated Dash!`, 'info');
          break;
        }
        case 'toast': {
          if (ev.message) {
            hud.showToast(ev.message, 'info');
          }
          break;
        }
      }
    }
  };

  const DEFERRED_OUTCOME_EVENTS = new Set<GameEvent['type']>([
    'rentPaid',
    'cardDrawn',
    'jailed',
    'bankrupt',
    'gameWon',
    'auctionStarted',
    'toast',
    'boonOffered',
    'critRent',
    'lightningZap',
    'haflaHeatUp',
  ]);

  const network = new GameNetwork(initialRoomCode, {
    onJoined: ({ roomCode, playerId: joinedId, state }) => {
      resetTurnAnimation();
      restoringRoomCode = null;
      playerId = joinedId;
      gameState = state;
      lobby.setConnecting(false);
      lobby.setError(null);
      updateRoomUrl(roomCode);
      scene.setSelectedTile(null);
      scene.restoreState(state);
      modals.prepareSnapshot(state);
      renderAll();
    },
    onState: (state, events) => {
      gameState = state;
      lobby.setConnecting(false);

      if (state.status === 'lobby') {
        resetTurnAnimation();
        modals.setAnimationHold(false);
        scene.syncState(state, events);
        renderAll();
        return;
      }

      const diceEvent = events.find((ev) => ev.type === 'diceRolled');
      const moveEvent = events.find((ev) => ev.type === 'playerMoved' || ev.type === 'jailed');
      const hasNewRollOrMove = Boolean(diceEvent || moveEvent);

      if (hasNewRollOrMove && animPhase !== 'idle') {
        clearSafetyTimer();
        const prevFlushed = deferredEvents.splice(0, deferredEvents.length);
        if (prevFlushed.length > 0) {
          handleEvents(state, prevFlushed);
        }
      }

      scene.syncState(state, events);

      if (scene.isTurnAnimating()) {
        if (diceEvent) {
          sound.playDice();
        }
        const rollerId =
          diceEvent?.playerId ?? moveEvent?.playerId ?? state.turnOrder[state.currentTurnIndex];
        activeRollerId = rollerId ?? null;
        activeRollerName = state.players.find((p) => p.id === rollerId)?.name ?? 'Chef';

        if (diceEvent) {
          animPhase = 'rolling';
          diceRevealed = false;
          animMessage = `🎲 ${activeRollerName} is rolling the dice...`;
        } else if (animPhase === 'idle') {
          animPhase = 'moving';
          diceRevealed = true;
          animMessage = `👟 ${activeRollerName} is moving...`;
        }

        const immediateEvents: GameEvent[] = [];
        for (const ev of events) {
          if (ev.type === 'diceRolled' || ev.type === 'playerMoved') continue;
          if (DEFERRED_OUTCOME_EVENTS.has(ev.type)) {
            deferredEvents.push(ev);
          } else {
            immediateEvents.push(ev);
          }
        }
        if (immediateEvents.length > 0) {
          handleEvents(state, immediateEvents);
        }

        modals.setAnimationHold(true);
        clearSafetyTimer();
        safetyReleaseTimer = window.setTimeout(() => {
          finishTurnAnimation();
        }, 5500);
        renderAll();
      } else if (animPhase !== 'idle') {
        if (events.length > 0) {
          deferredEvents.push(...events);
        }
        finishTurnAnimation();
      } else {
        handleEvents(state, events);
        renderAll();
      }
    },
    onError: (message) => {
      const wasRestoring = restoringRoomCode !== null;
      restoringRoomCode = null;
      lobby.setConnecting(false);
      if (!gameState || gameState.status === 'lobby') {
        lobby.setError(message);
      } else {
        hud.showToast(message, 'danger');
      }
      if (wasRestoring) renderAll();
    },
    onRoomExpired: (message) => {
      resetTurnAnimation();
      restoringRoomCode = null;
      gameState = null;
      playerId = null;
      if (!initialRoomCode) updateRoomUrl(null);
      modals.closeAll();
      scene.setSelectedTile(null);
      lobby.setConnecting(false);
      lobby.setError(message);
      renderAll();
    },
    onConnectionChange: (isConnected) => {
      lobby.setConnecting(!isConnected && !gameState);
      if (!isConnected && gameState && gameState.status !== 'lobby') {
        hud.showToast('Connection lost — reconnecting...', 'danger');
      }
    },
  });
  let restoringRoomCode = network.savedRoomCode;

  const lobby = new LobbyView(lobbyRoot, initialRoomCode, {
    onCreateRoom: (name: string, piece: PieceId, settings: Partial<GameSettings>) => {
      sound.playClick();
      lobby.setError(null);
      lobby.setConnecting(true);
      network.send({ type: 'createRoom', playerName: name, piece, settings });
    },
    onJoinRoom: (code: string, name: string, piece: PieceId) => {
      sound.playClick();
      lobby.setError(null);
      lobby.setConnecting(true);
      network.send({ type: 'joinRoom', roomCode: code.toUpperCase(), playerName: name, piece });
    },
    onSelectPiece: (piece: PieceId) => {
      sound.playClick();
      network.send({ type: 'selectPiece', piece });
    },
    onToggleReady: (ready: boolean) => {
      sound.playClick();
      network.send({ type: 'setReady', ready });
    },
    onUpdateSettings: (settings: Partial<GameSettings>) => {
      sound.playClick();
      network.send({ type: 'updateSettings', settings });
    },
    onAddBot: () => {
      sound.playClick();
      network.send({ type: 'addBot' });
    },
    onRemoveBot: (botId: string) => {
      sound.playClick();
      network.send({ type: 'removeBot', botId });
    },
    onStartGame: () => {
      sound.playClick();
      network.send({ type: 'startGame' });
    },
    onLeaveRoom: () => {
      sound.playClick();
      leaveRoom();
    },
  });

  const fullscreen = new FullscreenPrompt(fullscreenRoot, () => {
    hud.showToast('Could not change fullscreen. You can keep playing in this window.', 'info');
  });

  const hud = new HudView(hudRoot, {
    onRollDice: () => {
      sound.playClick();
      network.send({ type: 'rollDice' });
    },
    onRerollDice: () => {
      sound.playClick();
      network.send({ type: 'rerollDice' });
    },
    onBuyProperty: () => {
      sound.playClick();
      network.send({ type: 'buyProperty' });
    },
    onDeclineProperty: () => {
      sound.playClick();
      network.send({ type: 'declineProperty' });
    },
    onEndTurn: () => {
      sound.playClick();
      network.send({ type: 'endTurn' });
    },
    onPayBail: () => {
      sound.playClick();
      network.send({ type: 'payBail' });
    },
    onUseJailCard: () => {
      sound.playClick();
      network.send({ type: 'useJailCard' });
    },
    onDeclareBankruptcy: () => {
      sound.playClick();
      network.send({ type: 'declareBankruptcy' });
    },
    onOpenPortfolio: () => {
      sound.playClick();
      modals.openPortfolio();
    },
    onOpenTrade: () => {
      sound.playClick();
      modals.openTradeComposer();
    },
    onOpenBoons: (targetId?: string) => {
      sound.playClick();
      modals.openBoonsInspector(targetId);
    },
    onOpenHelp: () => {
      sound.playClick();
      modals.openHelp();
    },
    onOpenRadio: () => {
      sound.playClick();
      radio.openTuner();
    },
    onCycleCamera: () => {
      sound.playClick();
      cycleCamera();
    },
    onToggleFullscreen: () => {
      fullscreen.toggle();
    },
    onToggleMute: () => {
      const muted = sound.toggleMute();
      if (!muted) sound.playClick();
      renderAll();
    },
    onSelectPlayer: (targetId: string) => {
      sound.playClick();
      if (targetId === playerId) {
        modals.openPortfolio();
      } else {
        modals.openTradeComposer(targetId);
      }
    },
    onCopyRoomCode: () => {
      sound.playClick();
      if (!gameState) return;
      const inviteUrl = `${window.location.origin}${window.location.pathname}?room=${gameState.roomCode}`;
      if (navigator.clipboard?.writeText) {
        void navigator.clipboard
          .writeText(inviteUrl)
          .then(() => hud.showToast(`Invite link copied (${gameState?.roomCode})!`, 'info'))
          .catch(() => hud.showToast(`Room code: ${gameState?.roomCode}`, 'info'));
      } else {
        hud.showToast(`Room code: ${gameState.roomCode}`, 'info');
      }
    },
    onLeaveRoom: () => {
      sound.playClick();
      leaveRoom();
    },
  });

  const modals = new ModalManager(modalRoot, {
    onBuyProperty: () => {
      sound.playClick();
      network.send({ type: 'buyProperty' });
    },
    onDeclineProperty: () => {
      sound.playClick();
      network.send({ type: 'declineProperty' });
    },
    onBuildUpgrade: (tileIndex: number) => {
      sound.playClick();
      network.send({ type: 'buildUpgrade', tileIndex });
    },
    onSellUpgrade: (tileIndex: number) => {
      sound.playClick();
      network.send({ type: 'sellUpgrade', tileIndex });
    },
    onMortgage: (tileIndex: number) => {
      sound.playClick();
      network.send({ type: 'mortgageProperty', tileIndex });
    },
    onUnmortgage: (tileIndex: number) => {
      sound.playClick();
      network.send({ type: 'unmortgageProperty', tileIndex });
    },
    onPlaceBid: (amount: number) => {
      sound.playClick();
      network.send({ type: 'placeBid', amount });
    },
    onPassAuction: () => {
      sound.playClick();
      network.send({ type: 'passAuction' });
    },
    onProposeTrade: (offer: Omit<TradeOffer, 'id' | 'fromPlayerId' | 'createdAt'>) => {
      sound.playClick();
      network.send({ type: 'proposeTrade', offer });
    },
    onRespondTrade: (tradeId: string, accept: boolean) => {
      sound.playClick();
      network.send({ type: 'respondTrade', tradeId, accept });
    },
    onCancelTrade: (tradeId: string) => {
      sound.playClick();
      network.send({ type: 'cancelTrade', tradeId });
    },
    onBackToLobby: () => {
      sound.playClick();
      leaveRoom();
    },
    onCloseTile: () => {
      sound.playClick();
      scene.setSelectedTile(null);
    },
    onChooseBoon: (boonId: string) => {
      sound.playClick();
      network.send({ type: 'chooseBoon', boonId });
    },
    onRerollBoons: () => {
      sound.playClick();
      network.send({ type: 'rerollBoons' });
    },
  });

  window.addEventListener('keydown', (e) => {
    if (isEditableElement(e.target)) return;

    if (e.code === 'KeyC' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      sound.playClick();
      cycleCamera();
      return;
    }

    if (
      e.code === 'Space' &&
      !(e.target instanceof HTMLButtonElement) &&
      gameState &&
      playerId &&
      gameState.status === 'playing'
    ) {
      const currentTurnId = gameState.turnOrder[gameState.currentTurnIndex];
      if (currentTurnId === playerId && gameState.phase === 'preRoll') {
        e.preventDefault();
        sound.playClick();
        network.send({ type: 'rollDice' });
      }
      return;
    }

    if (e.code === 'Escape' && !e.defaultPrevented) {
      modals.closeAll();
      scene.setSelectedTile(null);
    }
  });

  window.addEventListener('beforeunload', () => {
    doublesWheel.hide();
    radio.dispose();
    scene.dispose();
  });

  lobby.setConnecting(true);
  renderAll();
  network.connect();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}
