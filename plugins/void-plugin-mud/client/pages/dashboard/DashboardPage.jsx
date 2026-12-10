import { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { Swords, RefreshCw } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiJson } from '@void/utils/api';
import { useWalkthroughBridge } from '@void/walkthrough/useWalkthroughBridge';
import useMudGame, { useMudGames } from '../../hooks/useMudGame';
import { viewedTurnNumber } from '../../lib/gameView';
import NewGameForm from './NewGameForm';
import GameList from './GameList';
import GameView from './GameView';

const usePlayers = () => {
  const [players, setPlayers] = useState([]);
  useEffect(() => {
    apiJson('/api/mud/players')
      .then(data => setPlayers(data.players || []))
      .catch(err => toast.error(`Failed to load players: ${err.message}`));
  }, []);
  return players;
};

const turnArg = value => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new Error('n must be a turn number');
  return n;
};

/**
 * MUD dashboard: game list and new-game form, or one game at game/:id[/:turn[/:role]].
 * Every dashboard route renders this component, so its state (and the walkthrough bridge)
 * survives moving between games and turns.
 */
export default function DashboardPage() {
  const { id, turn, role } = useParams();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const games = useMudGames();
  const mud = useMudGame(id);
  const players = usePlayers();
  const [validations, setValidations] = useState({}); // turn number → validation of the last generation
  const [cardTurn, setCardTurn] = useState(null);
  // Card shown by showRender and its load status, readable by the bridge before React re-renders
  const card = useRef(null);
  const [shownGameId, setShownGameId] = useState(id);

  // Validation notes and an open card belong to the game they came from
  if (shownGameId !== id) {
    setShownGameId(id);
    setValidations({});
    setCardTurn(null);
  }

  const at = pathname.indexOf('/game/');
  const base = (at === -1 ? pathname : pathname.slice(0, at)).replace(/\/$/, '');
  const pathOf = (gameId, n, r) => [base, 'game', encodeURIComponent(gameId), n, r].filter(part => part !== undefined).join('/');

  const game = mud.game?.metadata?.gameId === id ? mud.game : null;
  const requested = turn === undefined ? undefined : Number.parseInt(turn, 10);
  const currentTurn = game ? viewedTurnNumber(game, requested) : 0;
  const busy = mud.status === 'generating';

  const nameOf = playerId => players.find(player => player.id === playerId)?.name || playerId || '-';
  const showTurn = (gameId, n, r = 'dm') => navigate(pathOf(gameId, n, r), { replace: true });
  // After a generation settles: move to its turn unless the user has left that game meanwhile
  const followTurn = (gameId, n) => {
    if (mud.live.current.gameId === gameId) showTurn(gameId, n);
  };

  // Next turn of `gameId` (turn 1, the prelude, on a new game); the view moves to it when saved
  const playNext = (gameId = id) => mud.nextTurn(gameId).then(result => {
    if (!result?.turn) return;
    setValidations(prev => ({ ...prev, [result.turn.turn]: result.validation }));
    followTurn(gameId, result.turn.turn);
  });

  const regenerate = (n, rolls) => mud.regenerateNarration(n, rolls).then(saved => saved && followTurn(id, saved.turn ?? n));

  // Creates the game, opens it and starts its prelude; resolves to { gameId } once the game exists
  const createGame = async body => {
    const created = await games.create(body);
    if (!created) return null;
    navigate(pathOf(created.gameId));
    playNext(created.gameId);
    return { gameId: created.gameId };
  };

  const removeGame = async gameId => {
    const removed = await games.remove(gameId);
    if (removed && gameId === id) navigate(base || '/');
  };

  useEffect(() => {
    card.current = null;
  }, [id]);

  const showCard = n => {
    card.current = { turn: n, status: null };
    setCardTurn(n);
  };
  const closeCard = () => {
    card.current = null;
    setCardTurn(null);
  };
  const onCardStatus = useCallback(status => {
    if (card.current) card.current = { ...card.current, status };
  }, []);

  const requireIdle = () => {
    if (!id) throw new Error('No game selected');
    if (mud.live.current.status === 'generating') throw new Error('Game is busy');
  };

  useWalkthroughBridge({
    actions: {
      'mud.selectGame': ({ gameId }) => {
        if (typeof gameId !== 'string' || !gameId) throw new Error('gameId is required');
        navigate(pathOf(gameId));
        return { gameId };
      },
      'mud.newGame': async ({ theme, hostPlayerId, playerPlayerId, seed }) => {
        const created = await createGame({ theme, hostPlayerId, playerPlayerId, seed });
        if (!created) throw new Error('Game could not be created');
        return created;
      },
      // Generation can outlast a walkthrough command, so these start it and return; wait on status
      'mud.nextTurn': () => {
        requireIdle();
        playNext();
        return { started: true };
      },
      'mud.regenerateNarration': () => {
        requireIdle();
        if (currentTurn < 1) throw new Error('No turn to regenerate');
        regenerate(currentTurn);
        return { started: true, turn: currentTurn };
      },
      'mud.showTurn': ({ n }) => {
        if (!id) throw new Error('No game selected');
        showTurn(id, turnArg(n));
        return { turn: turnArg(n) };
      },
      'mud.showRender': ({ n }) => {
        if (!id) throw new Error('No game selected');
        showTurn(id, turnArg(n));
        showCard(turnArg(n));
        return { turn: turnArg(n) };
      }
    },
    getState: () => {
      const { status, game: loaded } = mud.live.current;
      return {
        gameId: id || null,
        turn: currentTurn,
        turnCount: loaded?.turns?.length ?? 0,
        status,
        outcome: loaded?.metadata?.outcome ?? null,
        card: card.current
      };
    }
  });

  if (id) {
    if (!game) {
      return (
        <div className="flex h-64 items-center justify-center" data-testid="mud-game-loading">
          <RefreshCw className="w-6 h-6 animate-spin text-[var(--color-primary)]" />
        </div>
      );
    }
    return (
      <GameView
        mud={mud}
        nameOf={nameOf}
        currentTurn={currentTurn}
        currentRole={role}
        validations={validations}
        cardTurn={cardTurn}
        onSelectTurn={(n, r) => showTurn(id, n, r)}
        onNextTurn={() => playNext()}
        onRegenerate={regenerate}
        onShowCard={showCard}
        onCloseCard={closeCard}
        onCardStatus={onCardStatus}
        onBack={() => navigate(base || '/')}
        onDelete={() => removeGame(id)}
      />
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-3 text-2xl font-bold text-[var(--color-text-primary)]">
          <Swords className="w-7 h-7 text-[var(--color-primary)]" /> MUD Dashboard
        </h1>
        <p className="text-[var(--color-text-secondary)]">Create AI-narrated dungeon games and step through them turn by turn</p>
      </div>
      <NewGameForm players={players} busy={busy} onCreate={createGame} />
      <GameList games={games.games} loading={games.loading} nameOf={nameOf} onOpen={gameId => navigate(pathOf(gameId))} onDelete={removeGame} />
    </div>
  );
}
