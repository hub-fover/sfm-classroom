"use strict";

(() => {
  const minimumPoints = 18;
  const minimumFaces = 12;

  function projectForCamera(points, camera, frame, focalFactor) {
    if (!frame || !(frame.width > 0) || !(frame.height > 0) || camera.rotation?.length !== 9) return null;
    const { width, height } = frame;
    const longEdge = Math.max(width, height);
    const focal = focalFactor * longEdge;
    const [r0, r1, r2, r3, r4, r5, r6, r7, r8] = camera.rotation;
    const pixelsPerCell = Math.max(1, longEdge / 650);
    const stride = Math.ceil(width / pixelsPerCell);
    const visible = new Map();

    for (const point of points) {
      const x = point.x - camera.x;
      const y = point.y - camera.y;
      const z = point.z - camera.z;
      const depth = r6 * x + r7 * y + r8 * z;
      if (!(depth > 0)) continue;
      const u = width / 2 + focal * (r0 * x + r1 * y + r2 * z) / depth;
      const v = height / 2 + focal * (r3 * x + r4 * y + r5 * z) / depth;
      if (!(u >= 0 && u < width && v >= 0 && v < height)) continue;
      const cell = Math.floor(u / pixelsPerCell) + Math.floor(v / pixelsPerCell) * stride;
      const previous = visible.get(cell);
      if (!previous || depth < previous.depth) visible.set(cell, { point, depth, u, v });
    }
    if (visible.size < minimumPoints) return null;

    const vertices = Array.from(visible.values());
    const coverageCols = Math.ceil(24 * width / longEdge);
    const coverageRows = Math.ceil(24 * height / longEdge);
    const coverage = new Set(vertices.map(({ u, v }) =>
      Math.floor(u / width * coverageCols) + Math.floor(v / height * coverageRows) * coverageCols));
    return {
      imageIndex: camera.index,
      width,
      height,
      longEdge,
      focal,
      vertices,
      rank: visible.size * (0.65 + 0.35 * coverage.size / (coverageCols * coverageRows)),
    };
  }

  const pixelDistance = (a, b) => Math.hypot(a.u - b.u, a.v - b.v);

  function quantile(values, fraction) {
    values.sort((a, b) => a - b);
    return values[Math.floor(fraction * (values.length - 1))];
  }

  function findLocalSpacing(vertices, triangles) {
    const shortest = new Float64Array(vertices.length).fill(Infinity);
    for (let index = 0; index < triangles.length; index += 3) {
      for (let corner = 0; corner < 3; corner += 1) {
        const a = triangles[index + corner];
        const b = triangles[index + (corner + 1) % 3];
        const distance = pixelDistance(vertices[a], vertices[b]);
        shortest[a] = Math.min(shortest[a], distance);
        shortest[b] = Math.min(shortest[b], distance);
      }
    }
    return shortest;
  }

  function edgeIsSupported(a, b, localLimit, focal) {
    const separation = pixelDistance(a, b);
    if (separation > localLimit) return false;
    const depth = (a.depth + b.depth) / 2;
    const sampleSpacing = separation / focal * depth;
    const spatialDistance = Math.hypot(a.point.x - b.point.x, a.point.y - b.point.y, a.point.z - b.point.z);
    // A depth jump across a short image edge usually joins different surfaces.
    return Math.abs(a.depth - b.depth) < depth * 0.12 &&
      spatialDistance < 5.0 * sampleSpacing + depth * 0.012;
  }

  function keepSupportedComponents(accepted, halfedges) {
    const visited = new Uint8Array(accepted.length);
    const components = [];
    let largest = 0;
    for (let index = 0; index < accepted.length; index += 1) {
      if (!accepted[index] || visited[index]) continue;
      const component = [index];
      visited[index] = 1;
      for (let cursor = 0; cursor < component.length; cursor += 1) {
        const face = component[cursor];
        for (let offset = 0; offset < 3; offset += 1) {
          const edge = halfedges[face * 3 + offset];
          if (edge === -1) continue;
          const adjacent = Math.floor(edge / 3);
          if (!accepted[adjacent] || visited[adjacent]) continue;
          component.push(adjacent);
          visited[adjacent] = 1;
        }
      }
      components.push(component);
      largest = Math.max(largest, component.length);
    }
    const minimumSize = Math.max(4, largest * 0.006);
    return components.filter((component) => component.length >= minimumSize);
  }

  function buildFromProjection(camera) {
    const { vertices, width, height, longEdge, focal } = camera;
    const { triangles, halfedges } = window.Delaunator.from(vertices, ({ u }) => u, ({ v }) => v);
    if (triangles.length < minimumFaces * 3) return null;
    const spacing = findLocalSpacing(vertices, triangles);
    const typical = quantile(Array.from(spacing).filter(Number.isFinite), 0.6);
    const maxEdge = Math.min(longEdge * 0.075, Math.max(longEdge * 0.035, 6 * typical));
    const accepted = new Uint8Array(triangles.length / 3);
    const area = new Float64Array(accepted.length);
    for (let face = 0; face < accepted.length; face += 1) {
      const [a, b, c] = triangles.subarray(face * 3, face * 3 + 3);
      const p = vertices[a];
      const q = vertices[b];
      const r = vertices[c];
      const localLimit = Math.min(maxEdge, Math.max(typical, spacing[a], spacing[b], spacing[c]) * 4.5);
      const doubleArea = (q.u - p.u) * (r.v - p.v) - (q.v - p.v) * (r.u - p.u);
      if (Math.abs(doubleArea) < 0.75 ||
          !edgeIsSupported(p, q, localLimit, focal) ||
          !edgeIsSupported(q, r, localLimit, focal) ||
          !edgeIsSupported(r, p, localLimit, focal)) continue;
      accepted[face] = 1;
      area[face] = doubleArea;
    }

    const components = keepSupportedComponents(accepted, halfedges);
    const triangleCount = components.reduce((total, component) => total + component.length, 0);
    if (triangleCount < minimumFaces) return null;
    const positions = new Float32Array(triangleCount * 9);
    const uv = new Float32Array(triangleCount * 6);
    let vertexOffset = 0;
    let surfaceArea = 0;
    for (const component of components) {
      for (const face of component) {
        const [a, b, c] = triangles.subarray(face * 3, face * 3 + 3);
        surfaceArea += Math.abs(area[face]) / 2;
        // A negative signed area in image coordinates gives a normal facing
        // the source camera with the worker's right-handed x-right/y-down/z-forward convention.
        const indices = area[face] < 0 ? [a, b, c] : [a, c, b];
        for (const index of indices) {
          const { point, u, v } = vertices[index];
          positions.set([point.x, point.y, point.z], vertexOffset * 3);
          uv.set([u / width, v / height], vertexOffset * 2);
          vertexOffset += 1;
        }
      }
    }
    const coverage = surfaceArea / (width * height);
    const quality = triangleCount * Math.sqrt(coverage);
    const diagnostics = { projectedPoints: vertices.length, candidateTriangles: triangles.length / 3, textureCoverage: coverage };
    return { imageIndex: camera.imageIndex, positions, uv, triangleCount, diagnostics, quality };
  }

  // frames are indexed by original photo order and use the pixel dimensions
  // passed to the worker. Each output face is three world vertices with
  // coordinates for one photograph, with texture origin at its upper left.
  window.buildTexturedSurface = function buildTexturedSurface(result, frames) {
    const focal = result?.stats?.focalFactor;
    if (!Number.isFinite(focal) || focal <= 0 || !result.cameras?.length ||
        !result.points?.length || !window.Delaunator) return null;
    const candidates = result.cameras
      .map((camera) => projectForCamera(result.points, camera, frames[camera.index], focal))
      .filter(Boolean)
      .sort((a, b) => b.rank - a.rank)
      .slice(0, 4);
    let best = null;
    for (const candidate of candidates) {
      const surface = buildFromProjection(candidate);
      if (surface && (!best || surface.quality > best.quality)) best = surface;
    }
    if (!best) return null;
    const { imageIndex, positions, uv, triangleCount, diagnostics } = best;
    return { imageIndex, positions, uv, triangleCount, diagnostics };
  };
})();
