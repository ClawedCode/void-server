import { Routes, Route, useParams } from 'react-router-dom';
import { Swords } from 'lucide-react';
import ThemesPage from './pages/library/ThemesPage';
import CluesPage from './pages/library/CluesPage';
import ItemsPage from './pages/library/ItemsPage';
import EncountersPage from './pages/library/EncountersPage';
import LocationsPage from './pages/library/LocationsPage';
import InvitationsPage from './pages/library/InvitationsPage';
import MapsPage from './pages/library/MapsPage';
import TemplatesPage from './pages/library/TemplatesPage';
import TemplateBuilderPage from './pages/library/TemplateBuilderPage';
import PlayersPage from './pages/PlayersPage';
import DashboardPage from './pages/dashboard/DashboardPage';
import WorldLabPage from './pages/world/WorldLabPage';

// Library kinds with real pages; an optional :id opens that entry's edit panel
const LIBRARY_PAGES = {
  themes: ThemesPage,
  clues: CluesPage,
  items: ItemsPage,
  encounters: EncountersPage,
  locations: LocationsPage,
  invitations: InvitationsPage
};

// Page for unknown routes; shows the matched route params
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

const MudApp = () => (
  <Routes>
    {/* One component for every dashboard route, so moving between games and turns keeps its state */}
    <Route index element={<DashboardPage />} />
    <Route path="game/:id" element={<DashboardPage />} />
    <Route path="game/:id/:turn" element={<DashboardPage />} />
    <Route path="game/:id/:turn/:role" element={<DashboardPage />} />
    {Object.entries(LIBRARY_PAGES).map(([kind, Page]) => (
      <Route key={kind} path={`library/${kind}/:id?`} element={<Page />} />
    ))}
    <Route path="library/maps/:id?/:roomId?" element={<MapsPage />} />
    <Route path="library/templates/builder/:id?" element={<TemplateBuilderPage />} />
    <Route path="library/templates/:id?" element={<TemplatesPage />} />
    <Route path="world" element={<WorldLabPage />} />
    <Route path="players" element={<PlayersPage />} />
    <Route path="players/:id" element={<PlayersPage />} />
    <Route path="*" element={<Placeholder title="Not Found" />} />
  </Routes>
);

export default MudApp;
