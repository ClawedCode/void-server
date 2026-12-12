import { useState, useEffect, useMemo, useRef } from 'react';
import { X, Search, ChevronRight, Info, Users, AlertTriangle } from 'lucide-react';
import toast from 'react-hot-toast';
import { categoryColor, categoryTint, resolvedCategoryColor } from './categoryColors';
import { useThemeColors } from '../../hooks/useThemeColors';
import { Canvas } from '@react-three/fiber';
import { OrbitControls, Text } from '@react-three/drei';
import * as THREE from 'three';
import { LoadError, Spinner } from '../ui';
import { apiJson } from '../../utils/api';

// ============================================
// VISUALIZATION TAB COMPONENT
// ============================================

// Force-directed graph simulation hook
function useForceSimulation(nodes, edges, enabled) {
  const [positions, setPositions] = useState({});
  const velocities = useRef({});
  const animationFrameId = useRef(null);
  const hasInitialized = useRef(false);

  useEffect(() => {
    if (!enabled || nodes.length === 0 || hasInitialized.current) return;

    hasInitialized.current = true;

    const newPositions = {};
    const newVelocities = {};

    nodes.forEach((node, index) => {
      const angle = (index / nodes.length) * Math.PI * 2;
      const radius = 50;
      newPositions[node.id] = {
        x: Math.cos(angle) * radius,
        y: Math.sin(angle) * radius,
        z: (Math.random() - 0.5) * 20,
      };
      newVelocities[node.id] = { x: 0, y: 0, z: 0 };
    });

    setPositions(newPositions);
    velocities.current = newVelocities;

    const repulsion = 30;
    const attraction = 0.01;
    const damping = 0.8;
    const centerForce = 0.001;

    let iteration = 0;
    const maxIterations = 300;

    const simulate = () => {
      if (iteration >= maxIterations) {
        cancelAnimationFrame(animationFrameId.current);
        return;
      }

      const newPos = { ...newPositions };
      const newVel = { ...newVelocities };

      nodes.forEach(node1 => {
        let fx = 0,
          fy = 0,
          fz = 0;

        nodes.forEach(node2 => {
          if (node1.id === node2.id) return;

          const dx = newPos[node1.id].x - newPos[node2.id].x;
          const dy = newPos[node1.id].y - newPos[node2.id].y;
          const dz = newPos[node1.id].z - newPos[node2.id].z;
          const dist = Math.sqrt(dx * dx + dy * dy + dz * dz) + 0.1;

          const force = repulsion / (dist * dist);
          fx += (dx / dist) * force;
          fy += (dy / dist) * force;
          fz += (dz / dist) * force;
        });

        edges.forEach(edge => {
          let target = null;
          if (edge.source === node1.id) target = edge.target;
          else if (edge.target === node1.id) target = edge.source;

          if (target && newPos[target]) {
            const dx = newPos[target].x - newPos[node1.id].x;
            const dy = newPos[target].y - newPos[node1.id].y;
            const dz = newPos[target].z - newPos[node1.id].z;

            fx += dx * attraction;
            fy += dy * attraction;
            fz += dz * attraction;
          }
        });

        fx -= newPos[node1.id].x * centerForce;
        fy -= newPos[node1.id].y * centerForce;
        fz -= newPos[node1.id].z * centerForce;

        newVel[node1.id].x = (newVel[node1.id].x + fx) * damping;
        newVel[node1.id].y = (newVel[node1.id].y + fy) * damping;
        newVel[node1.id].z = (newVel[node1.id].z + fz) * damping;

        newPos[node1.id].x += newVel[node1.id].x;
        newPos[node1.id].y += newVel[node1.id].y;
        newPos[node1.id].z += newVel[node1.id].z;
      });

      Object.assign(newPositions, newPos);
      Object.assign(newVelocities, newVel);
      setPositions({ ...newPos });

      iteration++;
      animationFrameId.current = requestAnimationFrame(simulate);
    };

    simulate();

    return () => {
      if (animationFrameId.current) {
        cancelAnimationFrame(animationFrameId.current);
      }
    };
  }, [nodes, edges, enabled]);

  return positions;
}

