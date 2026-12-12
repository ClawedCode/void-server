// Circular SVG layout of peers coloured by trust level, with arrows for trust edges
const TrustGraph = ({ nodes, edges }) => {
  if (!nodes || nodes.length === 0) {
    return <div className="text-center text-void-fg-muted py-8">No peers in trust graph yet</div>;
  }

  // Simple circular layout
  const width = 400;
  const height = 300;
  const centerX = width / 2;
  const centerY = height / 2;
  const radius = Math.min(width, height) / 3;

  const nodePositions = nodes.map((node, i) => {
    const angle = (2 * Math.PI * i) / nodes.length - Math.PI / 2;
    return {
      ...node,
      x: centerX + radius * Math.cos(angle),
      y: centerY + radius * Math.sin(angle),
    };
  });

  // Same colors as StatusBadge's trust pills
  const getNodeColor = trustLevel => {
    const colors = {
      trusted: 'var(--color-highlight)',
      verified: 'var(--color-info)',
      seen: 'var(--color-warning)',
      unknown: 'var(--color-text-tertiary)',
      blocked: 'var(--color-error)',
    };
    return colors[trustLevel] || colors.unknown;
  };

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-64">
      {/* Edges */}
      {edges.map((edge, i) => {
        const from = nodePositions.find(n => n.id === edge.from);
        const to = nodePositions.find(n => n.id === edge.to);
        if (!from || !to) return null;
        return (
          <line
            key={i}
            x1={from.x}
            y1={from.y}
            x2={to.x}
            y2={to.y}
            style={{ stroke: 'var(--color-text-disabled)' }}
            strokeWidth="1"
            markerEnd="url(#arrowhead)"
          />
        );
      })}

      {/* Arrow marker */}
      <defs>
        <marker id="arrowhead" markerWidth="10" markerHeight="7" refX="9" refY="3.5" orient="auto">
          <polygon points="0 0, 10 3.5, 0 7" style={{ fill: 'var(--color-text-disabled)' }} />
        </marker>
      </defs>

      {/* Nodes */}
      {nodePositions.map(node => (
        <g key={node.id}>
          <circle
            cx={node.x}
            cy={node.y}
            r="20"
            style={{ fill: getNodeColor(node.trustLevel) }}
            opacity="0.8"
          />
          <text
            x={node.x}
            y={node.y + 35}
            textAnchor="middle"
            fontSize="10"
            style={{ fill: 'var(--color-text-secondary)' }}
          >
            {node.label?.replace('void-', '')}
          </text>
        </g>
      ))}
    </svg>
  );
};

export default TrustGraph;
