// Titled card used by every Federation section
const FederationCard = ({ title, icon, children, actions }) => {
  const IconComp = icon;
  return (
    <div className="bg-void-bg-secondary rounded-lg border border-void-border">
      <div className="flex items-center justify-between px-4 py-3 border-b border-void-border">
        <div className="flex items-center gap-2">
          <IconComp className="w-4 h-4 text-void-fg-muted" />
          <h3 className="text-sm font-medium text-void-fg-primary">{title}</h3>
        </div>
        {actions && <div className="flex items-center gap-2">{actions}</div>}
      </div>
      <div className="p-4">{children}</div>
    </div>
  );
};

export default FederationCard;
