import { useState, useEffect, useRef } from 'react';
import { Pencil, Trash2, RefreshCw, Sparkles, AlertTriangle } from 'lucide-react';
import TurnCard from './TurnCard';
import { splitMarkup } from '../lib/gameView';

// Narration and actions are plain text; [[Name]] markers become highlighted spans
const FormattedText = ({ text }) => (
  <div className="whitespace-pre-wrap break-words">
    {splitMarkup(text).map((part, i) => (part.highlight
      ? <span key={i} className="font-semibold text-[var(--color-primary)]">{part.text}</span>
      : <span key={i}>{part.text}</span>))}
  </div>
);

const IconButton = ({ icon: Icon, label, onClick, disabled = false, tone = 'text-[var(--color-text-secondary)]' }) => (
  <button
    type="button"
    title={label}
    aria-label={label}
    onClick={onClick}
    disabled={disabled}
    className={`rounded p-1 hover:bg-[var(--color-background)] disabled:opacity-30 ${tone}`}
  >
    <Icon className="w-3.5 h-3.5" />
  </button>
);

// Delete needs a second click: the button turns into "Confirm?"
const DeleteButton = ({ label, onConfirm, disabled }) => {
  const [armed, setArmed] = useState(false);
  if (!armed) return <IconButton icon={Trash2} label={label} onClick={() => setArmed(true)} disabled={disabled} tone="text-[var(--color-error)]" />;
  return (
    <span className="flex items-center gap-1 text-xs">
      <button type="button" onClick={() => { setArmed(false); onConfirm(); }} className="text-[var(--color-error)] underline">Confirm?</button>
      <button type="button" onClick={() => setArmed(false)} className="text-[var(--color-text-secondary)]">Cancel</button>
    </span>
  );
};

const ValidationNotes = ({ validation }) => {
  const issues = validation?.issues || [];
  if (!issues.length) return null;
  return (
    <ul className="mt-2 space-y-1 text-xs">
      {issues.map((issue, i) => (
        <li key={i} className={`flex items-start gap-1 ${issue.type === 'error' ? 'text-[var(--color-error)]' : 'text-[var(--color-warning)]'}`}>
          <AlertTriangle className="w-3 h-3 mt-0.5 flex-shrink-0" /> {issue.message}
        </li>
      ))}
    </ul>
  );
};

// One message; clicking it selects its turn and role
const Bubble = ({ who, speaker, turn, role, testId, selected, onSelect, actions, children, footer }) => (
  <div data-turn-index={turn} data-role={role} className={`flex ${who === 'player' ? 'justify-end' : 'justify-start'}`}>
    <div className="w-full max-w-2xl space-y-1">
      <div className={`flex items-center gap-1 text-xs ${who === 'player' ? 'justify-end text-[var(--color-secondary)]' : 'text-[var(--color-primary)]'}`}>
        <span className="font-mono">{speaker}</span>
        {turn > 0 && <span className="text-[var(--color-text-secondary)]">· Turn {turn}</span>}
        {actions}
      </div>
      <div
        role="button"
        tabIndex={0}
        data-testid={testId}
        onClick={onSelect}
        onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && onSelect?.()}
        className={`cursor-pointer rounded-lg border p-3 text-sm text-[var(--color-text-primary)] ${
          selected ? 'border-[var(--color-primary)]' : 'border-[var(--color-border)]'
        } ${who === 'player' ? 'bg-[var(--color-surface)]' : 'bg-[var(--color-surface-solid)]'}`}
      >
        {children}
      </div>
      {footer}
    </div>
  </div>
);

const GenerateButton = ({ who, label, onClick, disabled }) => (
  <div className={`flex ${who === 'player' ? 'justify-end' : 'justify-start'}`}>
    <button type="button" onClick={onClick} disabled={disabled} className="btn btn-secondary flex items-center gap-1">
      <Sparkles className="w-4 h-4" /> {label}
    </button>
  </div>
);

const RollLine = ({ rolls }) => (rolls?.length ? (
  <div className="mt-2 flex flex-wrap gap-2 text-xs text-[var(--color-text-secondary)]">
    {rolls.map((roll, i) => (
      <span key={i} className="rounded border border-[var(--color-border)] px-1.5 py-0.5 font-mono">
        {roll.type}: {roll.result}{roll.success === undefined ? '' : roll.success ? ' hit' : ' miss'}
      </span>
    ))}
  </div>
) : null);

/**
 * The game as a conversation: invitation, then per turn the player's action and the
 * host's narration (turn 1: invitation response and opening narration). The selected
 * turn's narration shows its rendered card.
 */
