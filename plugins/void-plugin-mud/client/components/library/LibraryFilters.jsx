// Search plus optional theme and type selects
export default function LibraryFilters({
  searchTerm,
  setSearchTerm,
  searchPlaceholder = 'Search...',
  themeFilter,
  setThemeFilter,
  themes,
  typeFilter,
  setTypeFilter,
  types,
  typeLabel = 'Type',
  typeAllLabel = `All ${typeLabel}s`
}) {
  return (
    <div className="card grid grid-cols-1 sm:grid-cols-3 gap-3">
      <div>
        <label className="form-label" htmlFor="library-search">Search</label>
        <input
          id="library-search"
          type="text"
          value={searchTerm}
          onChange={e => setSearchTerm(e.target.value)}
          placeholder={searchPlaceholder}
          className="form-input"
        />
      </div>
      {themes && (
        <div>
          <label className="form-label" htmlFor="library-theme-filter">Theme</label>
          <select
            id="library-theme-filter"
            value={themeFilter}
            onChange={e => setThemeFilter(e.target.value)}
            className="form-input"
          >
            <option value="all">All Themes</option>
            {themes.map(theme => <option key={theme} value={theme}>{theme}</option>)}
          </select>
        </div>
      )}
      {types && (
        <div>
          <label className="form-label" htmlFor="library-type-filter">{typeLabel}</label>
          <select
            id="library-type-filter"
            value={typeFilter}
            onChange={e => setTypeFilter(e.target.value)}
            className="form-input"
          >
            <option value="all">{typeAllLabel}</option>
            {types.map(type => <option key={type} value={type}>{type}</option>)}
          </select>
        </div>
      )}
    </div>
  );
}