// 3D Node component
function GraphNode({ node, position, onSelect, isSelected, colors }) {
  const meshRef = useRef();
  const [hovered, setHovered] = useState(false);

  const color =
    node.type === 'user' ? colors.textPrimary : resolvedCategoryColor(colors, node.category);

  const size = node.type === 'user' ? 1.5 : 1;

  return (
    <group position={[position.x, position.y, position.z]}>
      <mesh
        ref={meshRef}
        onClick={() => onSelect(node)}
        onPointerOver={() => setHovered(true)}
        onPointerOut={() => setHovered(false)}
        scale={hovered || isSelected ? 1.3 : 1}
      >
        {node.type === 'user' ? (
          <boxGeometry args={[size, size, size]} />
        ) : (
          <sphereGeometry args={[size, 16, 16]} />
        )}
        <meshStandardMaterial
          color={color}
          emissive={color}
          emissiveIntensity={hovered || isSelected ? 0.5 : 0.2}
        />
      </mesh>
      {(hovered || isSelected) && (
        <Text
          position={[0, size + 1, 0]}
          fontSize={0.8}
          color={colors.textPrimary}
          anchorX="center"
          anchorY="middle"
        >
          {node.type === 'user' ? `@${node.username}` : node.category}
        </Text>
      )}
    </group>
  );
}

// 3D Edge component
function GraphEdge({ start, end, type, colors }) {
  const points = useMemo(() => {
    return [new THREE.Vector3(start.x, start.y, start.z), new THREE.Vector3(end.x, end.y, end.z)];
  }, [start, end]);

  const color = type === 'mentions' ? colors.primary : colors.textTertiary;
  const opacity = type === 'mentions' ? 0.6 : 0.3;

  return (
    <line>
      <bufferGeometry>
        <bufferAttribute
          attach="attributes-position"
          count={points.length}
          array={new Float32Array(points.flatMap(p => [p.x, p.y, p.z]))}
          itemSize={3}
        />
      </bufferGeometry>
      <lineBasicMaterial color={color} transparent opacity={opacity} />
    </line>
  );
}

// Graph scene
function GraphScene({ nodes, edges, positions, selectedNode, setSelectedNode, colors }) {
  return (
    <>
      <ambientLight intensity={0.5} />
      <pointLight position={[100, 100, 100]} intensity={1} />
      <pointLight position={[-100, -100, -100]} intensity={0.5} />

      {edges.map((edge, index) => {
        const sourcePos = positions[edge.source];
        const targetPos = positions[edge.target];
        if (!sourcePos || !targetPos) return null;

        return (
          <GraphEdge
            key={`edge-${index}`}
            start={sourcePos}
            end={targetPos}
            type={edge.type}
            colors={colors}
          />
        );
      })}

      {nodes.map(node => {
        const pos = positions[node.id];
        if (!pos) return null;

        return (
          <GraphNode
            key={node.id}
            node={node}
            position={pos}
            onSelect={setSelectedNode}
            isSelected={selectedNode?.id === node.id}
            colors={colors}
          />
        );
      })}

      <OrbitControls enableDamping dampingFactor={0.05} minDistance={20} maxDistance={300} />
    </>
  );
}

