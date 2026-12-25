"use strict";

const receiptDesign = (() => {
  const width = 1080;
  const height = 1440;
  const sans = '"Hiragino Sans", "Yu Gothic", "Noto Sans CJK JP", system-ui, sans-serif';
  const serif = 'Georgia, "Hiragino Mincho ProN", "Yu Mincho", "Noto Serif CJK JP", serif';
  const mono = 'ui-monospace, "SF Mono", Consolas, monospace';
  const styles = {
    gallery: {
      paper: "#f7f5ef", matte: "#ebe6db", ink: "#2a2927", margin: 30, gap: 8, corner: 0,
      dateFont: `500 30px ${mono}`, noteFont: `550 53px ${serif}`, dateStep: 40, noteStep: 66, pad: 28,
    },
    magazine: {
      paper: "#f8f4ed", matte: "#e8ded2", ink: "#2d2826", margin: 42, gap: 14, corner: 0,
      dateFont: `600 27px ${sans}`, noteFont: `600 68px ${serif}`, dateStep: 38, noteStep: 82, pad: 28,
    },
    film: {
      paper: "#e1e9e7", matte: "#cddbd8", ink: "#1e3637", margin: 14, gap: 13, corner: 21,
      dateFont: `500 29px ${mono}`, noteFont: `650 48px ${sans}`, dateStep: 40, noteStep: 61, pad: 26,
    },
    postcard: {
      paper: "#f2e6d9", matte: "#eadcce", ink: "#362d2c", margin: 44, gap: 18, corner: 12,
      dateFont: `550 28px ${sans}`, noteFont: `500 49px ${serif}`, dateStep: 39, noteStep: 63, pad: 24,
    },
    fullbleed: {
      paper: "#241f2b", matte: "#3d3443", ink: "#fff8f1", margin: 0, gap: 7, corner: 0,
      dateFont: `700 35px ${mono}`, noteFont: `750 57px ${sans}`, dateStep: 40, noteStep: 71, pad: 28,
    },
  };

  function partitions(ratios) {
    const groups = [];
    const arrangements = [];
    function visit(start) {
      if (start === ratios.length) {
        arrangements.push(groups.slice());
        return;
      }
      for (let size = 1; size <= 4 && start + size <= ratios.length; size += 1) {
        groups.push(ratios.slice(start, start + size));
        visit(start + size);
        groups.pop();
      }
    }
    visit(0);
    return arrangements;
  }

  function makeFrames(groups, area, gap, columns) {
    const along = columns ? area.height : area.width;
    const across = columns ? area.width : area.height;
    // Bound the weights so an extreme panorama cannot shrink a neighbor to a strip.
    const weights = groups.map((group) => group.map((ratio) => Math.max(0.36, Math.min(2.8, ratio))));
    const sums = weights.map((group) => group.reduce((total, weight) => total + weight, 0));
    const ideal = weights.map((group, index) => (along - gap * (group.length - 1)) / sums[index]);
    const scale = (across - gap * (groups.length - 1)) / ideal.reduce((total, size) => total + size, 0);
    let crossOffset = 0;
    return weights.flatMap((group, index) => {
      const thickness = ideal[index] * scale;
      let offset = 0;
      const frames = group.map((weight) => {
        const length = weight * ideal[index];
        const frame = columns
          ? { x: area.x + crossOffset, y: area.y + offset, width: thickness, height: length }
          : { x: area.x + offset, y: area.y + crossOffset, width: length, height: thickness };
        offset += length + gap;
        return frame;
      });
      crossOffset += thickness + gap;
      return frames;
    });
  }

  function scoreFrames(frames, ratios, areaSize) {
    let score = 0;
    let coverage = 0;
    frames.forEach((frame, index) => {
      const relative = frame.width / frame.height / ratios[index];
      const retained = Math.min(relative, 1 / relative);
      const fraction = frame.width * frame.height / areaSize;
      coverage += fraction;
      frame.crop = retained >= 0.8;
      const shortest = Math.min(frame.width, frame.height);
      const comfortableSize = ratios.length <= 5 ? 215 : 155;
      score += fraction * (1 - retained) * (frame.crop ? 0.55 : 1);
      if (!frame.crop) score += 0.22;
      if (shortest < comfortableSize) score += 0.65 * (1 - shortest / comfortableSize) ** 2;
    });
    return score + 0.28 * (1 - coverage);
  }

  function findLayout(ratios, area, gap, preferColumns) {
    let best;
    for (const columns of [false, true]) {
      const oriented = columns ? ratios.map((ratio) => 1 / ratio) : ratios;
      for (const groups of partitions(oriented)) {
        const frames = makeFrames(groups, area, gap, columns);
        const score = scoreFrames(frames, ratios, area.width * area.height) + (preferColumns && !columns ? 0.06 : 0);
        if (!best || score < best.score) best = { frames, score };
      }
    }
    return best;
  }

  function splitLayout(ratios, area, gap, divider, hero) {
    let best;
    const cuts = hero ? [1] : Array.from({ length: ratios.length - 1 }, (_, index) => index + 1);
    for (const cut of cuts) {
      for (const vertical of (hero ? [true, false] : [false])) {
        for (const fraction of (hero ? [0.43, 0.51, 0.59] : [0.34, 0.45, 0.55, 0.66])) {
          const first = { ...area };
          const second = { ...area };
          if (vertical) {
            first.width = (area.width - gap) * fraction;
            second.x += first.width + gap;
            second.width -= first.width + gap;
          } else {
            first.height = (area.height - divider) * fraction;
            second.y += first.height + divider;
            second.height -= first.height + divider;
          }
          const frames = [
            ...findLayout(ratios.slice(0, cut), first, gap).frames,
            ...findLayout(ratios.slice(cut), second, gap).frames,
          ];
          const areaSize = area.width * area.height - divider * (vertical ? area.height : area.width);
          const imbalance = hero ? 0 : 0.14 * Math.abs(cut / ratios.length - 0.5);
          const score = scoreFrames(frames, ratios, areaSize) + imbalance;
          if (!best || score < best.score) best = { frames, score, dividerY: first.y + first.height };
        }
      }
    }
    return best;
  }

  function wrap(context, value, font, maxWidth) {
    context.font = font;
    const text = value.trim().replace(/\s+/g, " ");
    const tokens = typeof Intl.Segmenter === "function"
      ? Array.from(new Intl.Segmenter(undefined, { granularity: "word" }).segment(text), ({ segment }) => segment)
      : text.match(/[A-Za-z0-9]+|./gu) ?? [];
    const lines = [];
    let line = "";
    for (const token of tokens) {
      if (token === " ") {
        if (line) line += token;
        continue;
      }
      if (line && context.measureText(line + token).width > maxWidth) {
        lines.push(line.trimEnd());
        line = "";
      }
      if (context.measureText(token).width <= maxWidth) {
        line += token;
        continue;
      }
      // A long unbroken token still has to fit the line.
      for (const character of token) {
        if (line && context.measureText(line + character).width > maxWidth) {
          lines.push(line);
          line = "";
        }
        line += character;
      }
    }
    if (line) lines.push(line);
    return lines;
  }

  function insetForRotation(area, angle) {
    const sine = Math.abs(Math.sin(angle));
    const cosine = Math.cos(angle);
    const scale = Math.min(
      area.width / (area.width * cosine + area.height * sine),
      area.height / (area.height * cosine + area.width * sine),
    );
    const center = { x: area.x + area.width / 2, y: area.y + area.height / 2 };
    const width = area.width * scale;
    const height = area.height * scale;
    return { center, area: { x: center.x - width / 2, y: center.y - height / 2, width, height } };
  }

  function plan(context, images, options) {
    const { style, date, note } = options;
    const theme = styles[style];
    const { margin, gap, pad, dateStep, noteStep } = theme;
    const rail = style === "fullbleed" && date.trim() ? 74 : 0;
    const sideBySide = style === "postcard" && date.trim() && note.trim();
    const centered = style === "gallery" || style === "film";
    const textX = Math.max(margin, 16) + pad + rail;
    const textWidth = width - 2 * (Math.max(margin, 16) + pad) - rail;
    const dateWidth = sideBySide ? textWidth * 0.29 : textWidth;
    const noteWidth = sideBySide ? textWidth - dateWidth - 34 : textWidth;
    const dateLines = rail ? [] : wrap(context, date, theme.dateFont, dateWidth);
    const noteLines = wrap(context, note, theme.noteFont, noteWidth);
    const dateHeight = dateLines.length * dateStep;
    const noteHeight = noteLines.length * noteStep;
    const separator = dateHeight && noteHeight ? 8 : 0;
    const textHeight = sideBySide ? Math.max(dateHeight, noteHeight) : dateHeight + separator + noteHeight;
    const metadataHeight = textHeight ? textHeight + 2 * pad : 0;
    const internal = style === "gallery" && metadataHeight > 0 && images.length > 1;
    const top = style === "magazine" && metadataHeight > 0;
    const area = {
      x: margin + rail, y: margin + (top ? metadataHeight : 0),
      width: width - 2 * margin - rail, height: height - 2 * margin - (internal ? 0 : metadataHeight),
    };
    const ratios = images.map(({ width, height }) => width / height);
    const angle = style === "film" ? -Math.PI / 30 : 0;
    const rotated = insetForRotation(area, angle);
    let layout = internal
      ? splitLayout(ratios, area, gap, metadataHeight, false)
      : findLayout(ratios, rotated.area, gap, style === "film");
    if (style === "magazine" && images.length > 1) {
      const editorial = splitLayout(ratios, area, gap, gap, true);
      if (editorial.score <= layout.score + 0.2) layout = editorial;
    }
    const metadataY = internal ? layout.dividerY : top ? margin : area.y + area.height;
    return {
      area: rotated.area, frames: layout.frames, angle, center: rotated.center,
      metadataHeight, metadataY, internal, rail,
      text: [
        {
          lines: noteLines, font: theme.noteFont, step: noteStep,
          x: centered ? width / 2 : textX, y: metadataY + pad,
          align: centered ? "center" : "left", maxWidth: noteWidth,
        },
        {
          lines: dateLines, font: theme.dateFont, step: dateStep,
          x: centered ? width / 2 : sideBySide ? width - textX : textX,
          y: metadataY + pad + (sideBySide ? 0 : noteHeight + separator),
          align: centered ? "center" : sideBySide ? "right" : "left", maxWidth: dateWidth,
        },
      ],
    };
  }

  function photoPlacement(image, { width, height, crop }) {
    const scaleX = width / image.width;
    const scaleY = height / image.height;
    const scale = crop ? Math.max(scaleX, scaleY) : Math.min(scaleX, scaleY);
    const drawnWidth = image.width * scale;
    const drawnHeight = image.height * scale;
    const axis = crop && drawnWidth - width > 0.5 ? "x" : crop && drawnHeight - height > 0.5 ? "y" : null;
    return { drawnWidth, drawnHeight, axis };
  }

  function drawPhoto(context, image, frame, theme, position) {
    const { x, y, width, height } = frame;
    const { drawnWidth, drawnHeight, axis } = photoPlacement(image, frame);
    const offsetX = axis === "x" ? position?.x ?? 0.5 : 0.5;
    const offsetY = axis === "y" ? position?.y ?? 0.5 : 0.5;
    context.save();
    context.beginPath();
    const radius = Math.min(theme.corner, width / 2, height / 2);
    if (radius && context.roundRect) context.roundRect(x, y, width, height, radius);
    else context.rect(x, y, width, height);
    context.clip();
    context.fillStyle = theme.matte;
    context.fillRect(x, y, width, height);
    context.drawImage(image, x + (width - drawnWidth) * offsetX, y + (height - drawnHeight) * offsetY, drawnWidth, drawnHeight);
    context.restore();
  }

  function drawPaper(context, options, layout) {
    const { style, color } = options;
    context.fillStyle = styles[style].paper;
    context.fillRect(0, 0, width, height);
    if (style === "magazine" || style === "gallery") {
      const { area } = layout;
      context.fillStyle = color;
      context.fillRect(area.x, 0, style === "gallery" ? 104 : area.width, 6);
    }
    if (style === "postcard" || style === "film") {
      const gradient = context.createLinearGradient(0, 0, width, height);
      gradient.addColorStop(0, color + "56");
      gradient.addColorStop(0.52, color + "08");
      gradient.addColorStop(1, color + "39");
      context.fillStyle = gradient;
      context.fillRect(0, 0, width, height);
    }
    if (style === "postcard") {
      const { area } = layout;
      context.save();
      context.fillStyle = "#fffaf1";
      context.shadowColor = "#1f17172b";
      context.shadowBlur = 32;
      context.shadowOffsetY = 13;
      context.fillRect(area.x - 12, area.y - 12, area.width + 24, area.height + 24);
      context.restore();
    }
  }

  function drawTypeFrame(context, options, layout) {
    if (options.style !== "fullbleed") return;
    context.fillStyle = options.color;
    context.fillRect(width - 104, height - 6, 104, 6);
    if (!layout.rail) return;
    context.save();
    context.fillStyle = "#ece0dc";
    context.fillRect(0, 0, layout.rail, height);
    context.translate(layout.rail / 2, height / 2);
    context.rotate(-Math.PI / 2);
    context.font = styles.fullbleed.dateFont;
    context.fillStyle = "#241f2b";
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(options.date.trim(), 0, 0, height - 74);
    context.restore();
  }

  function draw(canvas, images, options) {
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    const theme = styles[options.style];
    const layout = plan(context, images, options);
    context.imageSmoothingQuality = "high";
    drawPaper(context, options, layout);
    context.save();
    if (layout.angle) {
      const { x, y } = layout.center;
      context.translate(x, y);
      context.rotate(layout.angle);
      context.translate(-x, -y);
    }
    layout.frames.forEach((frame, index) => drawPhoto(context, images[index], frame, theme, options.positions?.[index]));
    context.restore();
    drawTypeFrame(context, options, layout);
    context.fillStyle = theme.ink;
    context.textBaseline = "top";
    for (const block of layout.text) {
      context.font = block.font;
      context.textAlign = block.align;
      block.lines.forEach((line, index) => context.fillText(line, block.x, block.y + block.step * index));
    }
    return layout;
  }

  return { draw, photoPlacement };
})();
