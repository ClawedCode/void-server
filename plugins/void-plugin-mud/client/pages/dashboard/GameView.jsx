import { useState, useMemo } from 'react';
import { ArrowLeft, ChevronsLeft, ChevronLeft, ChevronRight, ChevronsRight, Play, FastForward, Image, Trash2, RefreshCw } from 'lucide-react';
import ThemeBadge from '../../components/library/ThemeBadge';
import LibraryModal from '../../components/library/LibraryModal';
import MessageDisplay from '../../components/MessageDisplay';
import StatsPanel from '../../components/StatsPanel';
import AreaInfoPanel from '../../components/AreaInfoPanel';
import MudMapPreview from '../../components/MudMapPreview';
import ProgressiveMapView from '../../components/ProgressiveMapView';
import DiceRollEditor from '../../components/DiceRollEditor';
import TurnEditor from '../../components/TurnEditor';
import RoomEditor from '../../components/RoomEditor';
import InvitationEditor from '../../components/InvitationEditor';
import TurnCard from '../../components/TurnCard';
import useMudLibrary from '../../hooks/useMudLibrary';
import { findTurn, latestTurnNumber, mapAtTurn, areaIdAtTurn, heroAtTurn, navigationPath } from '../../lib/gameView';

const AUTO_PLAY_TURNS = 20;
const RESPONSE_LIMIT = 280;
const OUTCOME_BADGE = { victory: 'badge-success', death: 'badge-danger', incomplete: 'badge-secondary' };

// Prelude text editors: title, field label, save method on the game hook, length limit
const TEXT_EDITORS = {
  invitation: ['Edit Invitation', 'Invitation text', 'setInvitation', null],
  response: ['Edit Invitation Response', 'Response text', 'setInvitationResponse', RESPONSE_LIMIT],
  opening: ['Edit Opening Narration', 'Opening narration', 'setOpeningNarration', null]
};

const StatusLine = ({ status, stage, error }) => {
  const text = status === 'generating' ? `Generating${stage ? `: ${stage}` : '...'}` : status === 'error' ? `Error: ${error}` : 'Idle';
  const tone = status === 'error' ? 'text-[var(--color-error)]' : status === 'generating' ? 'text-[var(--color-warning)]' : 'text-[var(--color-text-secondary)]';
  return (
    <span data-testid="mud-game-status" data-status={status} className={`flex items-center gap-1 text-xs ${tone}`}>
      {status === 'generating' && <RefreshCw className="w-3 h-3 animate-spin" />}
      {text}
    </span>
  );
};

const NavButton = ({ icon: Icon, label, onClick, disabled }) => (
  <button type="button" title={label} aria-label={label} onClick={onClick} disabled={disabled} className="btn btn-secondary px-2">
    <Icon className="w-4 h-4" />
  </button>
);

/**
 * One game: header with turn navigation and generation controls, the conversation with
 * the selected turn's card, and a side panel with hero stats, area details, the discovered
 * map and the turn's dice rolls. `mud` is the useMudGame result.
 */