export default function MessageDisplay({
  game,
  hostName,
  playerName,
  currentTurn,
  currentRole,
  busy,
  stage,
  cardVersion,
  validations = {},
  onSelect,
  onEditInvitation,
  onEditResponse,
  onEditOpening,
  onEditTurn,
  onDeleteResponse,
  onDeleteOpening,
  onDeleteTurn,
  onRegenerate,
  onGenerateResponse,
  onGenerateOpening,
  onRerender
}) {
  const rootRef = useRef(null);
  const { metadata, invitation, invitationResponse, openingNarration, turns } = game;
  const hasTurnOne = turns.some(turn => turn.turn === 1);

  // Keep the selected message in view
  useEffect(() => {
    const target = rootRef.current?.querySelector(`[data-turn-index="${currentTurn}"][data-role="${currentRole || 'dm'}"]`);
    target?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [currentTurn, currentRole, turns.length]);

  const select = (turn, role) => () => onSelect(turn, role);
  const card = turn => (
    <TurnCard gameId={metadata.gameId} turn={turn} version={cardVersion} onRerender={onRerender} />
  );

  return (
    <div ref={rootRef} className="space-y-4" data-testid="mud-messages">
      {invitation && (
        <Bubble
          who="host"
          speaker={hostName}
          turn={0}
          role="dm"
          testId="mud-invitation"
          selected={currentTurn === 0}
          onSelect={select(0, 'dm')}
          actions={<IconButton icon={Pencil} label="Edit invitation" onClick={onEditInvitation} />}
        >
          <FormattedText text={invitation.text} />
        </Bubble>
      )}

      {!hasTurnOne && invitationResponse && (
        <Bubble
          who="player"
          speaker={playerName}
          turn={1}
          role="player"
          testId="mud-turn-1-action"
          selected={false}
          onSelect={select(0, 'dm')}
          actions={<>
            <IconButton icon={Pencil} label="Edit invitation response" onClick={() => onEditResponse(invitationResponse.text)} />
            <DeleteButton label="Delete invitation response" onConfirm={onDeleteResponse} disabled={busy} />
          </>}
        >
          <FormattedText text={invitationResponse.text} />
        </Bubble>
      )}
      {!hasTurnOne && !invitationResponse && (
        <GenerateButton who="player" label="Generate invitation response" onClick={onGenerateResponse} disabled={busy} />
      )}
      {!hasTurnOne && openingNarration && (
        <Bubble
          who="host"
          speaker={hostName}
          turn={1}
          role="dm"
          testId="mud-opening-draft"
          selected={false}
          onSelect={select(0, 'dm')}
          actions={<>
            <IconButton icon={Pencil} label="Edit opening narration" onClick={() => onEditOpening(openingNarration.text)} />
            <DeleteButton label="Delete opening narration" onConfirm={onDeleteOpening} disabled={busy} />
          </>}
        >
          <FormattedText text={openingNarration.text} />
        </Bubble>
      )}
      {!hasTurnOne && invitationResponse && !openingNarration && (
        <GenerateButton who="host" label="Generate opening narration" onClick={onGenerateOpening} disabled={busy} />
      )}

      {turns.map(turn => {
        const n = turn.turn;
        const opening = n === 1;
        const selected = currentTurn === n;
        return (
          <div key={n} className={`space-y-3 ${n > currentTurn ? 'opacity-50' : ''}`}>
            <Bubble
              who="player"
              speaker={playerName}
              turn={n}
              role="player"
              testId={`mud-turn-${n}-action`}
              selected={selected && currentRole === 'player'}
              onSelect={select(n, 'player')}
              actions={opening ? <>
                <IconButton icon={Pencil} label="Edit invitation response" onClick={() => onEditResponse(turn.action)} />
                <DeleteButton label="Delete the response and every turn" onConfirm={onDeleteResponse} disabled={busy} />
              </> : <>
                <IconButton icon={Pencil} label={`Edit turn ${n}`} onClick={() => onEditTurn(turn)} />
                <DeleteButton label={`Delete turn ${n} and later`} onConfirm={() => onDeleteTurn(n)} disabled={busy} />
              </>}
            >
              <FormattedText text={turn.action} />
              <ValidationNotes validation={validations[n]?.action} />
            </Bubble>
            <Bubble
              who="host"
              speaker={hostName}
              turn={n}
              role="dm"
              testId={`mud-turn-${n}-narration`}
              selected={selected && currentRole !== 'player'}
              onSelect={select(n, 'dm')}
              actions={<>
                <IconButton
                  icon={Pencil}
                  label={opening ? 'Edit opening narration' : `Edit turn ${n}`}
                  onClick={() => (opening ? onEditOpening(turn.narration) : onEditTurn(turn))}
                />
                <IconButton icon={RefreshCw} label={`Regenerate turn ${n} narration`} onClick={() => onRegenerate(n)} disabled={busy} />
                {opening && <DeleteButton label="Delete the opening and every turn" onConfirm={onDeleteOpening} disabled={busy} />}
              </>}
              footer={selected ? card(n) : null}
            >
              <FormattedText text={turn.narration} />
              <RollLine rolls={turn.rolls} />
              <ValidationNotes validation={validations[n]?.narration} />
            </Bubble>
          </div>
        );
      })}

      {busy && (
        <div data-testid="mud-generating" className="flex items-center gap-2 rounded-lg border border-dashed border-[var(--color-border)] p-3 text-sm text-[var(--color-text-secondary)]">
          <RefreshCw className="w-4 h-4 animate-spin text-[var(--color-primary)]" />
          Generating{stage ? `: ${stage}` : '...'}
        </div>
      )}
    </div>
  );
}
