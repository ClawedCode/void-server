import { useLocation, useNavigate, useParams } from 'react-router-dom';

// Selected id from the URL plus navigation that works wherever the plugin is mounted
export default function useLibraryRoute(kind) {
  const { id } = useParams();
  const { pathname } = useLocation();
  const navigate = useNavigate();

  const marker = `/library/${kind}`;
  const at = pathname.indexOf(marker);
  const base = at === -1 ? pathname : pathname.slice(0, at + marker.length);

  return {
    base,
    selectedId: id || null,
    open: entryId => navigate(`${base}/${encodeURIComponent(entryId)}`, { replace: true }),
    close: () => navigate(base, { replace: true })
  };
}