export default function GameView({
  mud,
  nameOf,
  currentTurn,
  currentRole,
  validations,
  cardTurn,
  onSelectTurn,
  onNextTurn,
  onRegenerate,
  onShowCard,
  onCloseCard,
  onCardStatus,
  onBack,
  onDelete
}) {
  const { game, status, stage, error, cardVersion } = mud;
  const encounters = useMudLibrary('encounters');
  const items = useMudLibrary('items');
  const [textEditor, setTextEditor] = useState(null); // { kind, text }
  const [editingTurn, setEditingTurn] = useState(null);
  const [roomId, setRoomId] = useState(null);
  const [mapOpen, setMapOpen] = useState(false);
  const [selectedAreaId, setSelectedAreaId] = useState(null);
  const [selectionTurn, setSelectionTurn] = useState(currentTurn);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  // A picked area applies to the turn it was picked on; other turns show the hero's area
  if (selectionTurn !== currentTurn) {
    setSelectionTurn(currentTurn);
    setSelectedAreaId(null);
  }

  const map = useMemo(() => mapAtTurn(game, currentTurn), [game, currentTurn]);
  const { metadata, turns } = game;
  const busy = status === 'generating';
  const over = metadata.outcome && metadata.outcome !== 'incomplete';
  const latest = latestTurnNumber(game);
  const turn = findTurn(game, currentTurn);
  const heroAreaId = currentTurn > 0 ? areaIdAtTurn(game, currentTurn) : null;
  const areas = map?.level?.areas || {};
  const shownAreaId = selectedAreaId || heroAreaId;
  const areaOf = id => (id && Object.hasOwn(areas, id) ? areas[id] : null);
  const shownArea = areaOf(shownAreaId);
  const baseAreas = game.map?.level?.areas || {};
  const path = navigationPath(game, currentTurn);
  const hostName = nameOf(metadata.hostPlayerId);
  const playerName = nameOf(metadata.playerPlayerId);

  const go = n => onSelectTurn(Math.max(0, Math.min(n, latest)));

  const saveText = text => mud[TEXT_EDITORS[textEditor.kind][2]](text);
  const saveTurn = changes => mud.saveTurn(editingTurn.turn, changes);
  const openRoom = areaId => {
    setMapOpen(false);
    setRoomId(areaId);
  };

  return (
    <div className="space-y-4" data-testid="mud-game-view">
      <div className="card space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <button type="button" onClick={onBack} aria-label="Back to games" className="btn btn-secondary px-2">
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <ThemeBadge theme={metadata.theme} />
                <span className={`badge ${OUTCOME_BADGE[metadata.outcome] || 'badge-secondary'}`}>{metadata.outcome}</span>
                <span className="text-sm text-[var(--color-text-primary)]">{hostName} hosting {playerName}</span>
              </div>
              <div className="flex flex-wrap items-center gap-3 font-mono text-xs text-[var(--color-text-secondary)]">
                <span>{metadata.gameId}</span>
                <span>Turns: <span data-testid="mud-turn-count">{turns.length}</span></span>
                <StatusLine status={status} stage={stage} error={error} />
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            <NavButton icon={ChevronsLeft} label="Invitation" onClick={() => go(0)} disabled={currentTurn === 0} />
            <NavButton icon={ChevronLeft} label="Previous turn" onClick={() => go(currentTurn - 1)} disabled={currentTurn === 0} />
            <span className="px-2 font-mono text-sm text-[var(--color-text-primary)]" data-testid="mud-current-turn">{currentTurn} / {latest}</span>
            <NavButton icon={ChevronRight} label="Next turn" onClick={() => go(currentTurn + 1)} disabled={currentTurn >= latest} />
            <NavButton icon={ChevronsRight} label="Latest turn" onClick={() => go(latest)} disabled={currentTurn >= latest} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={onNextTurn} disabled={busy || over} className="btn btn-primary flex items-center gap-1" data-testid="mud-next-turn">
            <Play className="w-4 h-4" /> {latest === 0 ? 'Start Game' : 'Next Turn'}
          </button>
          <button type="button" onClick={() => mud.autoPlay(AUTO_PLAY_TURNS)} disabled={busy || over} className="btn btn-secondary flex items-center gap-1" title={`Generate turns until the game ends or has ${AUTO_PLAY_TURNS} turns`}>
            <FastForward className="w-4 h-4" /> Auto-play
          </button>
          <button type="button" onClick={mud.renderAll} disabled={busy || latest === 0} className="btn btn-secondary flex items-center gap-1">
            <Image className="w-4 h-4" /> Render all cards
          </button>
          <div className="ml-auto flex items-center gap-2">
            {confirmingDelete ? (
              <>
                <button type="button" onClick={onDelete} className="btn btn-danger">Delete game</button>
                <button type="button" onClick={() => setConfirmingDelete(false)} className="btn btn-secondary">Cancel</button>
              </>
            ) : (
              <button type="button" onClick={() => setConfirmingDelete(true)} disabled={busy} className="btn btn-secondary flex items-center gap-1 text-[var(--color-error)]">
                <Trash2 className="w-4 h-4" /> Delete
              </button>
            )}
          </div>
        </div>
        {metadata.stopReason && <p className="text-sm text-[var(--color-text-secondary)]">{metadata.stopReason}</p>}
        {metadata.lastError && status !== 'generating' && <p className="text-sm text-[var(--color-warning)]">Last generation error: {metadata.lastError}</p>}
      </div>

      {metadata.summary && (
        <div className="card space-y-1">
          <h3 className="text-sm font-bold text-[var(--color-primary)]">Adventure summary</h3>
          <p className="whitespace-pre-wrap text-sm text-[var(--color-text-primary)]">{metadata.summary}</p>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="card max-h-[75vh] overflow-y-auto lg:col-span-2">
          <MessageDisplay
            game={game}
            hostName={hostName}
            playerName={playerName}
            currentTurn={currentTurn}
            currentRole={currentRole}
            busy={busy}
            stage={stage}
            cardVersion={cardVersion}
            validations={validations}
            onSelect={onSelectTurn}
            onEditInvitation={() => setTextEditor({ kind: 'invitation', text: game.invitation?.text })}
            onEditResponse={text => setTextEditor({ kind: 'response', text })}
            onEditOpening={text => setTextEditor({ kind: 'opening', text })}
            onEditTurn={setEditingTurn}
            onDeleteResponse={mud.deleteInvitationResponse}
            onDeleteOpening={mud.deleteOpeningNarration}
            onDeleteTurn={n => mud.deleteTurns(n).then(done => done && go(n - 1))}
            onRegenerate={onRegenerate}
            onGenerateResponse={mud.generateInvitationResponse}
            onGenerateOpening={mud.generateOpeningNarration}
            onRerender={mud.renderTurn}
          />
        </div>

        <div className="space-y-4">
          <StatsPanel hero={heroAtTurn(game, currentTurn)} locationName={turn?.locationName || areaOf(heroAreaId)?.name} />
          <AreaInfoPanel
            area={shownArea}
            here={shownAreaId === heroAreaId}
            encounters={encounters.items}
            items={items.items}
            onEdit={shownArea ? setRoomId : null}
          />
          <MudMapPreview game={game} map={map} turn={currentTurn} playerAreaId={heroAreaId} onExpand={() => setMapOpen(true)} />
          {path.length > 0 && (
            <div className="card font-mono text-xs" data-testid="mud-path">
              <div className="mb-1 text-[var(--color-text-secondary)]">Path</div>
              <div className="text-[var(--color-text-primary)]">{path.join(' → ')}</div>
            </div>
          )}
          {turn && turn.turn > 1 && (turn.rolls?.length > 0 || turn.encounter) && (
            <DiceRollEditor
              turn={turn}
              busy={busy}
              onSave={rolls => mud.saveTurn(turn.turn, { rolls })}
              onRegenerate={rolls => onRegenerate(turn.turn, rolls)}
            />
          )}
          <div className="card space-y-1 font-mono text-xs text-[var(--color-text-secondary)]">
            <div>Map: {metadata.mapId || '-'}</div>
            <div>Seed: {metadata.seed ?? '-'}</div>
            {metadata.templateId && <div>Template: {metadata.templateId}</div>}
            <div>Created: {new Date(metadata.generatedAt).toLocaleString()}</div>
            {turns.length > 0 && (
              <button type="button" onClick={() => onShowCard(currentTurn || 1)} className="btn btn-secondary btn-sm mt-2">
                Show card {currentTurn || 1}
              </button>
            )}
          </div>
        </div>
      </div>

      {textEditor && (
        <InvitationEditor
          title={TEXT_EDITORS[textEditor.kind][0]}
          label={TEXT_EDITORS[textEditor.kind][1]}
          maxLength={TEXT_EDITORS[textEditor.kind][3]}
          text={textEditor.text}
          onSave={saveText}
          onClose={() => setTextEditor(null)}
        />
      )}
      {editingTurn && (
        <TurnEditor
          turn={editingTurn}
          busy={busy}
          onSave={saveTurn}
          onGenerateAction={mud.generateAction}
          onRewriteAction={mud.rewriteAction}
          onGenerateNarration={mud.generateNarration}
          onClose={() => setEditingTurn(null)}
        />
      )}
      {roomId && Object.hasOwn(baseAreas, roomId) && (
        <RoomEditor area={baseAreas[roomId]} theme={metadata.theme} onSave={mud.updateArea} onClose={() => setRoomId(null)} />
      )}
      {mapOpen && (
        <LibraryModal title={`Map at turn ${currentTurn}`} onClose={() => setMapOpen(false)} wide>
          <div className="h-[65vh]">
            <ProgressiveMapView
              game={game}
              map={map}
              turn={currentTurn}
              playerAreaId={heroAreaId}
              cellSize={10}
              showDoors
              initialShowAllFloors
              selectedAreaId={shownAreaId}
              onAreaSelect={setSelectedAreaId}
              onAreaOpen={openRoom}
            />
          </div>
        </LibraryModal>
      )}
      {cardTurn !== null && findTurn(game, cardTurn) && (
        <LibraryModal title={`Turn ${cardTurn} card`} onClose={onCloseCard} wide>
          <TurnCard gameId={metadata.gameId} turn={cardTurn} version={cardVersion} onRerender={mud.renderTurn} onStatus={onCardStatus} large />
        </LibraryModal>
      )}
    </div>
  );
}
