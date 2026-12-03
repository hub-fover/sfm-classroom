(() => {
  "use strict";

  const diagramWidth = 360;
  const diagramHeight = 244;
  const object = { x: 180, y: 100 };
  const distance = 112;
  const orbitAngles = [Math.PI * 0.82, Math.PI / 2, Math.PI * 0.18];
  const straightAhead = -Math.PI / 2;
  const turnAngles = [straightAhead - 0.16, straightAhead + 0.16, straightAhead];
  const orbitColor = "#2858df";
  const turnColor = "#9b5912";

  function around(center, radius, angle) {
    return { x: center.x + radius * Math.cos(angle), y: center.y + radius * Math.sin(angle) };
  }

  function segment(context, start, end) {
    context.beginPath();
    context.moveTo(start.x, start.y);
    context.lineTo(end.x, end.y);
    context.stroke();
  }

  function circle(context, center, radius) {
    context.beginPath();
    context.arc(center.x, center.y, radius, 0, Math.PI * 2);
  }

  function drawView(context, position, direction, isOrbit, active) {
    const width = isOrbit ? 0.27 : 0.29;
    const length = 139;
    context.save();
    context.beginPath();
    context.moveTo(position.x, position.y);
    context.arc(position.x, position.y, length, direction - width, direction + width);
    context.closePath();
    context.fillStyle = isOrbit ? "#2858df11" : active ? "#efae4528" : "#efae4512";
    context.fill();
    context.strokeStyle = isOrbit ? "#2858df4d" : active ? "#9b591270" : "#9b59124f";
    context.lineWidth = active ? 1.45 : 1.1;
    if (!active) context.setLineDash([3, 3]);
    context.stroke();
    context.setLineDash([2, 4]);
    context.strokeStyle = isOrbit ? "#2858df8c" : "#9b5912a6";
    segment(context, position, around(position, length, direction));
    context.restore();
  }

  function drawCamera(context, position, direction) {
    context.save();
    context.translate(position.x, position.y);
    context.rotate(direction);
    context.shadowColor = "#0b142526";
    context.shadowBlur = 7;
    context.shadowOffsetY = 2;
    context.fillStyle = orbitColor;
    context.beginPath();
    context.moveTo(-9, -10);
    context.lineTo(7, -10);
    context.quadraticCurveTo(10, -10, 10, -7);
    context.lineTo(10, -4);
    context.lineTo(14, -2);
    context.lineTo(14, 2);
    context.lineTo(10, 4);
    context.lineTo(10, 7);
    context.quadraticCurveTo(10, 10, 7, 10);
    context.lineTo(-9, 10);
    context.quadraticCurveTo(-12, 10, -12, 7);
    context.lineTo(-12, -7);
    context.quadraticCurveTo(-12, -10, -9, -10);
    context.fill();
    context.shadowColor = "transparent";
    circle(context, { x: 0, y: 0 }, 2.7);
    context.fillStyle = "#fff";
    context.fill();
    context.restore();
  }

  function drawObject(context) {
    circle(context, object, 28);
    context.fillStyle = "#fff";
    context.fill();
    context.strokeStyle = "#b7c9ed";
    context.lineWidth = 1.2;
    context.stroke();

    context.save();
    context.translate(object.x, object.y);
    context.rotate(-0.19);
    context.fillStyle = "#0b1425";
    context.fillRect(-14, -14, 28, 28);
    context.fillStyle = "#537bf3";
    context.fillRect(-11, -11, 22, 22);
    context.fillStyle = "#dce6ff";
    context.fillRect(-10, -10, 8, 8);
    context.fillRect(3, 3, 6, 6);
    context.fillStyle = "#2858df";
    context.fillRect(3, -10, 6, 6);
    context.restore();
  }

  function drawOrbit(context) {
    const poses = orbitAngles.map((angle) => ({ position: around(object, distance, angle), direction: angle - Math.PI }));
    for (const { position, direction } of poses) {
      drawView(context, position, direction, true, true);
    }
    context.save();
    context.beginPath();
    context.arc(object.x, object.y, distance, Math.PI * 0.12, Math.PI * 0.88);
    context.setLineDash([5, 5]);
    context.lineWidth = 1.65;
    context.strokeStyle = orbitColor;
    context.stroke();
    context.restore();
    for (const { position, direction } of poses) {
      drawCamera(context, position, direction);
    }
  }

  function drawTurn(context) {
    const position = around(object, distance, Math.PI / 2);
    for (const direction of turnAngles) {
      drawView(context, position, direction, false, direction === straightAhead);
    }
    context.save();
    context.beginPath();
    context.arc(position.x, position.y, 23, straightAhead - 0.47, straightAhead + 0.47);
    context.strokeStyle = turnColor;
    context.lineWidth = 1.7;
    context.stroke();
    for (const direction of [straightAhead - 0.47, straightAhead + 0.47]) {
      circle(context, around(position, 23, direction), 2.1);
      context.fillStyle = turnColor;
      context.fill();
    }
    context.restore();
    drawCamera(context, position, straightAhead);
  }

  class CapturePlan {
    constructor(canvas) {
      this.canvas = canvas;
      this.context = canvas.getContext("2d");
      this.mode = "orbit";
      this.frame = null;
      this.sizeObserver = new ResizeObserver(() => this.schedule());
      this.sizeObserver.observe(canvas);
      this.schedule();
    }

    setMode(mode) {
      if ((mode !== "orbit" && mode !== "turn") || mode === this.mode) return;
      this.mode = mode;
      this.schedule();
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
      if (!context || width === 0 || height === 0) return;

      const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
      const pixelWidth = Math.round(width * pixelRatio);
      const pixelHeight = Math.round(height * pixelRatio);
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
      context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
      context.clearRect(0, 0, width, height);
      const scale = Math.min(width / diagramWidth, height / diagramHeight);
      context.translate((width - diagramWidth * scale) / 2, (height - diagramHeight * scale) / 2);
      context.scale(scale, scale);
      if (this.mode === "orbit") drawOrbit(context);
      else drawTurn(context);
      drawObject(context);
    }
  }

  window.CapturePlan = CapturePlan;
})();
