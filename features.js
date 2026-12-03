(() => {
  "use strict";

  const draws = new WeakMap();

  function draw(canvas, image, imageWidth, imageHeight, points, width, height) {
    const fallbackWidth = Math.min(780, Math.max(180, window.innerWidth - 56));
    const viewWidth = Math.max(1, Math.floor(canvas.getBoundingClientRect().width || fallbackWidth));
    const heightLimit = Math.min(460, Math.max(150, window.innerHeight * 0.55));
    const viewHeight = Math.max(1, Math.round(Math.min(viewWidth * imageHeight / imageWidth, heightLimit)));
    const pixelRatio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(viewWidth * pixelRatio);
    canvas.height = Math.round(viewHeight * pixelRatio);

    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("浏览器无法绘制特征点图。");
    context.setTransform(canvas.width / viewWidth, 0, 0, canvas.height / viewHeight, 0, 0);
    context.fillStyle = "#122036";
    context.fillRect(0, 0, viewWidth, viewHeight);
    const scale = Math.min(viewWidth / imageWidth, viewHeight / imageHeight);
    const photoWidth = imageWidth * scale;
    const photoHeight = imageHeight * scale;
    const left = (viewWidth - photoWidth) / 2;
    const top = (viewHeight - photoHeight) / 2;
    context.drawImage(image, left, top, photoWidth, photoHeight);

    const hasWorkingSize = Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0;
    const sourceWidth = hasWorkingSize ? width : imageWidth;
    const sourceHeight = hasWorkingSize ? height : imageHeight;
    const radius = viewWidth < 480 ? 2.1 : 2.6;
    let shown = 0;
    context.beginPath();
    for (const point of Array.isArray(points) ? points : []) {
      if (!Array.isArray(point)) continue;
      const [x, y] = point;
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x >= sourceWidth || y < 0 || y >= sourceHeight) continue;
      const screenX = left + x * photoWidth / sourceWidth;
      const screenY = top + y * photoHeight / sourceHeight;
      context.moveTo(screenX + radius, screenY);
      context.arc(screenX, screenY, radius, 0, Math.PI * 2);
      shown += 1;
    }
    context.lineWidth = 1.6;
    context.strokeStyle = "#071527";
    context.stroke();
    context.fillStyle = "#62eeff";
    context.fill();
    return { shown };
  }

  window.renderFeaturePreview = async (canvas, { photo, points, width, height }) => {
    const request = (draws.get(canvas) ?? 0) + 1;
    draws.set(canvas, request);
    return withDecodedImage(photo, (image, imageWidth, imageHeight) => {
      if (draws.get(canvas) !== request) return { shown: 0 };
      return draw(canvas, image, imageWidth, imageHeight, points, width, height);
    });
  };
})();
