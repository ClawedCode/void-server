import { Routes, Route, useParams } from 'react-router-dom';
import { Swords } from 'lucide-react';

const LIBRARY_KINDS = ['themes', 'clues', 'items', 'encounters', 'locations', 'maps', 'templates', 'invitations'];

// Placeholder until the real page lands; shows the matched route params
const Placeholder = ({ title }) => {
  const params = useParams();
  const details = Object.entries(params).filter(([key, value]) => key !== '*' && value);
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Swords className="w-7 h-7 text-[var(--color-primary)]" />
        <h1 className="text-2xl font-bold text-[var(--color-text-primary)]">{title}</h1>
      </div>
      <div className="card">
        <p className="text-[var(--color-text-secondary)]">Coming soon.</p>
        {details.length > 0 && (
          <p className="text-sm font-mono text-[var(--color-text-secondary)] mt-2">
            {details.map(([key, value]) => `${key}: ${value}`).join(' · ')}
          </p>
        )}
      </div>
    </div>
  );
};

const capitalize = word => word.charAt(0).toUpperCase() + word.slice(1);

const MudApp = () => (
  <Routes>
    <Route index element={<Placeholder title="MUD Dashboard" />} />
    <Route path="game/:id" element={<Placeholder title="Game" />} />
    <Route path="game/:id/:turn" element={<Placeholder title="Game Turn" />} />
    <Route path="game/:id/:turn/:role" element={<Placeholder title="Game Turn" />} />
    {LIBRARY_KINDS.map(kind => (
      <Route key={kind} path={`library/${kind}`} element={<Placeholder title={capitalize(kind)} />} />
    ))}
    {LIBRARY_KINDS.map(kind => (
      <Route key={`${kind}-id`} path={`library/${kind}/:id`} element={<Placeholder title={capitalize(kind)} />} />
    ))}
    <Route path="library/maps/:id/:roomId" element={<Placeholder title="Map Room" />} />
    <Route path="library/templates/builder" element={<Placeholder title="Template Builder" />} />
    <Route path="library/templates/builder/:id" element={<Placeholder title="Template Builder" />} />
    <Route path="players" element={<Placeholder title="Players" />} />
    <Route path="players/:id" element={<Placeholder title="Player" />} />
    <Route path="*" element={<Placeholder title="Not Found" />} />
  </Routes>
);

export default MudApp;
