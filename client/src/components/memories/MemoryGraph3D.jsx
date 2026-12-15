import { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Billboard, Line, OrbitControls, Text } from '@react-three/drei';
import * as THREE from 'three';
import { anchorRadius, boundingRadius, groupAnchors } from '../../lib/graphLayout.js';
import { edgeColorKey, edgeFade, nodeFade, nodeScale } from '../../lib/memoryGraph.js';

// The memory graph in 3D, drawn so thousands of memories stay smooth: memories are one instanced mesh, users
// another, entities a third, all edges one line-segments buffer. The force layout runs in a worker; positions arrive
// in a ref and are copied into the buffers on the next frame, so a layout tick never re-renders React.

const DIM = 0.82; // how far toward the background a node fades when something else is highlighted
const sphere = new THREE.SphereGeometry(1, 12, 8);
const box = new THREE.BoxGeometry(1.6, 1.6, 1.6);
const octahedron = new THREE.OctahedronGeometry(1.3);

// The layout worker for one graph and grouping: positions in a ref, `version` counted up on each change, so each
// buffer copies them once per change. A grouping with fixed `positions` (the overview) needs no worker; it is drawn
// once per mount, so a caller keys the component when it changes.
function useLayoutWorker(graph, grouping) {
  const positions = useRef(null);
  const version = useRef(0);
  const [state, setState] = useState({ ready: false, settling: false, radius: 0, run: 0 });
  const fixed = grouping?.positions ?? null;
  const fixedLayout = useMemo(
    () =>
      fixed
        ? {
            positions: { current: fixed },
            version: { current: 1 },
            ready: true,
            settling: false,
            // Seen from further back, so the near side of the sphere does not dwarf the far side
            radius: boundingRadius(fixed, graph.nodes.length) * 1.6,
            run: 1,
          }
        : null,
    [fixed, graph]
  );

  useEffect(() => {
    if (fixed) return undefined;
    positions.current = null;
    const worker = new Worker(new URL('./graphLayout.worker.js', import.meta.url), {
      type: 'module',
    });
    let first = true;
    worker.onmessage = event => {
      const { positions: next, done } = event.data;
      positions.current = next;
      version.current++;
      if (first || done) {
        const radius = boundingRadius(next, graph.nodes.length);
        setState(previous => ({
          ready: true,
          settling: !done,
          radius,
          run: previous.run + (done ? 1 : 0),
        }));
        first = false;
      }
    };
    worker.postMessage({
      type: 'start',
      count: graph.nodes.length,
      // Revoked links are history: they do not pull the layout
      edges: graph.layoutPairs,
      groups: grouping?.groups ?? null,
      groupCount: grouping?.labels.length ?? 0,
    });
    return () => worker.terminate();
  }, [graph, grouping, fixed]);

  return fixedLayout ?? { positions, version, ...state };
}

const position = (positions, i, target) =>
  target.set(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);

// One instanced mesh over `indices` (graph node indexes)
function NodeInstances({
  indices,
  geometry,
  layout,
  graph,
  mask,
  nodeColors,
  highlight,
  onSelect,
  onHover,
}) {
  const mesh = useRef();
  const matrix = useMemo(() => new THREE.Matrix4(), []);
  const point = useMemo(() => new THREE.Vector3(), []);
  const scales = useMemo(() => graph.nodes.map(nodeScale), [graph]);
  const seen = useRef(-1);

  useEffect(() => {
    const m = mesh.current;
    if (!m) return;
    const color = new THREE.Color();
    indices.forEach((i, k) => {
      color.setRGB(nodeColors[i * 3], nodeColors[i * 3 + 1], nodeColors[i * 3 + 2]);
      m.setColorAt(k, color);
    });
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }, [indices, nodeColors]);

  // Matrices change with positions, the filter mask and the highlight
  useEffect(() => {
    seen.current = -1;
  }, [mask, highlight]);

  useFrame(() => {
    const m = mesh.current;
    const positions = layout.positions.current;
    if (!m || !positions || seen.current === layout.version.current) return;
    seen.current = layout.version.current;
    indices.forEach((i, k) => {
      const big = highlight?.has(i) ? 1.6 : 1;
      const s = mask[i] ? scales[i] * big : 0;
      matrix.makeScale(s, s, s);
      matrix.setPosition(position(positions, i, point));
      m.setMatrixAt(k, matrix);
    });
    m.instanceMatrix.needsUpdate = true;
    m.boundingSphere = null;
  });

  if (!indices.length) return null;
  return (
    <instancedMesh
      ref={mesh}
      args={[geometry, undefined, indices.length]}
      onClick={event => {
        event.stopPropagation();
        onSelect(indices[event.instanceId]);
      }}
      onPointerMove={event => {
        event.stopPropagation();
        onHover(indices[event.instanceId]);
      }}
      onPointerOut={() => onHover(null)}
    >
      <meshLambertMaterial />
    </instancedMesh>
  );
}

