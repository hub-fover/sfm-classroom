'use strict';

(() => {
  const colors = ['#63efff', '#ffdd5e', '#ff91b8', '#a8ff92', '#cbb6ff', '#ffa369'];

  function photoRect(width, height, slotX, slotWidth, slotHeight) {
    const scale = Math.min(slotWidth / width, slotHeight / height);
    const photoWidth = width * scale;
    const photoHeight = height * scale;
    return {
      x: slotX + (slotWidth - photoWidth) / 2,
      y: (slotHeight - photoHeight) / 2,
      width: photoWidth,
      height: photoHeight
    };
  }

  function project(match, left, right, leftSize, rightSize) {
    if (!Array.isArray(match) || match.length !== 4 || !match.every(Number.isFinite)) return null;
    const [x1, y1, x2, y2] = match;
    if (x1 < 0 || y1 < 0 || x1 >= leftSize.width || y1 >= leftSize.height ||
        x2 < 0 || y2 < 0 || x2 >= rightSize.width || y2 >= rightSize.height) return null;
    return [
      left.x + x1 / leftSize.width * left.width,
      left.y + y1 / leftSize.height * left.height,
      right.x + x2 / rightSize.width * right.width,
      right.y + y2 / rightSize.height * right.height
    ];
  }

  // The engine samples in match quality order. Start with its first match,
  // then favor points separated from those already displayed in both views.
  function selectMatches(points, limit) {
    if (points.length <= limit) return points;
    const remaining = points.slice(1);
    const selected = [points[0]];
    while (selected.length < limit) {
      let best = -1;
      let bestDistance = -1;
      for (const [index, point] of remaining.entries()) {
        const distance = Math.min(...selected.map((other) =>
          Math.min(
            Math.hypot(point[0] - other[0], point[1] - other[1]),
            Math.hypot(point[2] - other[2], point[3] - other[3])
          )
        ));
        if (distance > bestDistance) {
          best = index;
          bestDistance = distance;
        }
      }
      selected.push(remaining.splice(best, 1)[0]);
    }
    return selected;
  }

  function drawLine(context, [x1, y1, x2, y2], color, compact) {
    context.beginPath();
    context.moveTo(x1, y1);
    context.lineTo(x2, y2);
    context.strokeStyle = 'rgba(10, 20, 40, .80)';
    context.lineWidth = compact ? 3 : 3.6;
    context.stroke();
    context.strokeStyle = color;
    context.lineWidth = compact ? 1.25 : 1.6;
    context.stroke();
  }

  function drawEndpoint(context, x, y, color, radius) {
    context.beginPath();
    context.arc(x, y, radius, 0, 2 * Math.PI);
    context.fillStyle = color;
    context.fill();
    context.strokeStyle = '#0a1428';
    context.lineWidth = 1.25;
    context.stroke();
  }

  function draw(canvas, left, right, matches) {
    const fallbackWidth = Math.min(900, Math.max(240, window.innerWidth - 56));
    const width = Math.floor(canvas.getBoundingClientRect().width || fallbackWidth);
    const compact = width < 500;
    const gap = compact ? 8 : 14;
    const slotWidth = (width - gap) / 2;
    const tallest = Math.max(slotWidth * left.height / left.width, slotWidth * right.height / right.width);
    const height = Math.ceil(Math.min(tallest, 430, Math.max(170, window.innerHeight * .52)));
    const a = photoRect(left.width, left.height, 0, slotWidth, height);
    const b = photoRect(right.width, right.height, slotWidth + gap, slotWidth, height);
    const points = matches
      .map((match) => project(match, a, b, left.coordinates, right.coordinates))
      .filter(Boolean);
    if (!points.length) throw new Error('没有可显示的匹配点。');

    const pixelRatio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('浏览器无法绘制匹配图。');
    context.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
    context.fillStyle = '#15243b';
    context.fillRect(0, 0, width, height);
    context.drawImage(left.image, a.x, a.y, a.width, a.height);
    context.drawImage(right.image, b.x, b.y, b.width, b.height);
    context.lineCap = 'round';

    const displayed = selectMatches(points, compact ? 12 : 18);
    displayed.forEach((line, index) => drawLine(context, line, colors[index % colors.length], compact));
    displayed.forEach(([x1, y1, x2, y2], index) => {
      const color = colors[index % colors.length];
      const radius = compact ? 2.8 : 3.5;
      drawEndpoint(context, x1, y1, color, radius);
      drawEndpoint(context, x2, y2, color, radius);
    });
    return { shown: displayed.length, total: points.length };
  }

  // By default the Blobs must be the working-size images sent to SfM. If an
  // image was resized for display, provide its worker input width and height.
  window.renderMatchPreview = async (canvas, { left, right, matches, leftSize, rightSize }) =>
    withDecodedImage(left, (imageA, widthA, heightA) =>
      withDecodedImage(right, (imageB, widthB, heightB) =>
        draw(canvas,
          { image: imageA, width: widthA, height: heightA, coordinates: leftSize ?? { width: widthA, height: heightA } },
          { image: imageB, width: widthB, height: heightB, coordinates: rightSize ?? { width: widthB, height: heightB } },
          matches
        )
      )
    );
})();
