(() => {
  "use strict";

  const initialYaw = -0.37;
  const initialPitch = 0.27;
  const cube = [
    [-0.55, -0.55, -0.55], [0.55, -0.55, -0.55],
    [0.55, 0.55, -0.55], [-0.55, 0.55, -0.55],
    [-0.55, -0.55, 0.55], [0.55, -0.55, 0.55],
    [0.55, 0.55, 0.55], [-0.55, 0.55, 0.55],
  ];
  const cubeEdges = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
  const cameraCorners = [[-0.075, -0.049, 0.12], [0.075, -0.049, 0.12], [0.075, 0.049, 0.12], [-0.075, 0.049, 0.12]];

  function clamp(value, minimum, maximum) {
    return Math.min(maximum, Math.max(minimum, value));
  }

  function hasPosition(value) {
    return value && [value.x, value.y, value.z].every(Number.isFinite);
  }

  function pointColor(point) {
    const channel = (value) => Number.isFinite(value) ? Math.round(clamp(value, 0, 255)) : 195;
    return `rgb(${channel(point.r)}, ${channel(point.g)}, ${channel(point.b)})`;
  }

  function line(context, from, to) {
    if (!from || !to) return;
    context.moveTo(from.x, from.y);
    context.lineTo(to.x, to.y);
  }

  class CloudViewer {
    constructor(canvas) {
      this.canvas = canvas;
      this.context = canvas.getContext("2d");
      this.points = [];
      this.cameras = [];
      this.cameraSpan = 0;
      this.pointers = new Map();
      this.showCameras = true;
      this.pointSize = 2;
      this.frame = null;
      this.mode = "points";
      this.surfaceRevision = 0;
      this.canvas.style.touchAction = "pan-y";
      if (!canvas.hasAttribute("tabindex")) canvas.tabIndex = 0;
      if (!canvas.hasAttribute("aria-label")) {
        canvas.setAttribute("aria-label", "三维点云。使用方向键旋转，使用加号和减号缩放，按 Home 恢复视角。");
      }
      this.connectGestures();
      this.sizeObserver = new ResizeObserver(() => this.schedule());
      this.sizeObserver.observe(canvas);
      this.reset();
    }

    setResult(result, view) {
      this.clearSurface();
      this.normalization = null;
      this.points = [];
      this.cameras = [];
      this.cameraSpan = 0;
      this.startingView = view;
      const points = result?.points?.filter(hasPosition) ?? [];
      if (points.length) {
        const axes = ["x", "y", "z"].map((axis) => points.map((point) => point[axis]).sort((a, b) => a - b));
        const low = Math.floor((points.length - 1) * 0.04);
        const high = Math.ceil((points.length - 1) * 0.96);
        const center = axes.map((axis) => (axis[low] + axis[high]) / 2);
        const extent = Math.max(...axes.map((axis) => axis[high] - axis[low]), 1e-8);
        const scale = 1.6 / extent;
        this.normalization = { center, scale };
        const normalize = ({ x, y, z }) => [x, y, z].map((value, index) => (value - center[index]) * scale);
        this.floor = (axes[1][high] - center[1]) / extent * 1.6 + 0.17;
        this.points = points.map((point) => ({ position: normalize(point), color: pointColor(point) }));
        this.cameras = (result.cameras ?? []).filter(hasPosition).map((camera) => ({
          position: normalize(camera),
          rotation: camera.rotation,
        }));
        for (const camera of this.cameras) {
          this.cameraSpan = Math.max(this.cameraSpan, Math.hypot(...camera.position));
        }
      }
      this.canvas.style.touchAction = this.points.length ? "none" : "pan-y";
      this.reset();
    }

    clear() {
      this.setResult(null);
    }

    async setSurface(surface, imageBlob) {
      this.clearSurface();
      const revision = this.surfaceRevision;
      const Renderer = window.SurfaceRenderer;
      if (!surface || !imageBlob || !this.normalization || !Renderer) return false;
      let photo;
      try {
        if (!this.surfaceRenderer) {
          const renderer = new Renderer(() => this.loseSurface(renderer));
          this.surfaceRenderer = renderer;
        }
        photo = await Renderer.decodeImage(imageBlob);
        if (revision !== this.surfaceRevision) return false;
        return this.surfaceRenderer.upload(surface, photo, this.normalization);
      } catch {
        return false;
      } finally {
        photo?.close?.();
      }
    }

    clearSurface() {
      this.surfaceRevision += 1;
      this.surfaceRenderer?.clear();
      this.mode = "points";
      this.schedule();
    }

    setMode(mode) {
      if (mode !== "points" && mode !== "surface") return false;
      if (mode === "surface" && !this.surfaceRenderer?.ready) return false;
      this.mode = mode;
      this.schedule();
      return true;
    }

    loseSurface(renderer) {
      if (renderer !== this.surfaceRenderer) return;
      this.clearSurface();
      this.surfaceRenderer = null;
      this.canvas.dispatchEvent(new Event("surfacelost"));
    }

    reset() {
      const { yaw, pitch, zoom } = this.startingView ?? {};
      this.yaw = Number.isFinite(yaw) ? yaw : initialYaw;
      this.pitch = Number.isFinite(pitch) ? clamp(pitch, -1.48, 1.48) : initialPitch;
      this.magnification = Number.isFinite(zoom) ? clamp(zoom, 0.2, 5.5) : 1;
      this.schedule();
    }

    setCamerasVisible(value) {
      this.showCameras = Boolean(value);
      this.schedule();
    }

    setPointSize(value) {
      const size = Number(value);
      if (!Number.isFinite(size)) return;
      this.pointSize = clamp(size, 0.75, 8);
      this.schedule();
    }

    zoom(factor) {
      if (!Number.isFinite(factor) || factor <= 0) return;
      const overview = Math.min(0.32, 0.85 / Math.max(1, this.cameraSpan));
      this.magnification = clamp(this.magnification * factor, overview, 5.5);
      this.schedule();
    }

    rotate(horizontal, vertical) {
      this.yaw = (this.yaw + horizontal) % (Math.PI * 2);
      this.pitch = clamp(this.pitch + vertical, -1.48, 1.48);
      this.schedule();
    }

    connectGestures() {
      const canvas = this.canvas;
      canvas.addEventListener("pointerdown", (event) => {
        if (!this.points.length || event.button !== 0 || this.pointers.size >= 2) return;
        canvas.focus({ preventScroll: true });
        canvas.setPointerCapture(event.pointerId);
        this.pointers.set(event.pointerId, [event.clientX, event.clientY]);
      });
      canvas.addEventListener("pointermove", (event) => {
        const previous = this.pointers.get(event.pointerId);
        if (!previous) return;
        const current = [event.clientX, event.clientY];
        this.pointers.set(event.pointerId, current);
        if (this.pointers.size === 1) {
          this.rotate((current[0] - previous[0]) * 0.008, (current[1] - previous[1]) * 0.008);
          return;
        }
        const other = Array.from(this.pointers).find(([id]) => id !== event.pointerId)[1];
        const oldDistance = Math.hypot(other[0] - previous[0], other[1] - previous[1]);
        const distance = Math.hypot(other[0] - current[0], other[1] - current[1]);
        if (oldDistance > 6) this.zoom(distance / oldDistance);
      });
      const endGesture = (event) => this.pointers.delete(event.pointerId);
      for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
        canvas.addEventListener(type, endGesture);
      }
      canvas.addEventListener("wheel", (event) => {
        if (!this.points.length) return;
        event.preventDefault();
        const multiplier = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 100 : 1;
        this.zoom(Math.exp(-clamp(event.deltaY * multiplier, -180, 180) * 0.0025));
      }, { passive: false });
      canvas.addEventListener("keydown", (event) => {
        if (!this.points.length) return;
        switch (event.key) {
          case "ArrowLeft": this.rotate(-0.12, 0); break;
          case "ArrowRight": this.rotate(0.12, 0); break;
          case "ArrowUp": this.rotate(0, -0.12); break;
          case "ArrowDown": this.rotate(0, 0.12); break;
          case "+": case "=": this.zoom(1.18); break;
          case "-": this.zoom(1 / 1.18); break;
          case "Home": this.reset(); break;
          default: return;
        }
        event.preventDefault();
      });
    }

    schedule() {
      if (this.frame !== null) return;
      this.frame = requestAnimationFrame(() => {
        this.frame = null;
        this.draw();
      });
    }

    draw() {
      const { canvas, context } = this;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (!context || width < 1 || height < 1) return;
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
      const pixelWidth = Math.round(width * pixelRatio);
      const pixelHeight = Math.round(height * pixelRatio);
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
      context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
      const empty = this.points.length === 0;
      const centerX = width * 0.5;
      const centerY = height * (empty ? 0.44 : 0.48);
      const background = context.createRadialGradient(centerX, centerY, 0, centerX, centerY, Math.max(width, height) * 0.62);
      background.addColorStop(0, "#14243b");
      background.addColorStop(1, "#0b1425");
      context.fillStyle = background;
      context.fillRect(0, 0, width, height);

      const cameraDistance = Math.max(4.8, this.cameraSpan * 2.5);
      const scale = Math.min(width, height) * (empty ? 0.31 : 0.42) * this.magnification * cameraDistance;
      const cosineYaw = Math.cos(this.yaw);
      const sineYaw = Math.sin(this.yaw);
      const cosinePitch = Math.cos(this.pitch);
      const sinePitch = Math.sin(this.pitch);
      const project = ([x, y, z]) => {
        const horizontal = x * cosineYaw + z * sineYaw;
        const yawDepth = z * cosineYaw - x * sineYaw;
        const vertical = y * cosinePitch - yawDepth * sinePitch;
        const depth = cameraDistance + yawDepth * cosinePitch + y * sinePitch;
        if (depth < 0.1) return null;
        return { x: centerX + horizontal * scale / depth, y: centerY + vertical * scale / depth, depth };
      };

      this.drawGrid(project, empty ? 0.59 : this.floor, empty);
      if (empty) {
        this.drawGuide(project);
        return;
      }

      const surfaceDrawn = this.mode === "surface" && this.drawSurface({
        width, height, pixelWidth, pixelHeight, centerX, centerY, scale, cameraDistance,
        cosineYaw, sineYaw, cosinePitch, sinePitch,
      });
      if (!surfaceDrawn) this.drawPoints(project, width, height, cameraDistance);
      if (this.showCameras) this.drawCameras(project);
    }

    drawSurface(view) {
      const renderer = this.surfaceRenderer;
      try {
        const rendered = renderer?.render(view);
        if (rendered) {
          this.context.drawImage(rendered, 0, 0, view.width, view.height);
          return true;
        }
      } catch {
        // Keep the reconstruction available through the Canvas point view.
      }
      this.loseSurface(renderer);
      return false;
    }

    drawPoints(project, width, height, cameraDistance) {
      const { context } = this;
      const projected = [];
      for (const point of this.points) {
        const screen = project(point.position);
        if (!screen || screen.x < -10 || screen.x > width + 10 || screen.y < -10 || screen.y > height + 10) continue;
        projected.push({ ...screen, color: point.color });
      }
      projected.sort((a, b) => b.depth - a.depth);
      context.globalAlpha = 0.94;
      for (const point of projected) {
        const size = clamp(this.pointSize * cameraDistance / point.depth, 0.8, 10);
        context.fillStyle = point.color;
        context.fillRect(point.x - size / 2, point.y - size / 2, size, size);
      }
      context.globalAlpha = 1;
    }

    drawGrid(project, height, empty) {
      const { context } = this;
      const extent = empty ? 2.1 : 1.8;
      const steps = empty ? 8 : 6;
      context.beginPath();
      for (let index = -steps; index <= steps; index += 1) {
        const offset = index * extent / steps;
        line(context, project([offset, height, -extent]), project([offset, height, extent]));
        line(context, project([-extent, height, offset]), project([extent, height, offset]));
      }
      context.lineWidth = 1;
      context.strokeStyle = empty ? "#83a3ca19" : "#83a3ca24";
      context.stroke();
    }

    drawGuide(project) {
      const { context } = this;
      const vertices = cube.map(project);
      context.beginPath();
      for (const [from, to] of cubeEdges) line(context, vertices[from], vertices[to]);
      context.lineWidth = 1.15;
      context.strokeStyle = "#87a9e17f";
      context.stroke();
      for (const [index, color, glow] of [[0, "#a8f2e5", "#69f5dc55"], [2, "#9eaeff", "#a382ff55"], [5, "#c3bcff", "#a382ff55"], [7, "#7cf8eb", "#69f5dc55"]]) {
        const vertex = vertices[index];
        if (!vertex) continue;
        const gradient = context.createRadialGradient(vertex.x, vertex.y, 0, vertex.x, vertex.y, 12);
        gradient.addColorStop(0, glow);
        gradient.addColorStop(1, "#00000000");
        context.fillStyle = gradient;
        context.fillRect(vertex.x - 12, vertex.y - 12, 24, 24);
        context.beginPath();
        context.arc(vertex.x, vertex.y, 2.5, 0, Math.PI * 2);
        context.fillStyle = color;
        context.fill();
      }
    }

    drawCameras(project) {
      const { context } = this;
      context.strokeStyle = "#74e8d3bd";
      context.fillStyle = "#abffee";
      context.lineWidth = 1.1;
      for (const camera of this.cameras) {
        const center = project(camera.position);
        if (!center) continue;
        const rotation = camera.rotation;
        if (rotation?.length === 9 && Array.from(rotation).every(Number.isFinite)) {
          const rim = cameraCorners.map(([x, y, z]) => project([
            camera.position[0] + rotation[0] * x + rotation[3] * y + rotation[6] * z,
            camera.position[1] + rotation[1] * x + rotation[4] * y + rotation[7] * z,
            camera.position[2] + rotation[2] * x + rotation[5] * y + rotation[8] * z,
          ]));
          context.beginPath();
          for (let index = 0; index < rim.length; index += 1) {
            line(context, center, rim[index]);
            line(context, rim[index], rim[(index + 1) % rim.length]);
          }
          context.stroke();
        }
        context.beginPath();
        context.arc(center.x, center.y, 2.2, 0, Math.PI * 2);
        context.fill();
      }
    }
  }

  window.CloudViewer = CloudViewer;
})();