// Every shown edge (all when `shownEdges` is null) between two shown nodes, as one line-segments buffer (a color
// per end)
function Edges({ graph, layout, mask, shownEdges, edgeColors }) {
  const lines = useRef();
  const buffers = useMemo(() => {
    const count = graph.edgeTypes.length;
    return { positions: new Float32Array(count * 6), colors: new Float32Array(count * 6) };
  }, [graph]);

  const seen = useRef(-1);
  useEffect(() => {
    seen.current = -1;
  }, [mask, shownEdges, edgeColors]);

  useFrame(() => {
    const line = lines.current;
    const positions = layout.positions.current;
    if (!line || !positions || seen.current === layout.version.current) return;
    seen.current = layout.version.current;
    const { edgePairs } = graph;
    let n = 0;
    const geometry = line.geometry;
    const out = geometry.attributes.position.array;
    const tint = geometry.attributes.color.array;
    for (let e = 0; e < graph.edgeTypes.length; e++) {
      const a = edgePairs[e * 2];
      const b = edgePairs[e * 2 + 1];
      if (!mask[a] || !mask[b] || (shownEdges && !shownEdges[e])) continue;
      for (let axis = 0; axis < 3; axis++) {
        out[n * 6 + axis] = positions[a * 3 + axis];
        out[n * 6 + 3 + axis] = positions[b * 3 + axis];
        tint[n * 6 + axis] = edgeColors[e * 6 + axis];
        tint[n * 6 + 3 + axis] = edgeColors[e * 6 + 3 + axis];
      }
      n++;
    }
    geometry.attributes.position.needsUpdate = true;
    geometry.attributes.color.needsUpdate = true;
    geometry.setDrawRange(0, n * 2);
    geometry.computeBoundingSphere();
  });

  return (
    <lineSegments ref={lines} raycast={() => null}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[buffers.positions, 3]} />
        <bufferAttribute attach="attributes-color" args={[buffers.colors, 3]} />
      </bufferGeometry>
      <lineBasicMaterial vertexColors transparent opacity={0.45} />
    </lineSegments>
  );
}

// The highlighted relationship path as a thick line through its nodes
function PathLine({ segments, layout, color }) {
  const line = useRef();
  const initial = useMemo(() => new Array(segments.length * 6).fill(0), [segments]);
  useFrame(() => {
    const positions = layout.positions.current;
    if (!line.current || !positions) return;
    const flat = new Array(segments.length * 6);
    segments.forEach(([a, b], s) => {
      for (let axis = 0; axis < 3; axis++) {
        flat[s * 6 + axis] = positions[a * 3 + axis];
        flat[s * 6 + 3 + axis] = positions[b * 3 + axis];
      }
    });
    line.current.geometry.setPositions(flat);
  });
  if (!segments.length) return null;
  return (
    <Line ref={line} points={initial} segments color={color} lineWidth={4} raycast={() => null} />
  );
}

