/**
 * Delaunay triangulation using Bowyer-Watson algorithm
 * Generates natural-looking connectivity graph from room centers
 */

const { euclideanDistance } = require('../core/geometry');

/**
 * Triangle in Delaunay triangulation
 * @typedef {Object} Triangle
 * @property {number[]} vertices - Indices of 3 vertices [i, j, k]
 * @property {Object} circumcircle - {x, y, r} center and radius
 */

/**
 * Calculate circumcircle of triangle
 * @param {Object} a - Point {x, y}
 * @param {Object} b - Point {x, y}
 * @param {Object} c - Point {x, y}
 * @returns {Object} {x, y, r} or null if degenerate
 */
function circumcircle(a, b, c) {
  const ax = a.x - c.x;
  const ay = a.y - c.y;
  const bx = b.x - c.x;
  const by = b.y - c.y;

  const m = ax * (a.x + c.x) + ay * (a.y + c.y);
  const u = bx * (b.x + c.x) + by * (b.y + c.y);
  const d = 2 * (ax * by - ay * bx);

  if (Math.abs(d) < 1e-10) return null; // Degenerate

  const x = (by * m - ay * u) / d;
  const y = (ax * u - bx * m) / d;
  const r = Math.sqrt((c.x - x) ** 2 + (c.y - y) ** 2);

  return { x, y, r };
}

/**
 * Check if point is inside triangle's circumcircle
 * @param {Object} point - {x, y}
 * @param {Object} circle - {x, y, r}
 * @returns {boolean}
 */
function inCircumcircle(point, circle) {
  const dx = point.x - circle.x;
  const dy = point.y - circle.y;
  return dx * dx + dy * dy <= circle.r * circle.r + 1e-10;
}

/**
 * Bowyer-Watson Delaunay triangulation
 * @param {Object[]} points - Array of {x, y} points
 * @returns {Triangle[]}
 */
function delaunayTriangulation(points) {
  if (points.length < 3) return [];

  // Find bounding box
  let minX = Infinity, minY = Infinity;
  let maxX = -Infinity, maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }

  // Create super triangle (contains all points)
  const dx = maxX - minX;
  const dy = maxY - minY;
  const deltaMax = Math.max(dx, dy) * 2;

  const superTriangle = [
    { x: minX - deltaMax, y: minY - deltaMax },
    { x: minX + deltaMax * 3, y: minY - deltaMax },
    { x: minX - deltaMax, y: minY + deltaMax * 3 }
  ];

  const allPoints = [...superTriangle, ...points];
  const triangles = [];

  // Add super triangle
  const cc = circumcircle(superTriangle[0], superTriangle[1], superTriangle[2]);
  if (cc) {
    triangles.push({
      vertices: [0, 1, 2],
      circumcircle: cc
    });
  }

  // Incrementally add points
  for (let i = 0; i < points.length; i++) {
    const point = points[i];
    const pointIdx = 3 + i;
    const badTriangles = [];

    // Find triangles whose circumcircle contains the point
    for (let j = 0; j < triangles.length; j++) {
      if (inCircumcircle(point, triangles[j].circumcircle)) {
        badTriangles.push(j);
      }
    }

    // Find boundary edges of bad triangles
    const polygon = [];
    for (const badIdx of badTriangles) {
      const tri = triangles[badIdx];
      const edges = [
        [tri.vertices[0], tri.vertices[1]],
        [tri.vertices[1], tri.vertices[2]],
        [tri.vertices[2], tri.vertices[0]]
      ];

      for (const edge of edges) {
        let shared = false;
        for (const otherIdx of badTriangles) {
          if (otherIdx === badIdx) continue;
          const otherTri = triangles[otherIdx];
          const hasEdge =
            (otherTri.vertices.includes(edge[0]) && otherTri.vertices.includes(edge[1]));
          if (hasEdge) {
            shared = true;
            break;
          }
        }
        if (!shared) {
          polygon.push(edge);
        }
      }
    }

    // Remove bad triangles (reverse order to preserve indices)
    for (let j = badTriangles.length - 1; j >= 0; j--) {
      triangles.splice(badTriangles[j], 1);
    }

    // Create new triangles from polygon edges
    for (const edge of polygon) {
      const cc = circumcircle(
        allPoints[edge[0]],
        allPoints[edge[1]],
        allPoints[pointIdx]
      );
      if (cc) {
        triangles.push({
          vertices: [edge[0], edge[1], pointIdx],
          circumcircle: cc
        });
      }
    }
  }

  // Remove triangles containing super triangle vertices
  const result = triangles.filter(tri =>
    tri.vertices.every(v => v >= 3)
  );

  // Adjust indices (remove super triangle offset)
  return result.map(tri => ({
    vertices: tri.vertices.map(v => v - 3),
    circumcircle: tri.circumcircle
  }));
}

/**
 * Convert triangulation to edge list
 * @param {Triangle[]} triangles
 * @param {Object[]} points - Original points for distance calc
 * @returns {Object[]} Array of {from, to, weight}
 */
function triangulationToEdges(triangles, points) {
  const edges = new Map();

  for (const tri of triangles) {
    const [a, b, c] = tri.vertices;

    // Add three edges (use sorted key to avoid duplicates)
    addEdge(edges, points, a, b);
    addEdge(edges, points, b, c);
    addEdge(edges, points, c, a);
  }

  return Array.from(edges.values());
}

/**
 * Helper to add edge with distance weight
 * @param {Map} edges
 * @param {Object[]} points
 * @param {number} i
 * @param {number} j
 */
function addEdge(edges, points, i, j) {
  const key = i < j ? `${i}-${j}` : `${j}-${i}`;
  if (!edges.has(key)) {
    edges.set(key, {
      from: i,
      to: j,
      weight: euclideanDistance(points[i], points[j])
    });
  }
}

module.exports = {
  delaunayTriangulation,
  triangulationToEdges,
  circumcircle,
  inCircumcircle
};
