import './styles.css';

import { getTile } from '../shared/boardData';
import { CURRENCY_SYMBOL } from '../shared/constants';
import type { GameEvent, GameSettings, GameState, PieceId, TradeOffer } from '../shared/types';
import { SoundEngine } from './audio';
import { GameNetwork } from './network';
import { type CameraPreset, ShawarmolyScene } from './three/sceneManager';
import { HudView } from './ui/hud';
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
  const code = params.get('room')?.trim().toUpperCase();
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

  if (!sceneContainer || !lobbyRoot || !hudRoot || !modalRoot) {
    throw new Error('Required root DOM containers are missing from index.html');
  }

  let gameState: GameState | null = null;
  let playerId: string | null = null;
  let cameraPreset: CameraPreset = 'isometric';
  const initialRoomCode = readInitialRoomCode();

  const sound = new SoundEngine();

  const scene = new ShawarmolyScene(sceneContainer, {
    onTileClick: (tileIndex) => {
      sound.playClick();
      scene.setSelectedTile(tileIndex);
      scene.focusTile(tileIndex);
      if (gameState && gameState.status !== 'lobby') {
        modals.openTileInspector(tileIndex);
      }
    },
  });

  const renderAll = (): void => {
    lobby.render(gameState, playerId, initialRoomCode);
    if (gameState && playerId && gameState.status !== 'lobby') {
      hud.render(gameState, playerId, sound.isMuted(), cameraPreset);
      modals.syncState(gameState, playerId);
    } else {
      hud.hide();
      if (!gameState || gameState.status === 'lobby') {
        modals.closeAll();
      }
    }
  };

  const leaveRoom = (): void => {
    network.send({ type: 'leaveRoom' });
    network.clearSession();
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
          sound.playHop();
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
          hud.showToast(`${nameOf(ev.playerId)} is the Shawarma Empire Tycoon!`, 'win');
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

  const network = new GameNetwork({
    onJoined: ({ roomCode, playerId: joinedId, state }) => {
      playerId = joinedId;
      gameState = state;
      lobby.setConnecting(false);
      lobby.setError(null);
      updateRoomUrl(roomCode);
      scene.syncState(state);
      renderAll();
    },
    onState: (state, events) => {
      gameState = state;
      lobby.setConnecting(false);
      scene.syncState(state, events);
      renderAll();
      if (state.status !== 'lobby') {
        handleEvents(state, events);
      }
    },
    onError: (message) => {
      lobby.setConnecting(false);
      if (!gameState || gameState.status === 'lobby') {
        lobby.setError(message);
      } else {
        hud.showToast(message, 'danger');
      }
    },
    onConnectionChange: (isConnected) => {
      lobby.setConnecting(!isConnected && !gameState);
      if (!isConnected && gameState && gameState.status !== 'lobby') {
        hud.showToast('Connection lost — reconnecting...', 'danger');
      }
    },
  });

  const lobby = new LobbyView(lobbyRoot, {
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

  const hud = new HudView(hudRoot, {
    onRollDice: () => {
      sound.playClick();
      network.send({ type: 'rollDice' });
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
    onOpenHelp: () => {
      sound.playClick();
      modals.openHelp();
    },
    onCycleCamera: () => {
      sound.playClick();
      cycleCamera();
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
  });

  window.addEventListener('keydown', (e) => {
    if (isEditableElement(e.target)) return;

    if (e.code === 'KeyC' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      sound.playClick();
      cycleCamera();
      return;
    }

    if (e.code === 'Space' && gameState && playerId && gameState.status === 'playing') {
      const currentTurnId = gameState.turnOrder[gameState.currentTurnIndex];
      if (currentTurnId === playerId && gameState.phase === 'preRoll') {
        e.preventDefault();
        sound.playClick();
        network.send({ type: 'rollDice' });
      }
      return;
    }

    if (e.code === 'Escape') {
      modals.closeAll();
      scene.setSelectedTile(null);
    }
  });

  window.addEventListener('beforeunload', () => {
    scene.dispose();
  });

  renderAll();
  network.connect();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}