// A billboard label that follows node `index` while the layout moves it
function NodeLabel({ index, layout, text, color }) {
  const group = useRef();
  const point = useMemo(() => new THREE.Vector3(), []);
  useFrame(() => {
    const positions = layout.positions.current;
    if (group.current && positions) group.current.position.copy(position(positions, index, point));
  });
  return (
    <group ref={group}>
      <Billboard position={[0, 3, 0]}>
        <Text
          fontSize={1.6}
          color={color}
          anchorX="center"
          anchorY="bottom"
          maxWidth={40}
          renderOrder={10}
          material-depthTest={false}
        >
          {text}
        </Text>
      </Billboard>
    </group>
  );
}

// Frames the whole graph when a layout settles, and flies to `focus` (a node index) when it changes
function CameraRig({ layout, focus, focusNonce }) {
  const { camera, controls } = useThree();
  const goal = useRef(null);
  const point = useMemo(() => new THREE.Vector3(), []);

  useEffect(() => {
    if (!layout.ready) return;
    // Far enough that the bounding sphere fits the narrower of the two fields of view
    const vertical = THREE.MathUtils.degToRad(camera.fov / 2);
    const horizontal = Math.atan(Math.tan(vertical) * camera.aspect);
    const distance = (layout.radius * 1.1) / Math.sin(Math.min(vertical, horizontal));
    goal.current = { target: new THREE.Vector3(0, 0, 0), distance: Math.max(40, distance) };
  }, [layout.ready, layout.run, layout.radius, camera]);

  useEffect(() => {
    const positions = layout.positions.current;
    if (focus === null || focus === undefined || !positions) return;
    goal.current = { target: position(positions, focus, new THREE.Vector3()), distance: 70 };
    // focusNonce asks again for the same node
  }, [focus, focusNonce, layout.positions]);

  useEffect(() => {
    if (!controls) return;
    const cancel = () => {
      goal.current = null;
    };
    controls.addEventListener('start', cancel);
    return () => controls.removeEventListener('start', cancel);
  }, [controls]);

  useFrame(() => {
    if (!goal.current || !controls) return;
    const { target, distance } = goal.current;
    controls.target.lerp(target, 0.12);
    const direction = point.copy(camera.position).sub(controls.target).normalize();
    const current = camera.position.distanceTo(controls.target);
    const next = current + (distance - current) * 0.12;
    camera.position.copy(controls.target).addScaledVector(direction, next);
    controls.update();
    if (controls.target.distanceTo(target) < 0.05 && Math.abs(next - distance) < 0.05)
      goal.current = null;
  });
  return null;
}

/**
 * Node colors as RGB floats, with everything outside `highlight` faded toward the background, and superseded memories
 * dimmed
 */
const buildNodeColors = (graph, colorOf, background, highlight) => {
  const out = new Float32Array(graph.nodes.length * 3);
  const color = new THREE.Color();
  const back = new THREE.Color(background);
  graph.nodes.forEach((node, i) => {
    color.set(colorOf(node));
    color.lerp(back, nodeFade(node));
    if (highlight && !highlight.has(i)) color.lerp(back, DIM);
    out[i * 3] = color.r;
    out[i * 3 + 1] = color.g;
    out[i * 3 + 2] = color.b;
  });
  return out;
};

// Edge colors as RGB floats for each end: the kind's color (memoryGraph.edgeColorKey), a supersession fading toward
// the older memory, a revoked link faded, and everything outside `highlight` faded further
const buildEdgeColors = (graph, colors, highlight) => {
  const out = new Float32Array(graph.edgeTypes.length * 6);
  const back = new THREE.Color(colors.background);
  const base = new THREE.Color();
  const color = new THREE.Color();
  for (let e = 0; e < graph.edgeTypes.length; e++) {
    base.set(colors[edgeColorKey(graph.edgeTypes[e])]);
    const fade = edgeFade(graph.edgeTypes[e], graph.edgeRevoked[e] === 1);
    const lit =
      !highlight ||
      (highlight.has(graph.edgePairs[e * 2]) && highlight.has(graph.edgePairs[e * 2 + 1]));
    [fade.start, fade.end].forEach((amount, end) => {
      color.copy(base).lerp(back, amount);
      if (!lit) color.lerp(back, DIM);
      out[e * 6 + end * 3] = color.r;
      out[e * 6 + end * 3 + 1] = color.g;
      out[e * 6 + end * 3 + 2] = color.b;
    });
  }
  return out;
};

