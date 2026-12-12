// Pure helpers for the paged Memories list: the server filters, sorts and counts (GET /api/memories),
// the page asks for one page at a time and appends the next as the user scrolls.

export const MEMORY_PAGE_SIZE = 50;

// One page of the list. sortBy is "<field>-<asc|desc>"; '' category or scope means all.
export const memoryListUrl = ({
  sortBy = 'timestamp-desc',
  category = '',
  scope = '',
  offset = 0,
}) => {
  const [sort, order = 'desc'] = sortBy.split('-');
  const params = new URLSearchParams({
    limit: String(MEMORY_PAGE_SIZE),
    offset: String(offset),
    sort,
    order: order.toUpperCase(),
  });
  if (category) params.set('category', category);
  if (scope) params.set('scope', scope);
  return `/api/memories?${params}`;
};

// The next page appended to what is shown, without repeating a memory that moved between pages
// (one created or deleted elsewhere while scrolling)
export const appendPage = (shown, page) => {
  const seen = new Set(shown.map(m => m.id));
  return [...shown, ...page.filter(m => !seen.has(m.id))];
};

// "Showing 50 of 1,234 memories" for the list; search results have no total
export const showingLabel = (shown, total) =>
  typeof total === 'number' && total > shown
    ? `Showing ${shown.toLocaleString()} of ${total.toLocaleString()} memories`
    : `Showing ${shown.toLocaleString()} memories`;