function VisualizationTab() {
  const [graphData, setGraphData] = useState({ nodes: [], edges: [] });
  // Set when the server capped the graph at its newest `limit` memories
  const [truncatedAt, setTruncatedAt] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [selectedNode, setSelectedNode] = useState(null);
  const [showInfo, setShowInfo] = useState(true);
  const [simulationEnabled, setSimulationEnabled] = useState(false);
  const [enabledCategories, setEnabledCategories] = useState({});
  const [showUsers, setShowUsers] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [showUserSidebar, setShowUserSidebar] = useState(false);
  const [selectedUser, setSelectedUser] = useState(null);
  const colors = useThemeColors();

  const fetchGraphData = async () => {
    setLoading(true);
    const data = await apiJson('/api/memories/graph').catch(err => {
      setLoadError(err);
      return null;
    });

    if (data) {
      setLoadError(null);
      setGraphData({ nodes: data.nodes || [], edges: data.edges || [] });
      setTruncatedAt(data.truncated ? data.limit : null);
      setSimulationEnabled(true);

      const categories = {};
      (data.nodes || []).forEach(node => {
        if (node.type === 'memory' && node.category) {
          categories[node.category] = true;
        }
      });
      setEnabledCategories(categories);

      toast.success(
        `Loaded ${data.nodes?.length || 0} nodes, ${data.edges?.length || 0} connections`
      );
    }
    setLoading(false);
  };

  useEffect(() => {
    fetchGraphData();
  }, []);

  const toggleCategory = category => {
    setEnabledCategories(prev => ({
      ...prev,
      [category]: !prev[category],
    }));
  };

  const toggleAllCategories = enabled => {
    const newCategories = {};
    Object.keys(enabledCategories).forEach(cat => {
      newCategories[cat] = enabled;
    });
    setEnabledCategories(newCategories);
  };

  const filteredData = useMemo(() => {
    let nodes = graphData.nodes.filter(node => {
      if (node.type === 'user' && !showUsers) return false;
      if (node.type === 'memory' && !enabledCategories[node.category]) return false;

      if (searchTerm) {
        const search = searchTerm.toLowerCase();
        if (node.type === 'user') {
          return node.username?.toLowerCase().includes(search);
        } else {
          const contentMatch = node.contentPreview?.toLowerCase().includes(search);
          const tagMatch = node.tags?.some(tag => tag.toLowerCase().includes(search));
          const categoryMatch = node.category?.toLowerCase().includes(search);
          return contentMatch || tagMatch || categoryMatch;
        }
      }

      return true;
    });

    const nodeIds = new Set(nodes.map(n => n.id));
    const edges = graphData.edges.filter(
      edge => nodeIds.has(edge.source) && nodeIds.has(edge.target)
    );

    return { nodes, edges };
  }, [graphData, enabledCategories, showUsers, searchTerm]);

  const positions = useForceSimulation(filteredData.nodes, filteredData.edges, simulationEnabled);

  const stats = useMemo(() => {
    const memoryNodes = filteredData.nodes.filter(n => n.type === 'memory');
    const userNodes = filteredData.nodes.filter(n => n.type === 'user');
    const mentionEdges = filteredData.edges.filter(e => e.type === 'mentions');
    const relatesEdges = filteredData.edges.filter(e => e.type === 'relates_to');

    const categoryCounts = {};
    memoryNodes.forEach(node => {
      categoryCounts[node.category] = (categoryCounts[node.category] || 0) + 1;
    });

    const totalMemoryNodes = graphData.nodes.filter(n => n.type === 'memory');
    const totalUserNodes = graphData.nodes.filter(n => n.type === 'user');
    const allCategoryCounts = {};
    totalMemoryNodes.forEach(node => {
      allCategoryCounts[node.category] = (allCategoryCounts[node.category] || 0) + 1;
    });

    return {
      totalMemories: memoryNodes.length,
      totalUsers: userNodes.length,
      totalConnections: filteredData.edges.length,
      mentions: mentionEdges.length,
      relationships: relatesEdges.length,
      categories: categoryCounts,
      allCategories: allCategoryCounts,
      allMemories: totalMemoryNodes.length,
      allUsers: totalUserNodes.length,
    };
  }, [graphData, filteredData]);

  const userDetails = useMemo(() => {
    const allUserNodes = graphData.nodes.filter(n => n.type === 'user');
    const visibleUserNodes = filteredData.nodes.filter(n => n.type === 'user');

    return allUserNodes
      .map(userNode => {
        const connections = graphData.edges.filter(
          e => e.target === userNode.id && e.type === 'mentions'
        );

        const connectedMemoryIds = connections.map(e => e.source);
        const connectedMemories = graphData.nodes.filter(n => connectedMemoryIds.includes(n.id));

        const categoryBreakdown = {};
        connectedMemories.forEach(mem => {
          categoryBreakdown[mem.category] = (categoryBreakdown[mem.category] || 0) + 1;
        });

        const timestamps = connectedMemories.map(m => new Date(m.timestamp)).sort((a, b) => b - a);
        const lastMention = timestamps[0];

        return {
          username: userNode.username,
          id: userNode.id,
          totalMentions: connections.length,
          categoryBreakdown,
          lastMention,
          isVisible: visibleUserNodes.some(v => v.id === userNode.id),
          connectedMemories,
        };
      })
      .sort((a, b) => b.totalMentions - a.totalMentions);
  }, [graphData, filteredData]);

  const handleUserClick = user => {
    setSelectedUser(user);
    const userNode = graphData.nodes.find(n => n.id === user.id);
    if (userNode) {
      setSelectedNode(userNode);
    }
  };

  if (loadError && !loading) {
    return (
      <div className="card">
        <LoadError
          title="Could not load the memory graph"
          error={loadError}
          onRetry={fetchGraphData}
        />
      </div>
    );
  }

  if (loading) {
    return (
      <div className="card text-center py-16">
        <Spinner size={32} className="mb-4" />
        <p className="text-text-secondary">Loading graph data...</p>
        <p className="text-sm text-text-tertiary mt-1">Preparing visualization</p>
      </div>
    );
  }

  return (
    <div className="flex gap-4">
      {/* Main Content */}
      <div className="flex-1 space-y-4">
        {/* Info Banner */}
        {showInfo && (
          <div className="card bg-info/10 border-info/20">
            <div className="flex items-start justify-between">
              <div className="flex items-start gap-3">
                <Info size={20} className="flex-shrink-0 mt-0.5 text-info" />
                <div>
                  <p className="font-medium text-text-primary mb-1">Memory Graph Visualization</p>
                  <p className="text-sm text-text-secondary">
                    Interactive 3D view of the memory network. Spheres represent memories (colored
                    by category), cubes represent users. Bright lines in the theme's primary color
                    show user mentions, muted lines show semantic relationships. Click and drag to
                    rotate, scroll to zoom, click nodes for details.
                  </p>
                </div>
              </div>
              <button
                onClick={() => setShowInfo(false)}
                className="text-text-tertiary hover:text-text-secondary ml-4"
              >
                <X size={18} />
              </button>
            </div>
          </div>
        )}

        {truncatedAt && (
          <div
            className="card flex items-start gap-2 text-sm text-warning"
            data-testid="graph-truncated"
          >
            <AlertTriangle size={16} className="mt-0.5 shrink-0" />
            <span>
              Showing the {truncatedAt.toLocaleString()} most recent memories. Older memories are
              not in the graph; use the Memories tab to browse them.
            </span>
          </div>
        )}

        {/* Search */}
        <div className="card">
          <div className="flex items-center gap-3">
            <Search size={18} className="text-text-tertiary" />
            <input
              type="text"
              placeholder="Search memories, users, tags, or categories..."
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              className="flex-1 bg-transparent border-b border-border px-2 py-1 focus:outline-none focus:border-primary transition-colors text-text-primary"
            />
            {searchTerm && (
              <button
                onClick={() => setSearchTerm('')}
                className="text-text-tertiary hover:text-primary transition-colors"
              >
                <X size={18} />
              </button>
            )}
          </div>
        </div>

        {/* Stats Grid */}
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <div className="card">
            <p className="text-xs text-text-tertiary mb-1">Visible Memories</p>
            <p className="text-xl font-bold text-text-primary">
              {stats.totalMemories}
              <span className="text-xs text-text-tertiary ml-1">/ {stats.allMemories}</span>
            </p>
          </div>
          <button
            onClick={() => setShowUserSidebar(!showUserSidebar)}
            className="card hover:ring-1 hover:ring-primary transition-all text-left"
          >
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs text-text-tertiary mb-1">Visible Users</p>
                <p className="text-xl font-bold text-text-primary">
                  {stats.totalUsers}
                  <span className="text-xs text-text-tertiary ml-1">/ {stats.allUsers}</span>
                </p>
              </div>
              <Users size={18} className="text-primary" />
            </div>
          </button>
          <div className="card">
            <p className="text-xs text-text-tertiary mb-1">Connections</p>
            <p className="text-xl font-bold text-text-primary">{stats.totalConnections}</p>
          </div>
          <div className="card">
            <p className="text-xs text-text-tertiary mb-1">Mentions</p>
            <p className="text-xl font-bold text-primary">{stats.mentions}</p>
          </div>
          <div className="card">
            <p className="text-xs text-text-tertiary mb-1">Relationships</p>
            <p className="text-xl font-bold text-text-primary">{stats.relationships}</p>
          </div>
        </div>

        {/* Category Filters */}
        <div className="card">
          <div className="flex items-center justify-between mb-3">
            <p className="text-sm font-medium text-text-primary">Filter by Category</p>
            <div className="flex gap-2">
              <button
                onClick={() => toggleAllCategories(true)}
                className="text-xs px-2 py-1 rounded bg-primary/20 text-primary hover:bg-primary/30 transition-colors"
              >
                Show All
              </button>
              <button
                onClick={() => toggleAllCategories(false)}
                className="text-xs px-2 py-1 rounded bg-border text-text-secondary hover:bg-border/80 transition-colors"
              >
                Hide All
              </button>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {Object.entries(stats.allCategories).map(([category, totalCount]) => {
              const isEnabled = enabledCategories[category];
              const visibleCount = stats.categories[category] || 0;
              return (
                <button
                  key={category}
                  onClick={() => toggleCategory(category)}
                  className="flex items-center gap-2 px-3 py-2 rounded text-xs transition-all cursor-pointer"
                  style={{
                    backgroundColor: isEnabled ? categoryTint(category) : 'transparent',
                    color: isEnabled ? categoryColor(category) : 'var(--color-text-secondary)',
                    border: `1px solid ${isEnabled ? categoryColor(category) : 'var(--color-border)'}`,
                    opacity: isEnabled ? 1 : 0.5,
                  }}
                >
                  <div
                    className="w-3 h-3 rounded-full transition-opacity"
                    style={{
                      backgroundColor: categoryColor(category),
                      opacity: isEnabled ? 1 : 0.3,
                    }}
                  />
                  <span className="font-medium">{category}</span>
                  <span className="opacity-60">
                    ({visibleCount}/{totalCount})
                  </span>
                </button>
              );
            })}
            <button
              onClick={() => setShowUsers(!showUsers)}
              className="flex items-center gap-2 px-3 py-2 rounded text-xs transition-all cursor-pointer"
              style={{
                backgroundColor: showUsers
                  ? 'color-mix(in srgb, var(--color-text-primary) 10%, transparent)'
                  : 'transparent',
                border: `1px solid ${showUsers ? 'var(--color-text-primary)' : 'var(--color-border)'}`,
                opacity: showUsers ? 1 : 0.5,
                color: 'var(--color-text-primary)',
              }}
            >
              <div
                className="w-3 h-3 bg-text-primary transition-opacity"
                style={{ opacity: showUsers ? 1 : 0.3 }}
              />
              <span className="font-medium">users</span>
              <span className="opacity-60">
                ({stats.totalUsers}/{stats.allUsers})
              </span>
            </button>
          </div>
        </div>

        {/* 3D Canvas */}
        <div data-testid="graph" className="card overflow-hidden" style={{ height: '600px' }}>
          {filteredData.nodes.length === 0 ? (
            <div className="flex items-center justify-center h-full">
              <div className="text-center text-text-secondary">
                <p className="text-lg mb-2">No nodes to display</p>
                <p className="text-sm">
                  {searchTerm
                    ? 'Try a different search term'
                    : 'Enable some categories to see the graph'}
                </p>
              </div>
            </div>
          ) : (
            <Canvas camera={{ position: [0, 0, 100], fov: 60 }}>
              <color attach="background" args={[colors.background]} />
              <GraphScene
                nodes={filteredData.nodes}
                edges={filteredData.edges}
                positions={positions}
                selectedNode={selectedNode}
                setSelectedNode={setSelectedNode}
                colors={colors}
              />
            </Canvas>
          )}
        </div>

        {/* Selected Node Details */}
        {selectedNode && (
          <div className="card">
            <div className="flex items-start justify-between mb-3">
              <h3 className="text-lg font-bold text-text-primary">
                {selectedNode.type === 'user' ? `@${selectedNode.username}` : 'Memory Details'}
              </h3>
              <button
                onClick={() => setSelectedNode(null)}
                className="text-text-tertiary hover:text-text-primary transition-colors"
              >
                <X size={18} />
              </button>
            </div>

            {selectedNode.type === 'memory' ? (
              <div className="space-y-2 text-sm">
                <div>
                  <span className="text-text-tertiary">Category:</span>{' '}
                  <span
                    className="px-2 py-1 rounded text-xs"
                    style={{
                      backgroundColor: categoryTint(selectedNode.category),
                      color: categoryColor(selectedNode.category),
                    }}
                  >
                    {selectedNode.category}
                  </span>
                </div>
                <div>
                  <span className="text-text-tertiary">Stage:</span>{' '}
                  <span className="text-text-primary">{selectedNode.stage}</span>
                </div>
                <div>
                  <span className="text-text-tertiary">Content:</span>
                  <p className="mt-1 text-text-secondary">{selectedNode.contentPreview}...</p>
                </div>
                {selectedNode.tags && selectedNode.tags.length > 0 && (
                  <div>
                    <span className="text-text-tertiary">Tags:</span>
                    <div className="flex flex-wrap gap-1 mt-1">
                      {selectedNode.tags.map((tag, i) => (
                        <span
                          key={i}
                          className="px-2 py-1 text-xs rounded bg-primary/10 text-primary"
                        >
                          #{tag}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                <div>
                  <span className="text-text-tertiary">Timestamp:</span>{' '}
                  <span className="text-text-primary">
                    {new Date(selectedNode.timestamp).toLocaleDateString()}
                  </span>
                </div>
              </div>
            ) : (
              <div className="space-y-2 text-sm">
                <div>
                  <span className="text-text-tertiary">Type:</span>{' '}
                  <span className="text-text-primary">User</span>
                </div>
                <div>
                  <span className="text-text-tertiary">Connections:</span>{' '}
                  <span className="text-text-primary">
                    {
                      graphData.edges.filter(
                        e => e.source === selectedNode.id || e.target === selectedNode.id
                      ).length
                    }{' '}
                    memories
                  </span>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* User Sidebar */}
      {showUserSidebar && (
        <div className="w-80 flex-shrink-0 space-y-4">
          <div className="card">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <Users size={18} className="text-primary" />
                <h3 className="font-bold text-text-primary">Users in Memory</h3>
              </div>
              <button
                onClick={() => setShowUserSidebar(false)}
                className="text-text-tertiary hover:text-text-primary transition-colors"
              >
                <ChevronRight size={18} />
              </button>
            </div>
            <p className="text-xs text-text-tertiary">
              {userDetails.length} users with{' '}
              {graphData.edges.filter(e => e.type === 'mentions').length} total mentions
            </p>
          </div>

          <div className="card overflow-hidden p-0">
            <div className="overflow-y-auto" style={{ maxHeight: '500px' }}>
              {userDetails.map(user => (
                <div
                  key={user.id}
                  onClick={() => handleUserClick(user)}
                  className="p-3 border-b border-border cursor-pointer hover:bg-border/30 transition-colors"
                  style={{
                    backgroundColor:
                      selectedUser?.id === user.id
                        ? 'color-mix(in srgb, var(--color-primary) 10%, transparent)'
                        : 'transparent',
                    opacity: user.isVisible ? 1 : 0.5,
                  }}
                >
                  <div className="flex items-start justify-between mb-2">
                    <div className="flex-1 min-w-0">
                      <p className="font-medium text-sm text-text-primary truncate">
                        @{user.username}
                      </p>
                      <p className="text-xs text-text-tertiary">
                        {user.totalMentions} mention{user.totalMentions !== 1 ? 's' : ''}
                      </p>
                    </div>
                    {!user.isVisible && (
                      <span className="text-xs text-text-tertiary ml-2">hidden</span>
                    )}
                  </div>

                  {Object.keys(user.categoryBreakdown).length > 0 && (
                    <div className="flex flex-wrap gap-1 mb-2">
                      {Object.entries(user.categoryBreakdown)
                        .sort((a, b) => b[1] - a[1])
                        .slice(0, 3)
                        .map(([category, count]) => (
                          <span
                            key={category}
                            className="text-xs px-1.5 py-0.5 rounded"
                            style={{
                              backgroundColor: categoryTint(category),
                              color: categoryColor(category),
                            }}
                          >
                            {category} ({count})
                          </span>
                        ))}
                    </div>
                  )}

                  {user.lastMention && (
                    <p className="text-xs text-text-tertiary">
                      Last: {user.lastMention.toLocaleDateString()}
                    </p>
                  )}
                </div>
              ))}
            </div>
          </div>

          {selectedUser && (
            <div className="card">
              <div className="flex items-center justify-between mb-3">
                <h4 className="font-bold text-sm text-text-primary">@{selectedUser.username}</h4>
                <button
                  onClick={() => setSelectedUser(null)}
                  className="text-text-tertiary hover:text-text-primary transition-colors"
                >
                  <X size={16} />
                </button>
              </div>

              <div className="space-y-3 text-sm">
                <div>
                  <span className="text-text-tertiary">Total Mentions:</span>
                  <span className="ml-2 font-bold text-text-primary">
                    {selectedUser.totalMentions}
                  </span>
                </div>

                {selectedUser.lastMention && (
                  <div>
                    <span className="text-text-tertiary">Last Mentioned:</span>
                    <p className="mt-1 text-text-primary">
                      {selectedUser.lastMention.toLocaleDateString('en-US', {
                        year: 'numeric',
                        month: 'long',
                        day: 'numeric',
                      })}
                    </p>
                  </div>
                )}

                <div>
                  <span className="text-text-tertiary">Categories:</span>
                  <div className="mt-2 space-y-1">
                    {Object.entries(selectedUser.categoryBreakdown)
                      .sort((a, b) => b[1] - a[1])
                      .map(([category, count]) => (
                        <div key={category} className="flex items-center justify-between">
                          <span
                            className="text-xs px-2 py-1 rounded"
                            style={{
                              backgroundColor: categoryTint(category),
                              color: categoryColor(category),
                            }}
                          >
                            {category}
                          </span>
                          <span className="text-xs text-text-tertiary">{count} memories</span>
                        </div>
                      ))}
                  </div>
                </div>

                <div>
                  <span className="text-text-tertiary">Recent Memories:</span>
                  <div className="mt-2 space-y-2">
                    {selectedUser.connectedMemories
                      .slice()
                      .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
                      .slice(0, 3)
                      .map(memory => (
                        <div
                          key={memory.id}
                          className="text-xs p-2 rounded bg-background border border-border"
                        >
                          <p className="text-text-tertiary mb-1">
                            {new Date(memory.timestamp).toLocaleDateString()}
                          </p>
                          <p className="text-text-secondary line-clamp-2">
                            {memory.contentPreview}
                          </p>
                        </div>
                      ))}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default VisualizationTab;