function MemoryGraph3D({
  graph,
  grouping,
  mask,
  shownEdges = null,
  colorOf,
  colors,
  highlight,
  pathSegments,
  selected,
  onSelect,
  focus,
  focusNonce,
  onSettling,
}) {
  const layout = useLayoutWorker(graph, grouping);
  const [hovered, setHovered] = useState(null);
  const nodeColors = useMemo(
    () => buildNodeColors(graph, colorOf, colors.background, highlight),
    [graph, colorOf, colors.background, highlight]
  );
  const edgeColors = useMemo(
    () => buildEdgeColors(graph, colors, highlight),
    [graph, colors, highlight]
  );
  const anchors = useMemo(
    () =>
      grouping
        ? (grouping.positions ??
          groupAnchors(grouping.labels.length, anchorRadius(graph.nodes.length)))
        : null,
    [grouping, graph]
  );
  const labelLift = grouping?.labelLift ?? 6;

  useEffect(() => {
    onSettling?.(layout.settling);
  }, [layout.settling, onSettling]);

  const labelOf = i => {
    const node = graph.nodes[i];
    if (!node) return '';
    if (node.type === 'user') return `@${node.username}`;
    if (node.type === 'entity') return node.name;
    const text = node.contentPreview || '';
    return text.length > 60 ? `${text.slice(0, 60)}…` : text;
  };

  const shared = { layout, graph, mask, nodeColors, highlight, onSelect, onHover: setHovered };
  return (
    <Canvas
      camera={{ position: [0, 0, 120], fov: 60, near: 0.5, far: 20000 }}
      dpr={[1, 2]}
      onPointerMissed={() => onSelect(null)}
    >
      <color attach="background" args={[colors.background]} />
      <ambientLight intensity={1.4} />
      <pointLight position={[200, 200, 200]} intensity={1.2} decay={0} />
      <Edges
        graph={graph}
        layout={layout}
        mask={mask}
        shownEdges={shownEdges}
        edgeColors={edgeColors}
      />
      <NodeInstances indices={graph.memoryIdx} geometry={sphere} {...shared} />
      <NodeInstances indices={graph.userIdx} geometry={box} {...shared} />
      <NodeInstances indices={graph.entityIdx} geometry={octahedron} {...shared} />
      <PathLine segments={pathSegments} layout={layout} color={colors.primary} />
      {anchors &&
        grouping.labels.map((label, g) => (
          <Billboard
            key={`${label}-${g}`}
            position={[anchors[g * 3], anchors[g * 3 + 1] + labelLift, anchors[g * 3 + 2]]}
          >
            <Text
              fontSize={3}
              color={colors.textSecondary}
              outlineWidth={0.25}
              outlineColor={colors.background}
              anchorX="center"
              anchorY="bottom"
              maxWidth={60}
              renderOrder={10}
              material-depthTest={false}
            >
              {label}
            </Text>
          </Billboard>
        ))}
      {hovered !== null && hovered !== selected && mask[hovered] === 1 && (
        <NodeLabel
          index={hovered}
          layout={layout}
          text={labelOf(hovered)}
          color={colors.textPrimary}
        />
      )}
      {selected !== null && mask[selected] === 1 && (
        <NodeLabel
          index={selected}
          layout={layout}
          text={labelOf(selected)}
          color={colors.primary}
        />
      )}
      <OrbitControls
        makeDefault
        enableDamping
        dampingFactor={0.08}
        minDistance={5}
        maxDistance={Math.max(400, layout.radius * 6)}
      />
      <CameraRig layout={layout} focus={focus} focusNonce={focusNonce} />
    </Canvas>
  );
}

export default MemoryGraph3D;
