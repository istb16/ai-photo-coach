"use strict";

const receiptDesign = (() => {
  const width = 1080;
  const height = 1440;
  const sans = '"Hiragino Sans", "Yu Gothic", "Noto Sans CJK JP", system-ui, sans-serif';
  const serif = 'Georgia, "Hiragino Mincho ProN", "Yu Mincho", "Noto Serif CJK JP", serif';
  const mono = 'ui-monospace, "SF Mono", Consolas, monospace';
  const styles = {
    gallery: {
      paper: "#f8f8f3", matte: "#e9e8df", ink: "#21322b", margin: 36, gap: 12,
      dateFont: `650 28px ${sans}`, noteFont: `550 36px ${sans}`, pad: 24,
    },
    magazine: {
      paper: "#f4f0e6", matte: "#e6ddcb", ink: "#29231f", margin: 46, gap: 9,
      dateFont: `500 30px ${serif}`, noteFont: `700 46px ${serif}`, pad: 27,
    },
    film: {
      paper: "#242526", matte: "#363636", ink: "#f7efe3", margin: 45, gap: 14,
      dateFont: `500 27px ${mono}`, noteFont: `500 33px ${sans}`, pad: 22,
    },
    postcard: {
      paper: "#fbefe0", matte: "#e8d6bc", ink: "#392e28", margin: 43, gap: 19,
      dateFont: `600 27px ${sans}`, noteFont: `500 36px ${serif}`, pad: 23,
    },
    fullbleed: {
      paper: "#181e1c", matte: "#2f3734", ink: "#f8f7f1", margin: 0, gap: 4,
      dateFont: `650 28px ${sans}`, noteFont: `700 37px ${sans}`, pad: 31,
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

  function findLayout(ratios, area, gap) {
    let best;
    for (const columns of [false, true]) {
      const oriented = columns ? ratios.map((ratio) => 1 / ratio) : ratios;
      for (const groups of partitions(oriented)) {
        const frames = makeFrames(groups, area, gap, columns);
        let score = 0;
        let coverage = 0;
        frames.forEach((frame, index) => {
          const relativeRatio = frame.width / frame.height / ratios[index];
          const retained = Math.min(relativeRatio, 1 / relativeRatio);
          const areaFraction = frame.width * frame.height / (area.width * area.height);
          coverage += areaFraction;
          frame.crop = retained >= 0.8;
          // Favor candidates with less empty area, modest cropping, and usable small photos.
          const shortest = Math.min(frame.width, frame.height);
          score += areaFraction * (1 - retained) * (frame.crop ? 0.55 : 1);
          if (!frame.crop) score += 0.22;
          if (shortest < 120) score += 0.65 * (1 - shortest / 120) ** 2;
        });
        score += 0.28 * (1 - coverage);
        if (!best || score < best.score) best = { frames, score };
      }
    }
    return best.frames;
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

  function plan(context, images, options) {
    const { style, date, note } = options;
    const theme = styles[style];
    const { margin, gap, pad } = theme;
    const textX = Math.max(margin, 27) + pad;
    const textWidth = width - 2 * textX;
    const sideBySide = style === "postcard" && date.trim() && note.trim();
    const dateWidth = sideBySide ? textWidth * 0.34 : textWidth;
    const noteWidth = sideBySide ? textWidth - dateWidth - 30 : textWidth;
    const dateLines = wrap(context, date, theme.dateFont, dateWidth);
    const noteLines = wrap(context, note, theme.noteFont, noteWidth);
    const dateStep = 36;
    const noteStep = style === "magazine" ? 58 : 47;
    const dateHeight = dateLines.length * dateStep;
    const noteHeight = noteLines.length * noteStep;
    const separator = dateHeight && noteHeight ? 6 : 0;
    const textHeight = sideBySide ? Math.max(dateHeight, noteHeight) : dateHeight + separator + noteHeight;
    const metadataHeight = textHeight ? textHeight + 2 * pad : 0;
    const top = style === "magazine" && metadataHeight > 0;
    const area = {
      x: margin, y: margin + (top ? metadataHeight : 0),
      width: width - 2 * margin, height: height - 2 * margin - metadataHeight,
    };
    const ratios = images.map(({ width, height }) => width / height);
    const frames = findLayout(ratios, area, gap);
    const metadataY = top ? margin : area.y + area.height;
    const noteOffset = sideBySide ? 0 : dateHeight + separator;
    return {
      area, frames, metadataHeight, metadataY,
      text: [
        {
          lines: dateLines, font: theme.dateFont, step: dateStep,
          x: sideBySide ? width - textX : textX, y: metadataY + pad,
          align: sideBySide ? "right" : "left", maxWidth: dateWidth,
        },
        {
          lines: noteLines, font: theme.noteFont, step: noteStep,
          x: textX, y: metadataY + pad + noteOffset, align: "left", maxWidth: noteWidth,
        },
      ],
    };
  }

  function drawPhoto(context, image, frame, matte) {
    const { x, y, width, height, crop } = frame;
    const scaleX = width / image.width;
    const scaleY = height / image.height;
    const scale = crop ? Math.max(scaleX, scaleY) : Math.min(scaleX, scaleY);
    const drawnWidth = image.width * scale;
    const drawnHeight = image.height * scale;
    context.save();
    context.beginPath();
    context.rect(x, y, width, height);
    context.clip();
    context.fillStyle = matte;
    context.fillRect(x, y, width, height);
    context.drawImage(image, x + (width - drawnWidth) / 2, y + (height - drawnHeight) / 2, drawnWidth, drawnHeight);
    context.restore();
  }

  function drawAccent(context, options, layout) {
    const { style, color } = options;
    const { margin } = styles[style];
    const { metadataHeight, metadataY } = layout;
    context.fillStyle = color;
    if (style === "film") {
      context.fillRect(0, 0, width, 8);
      context.fillRect(0, height - 8, width, 8);
      context.fillStyle = "#e8e0d0";
      for (let y = 60; y < height - 40; y += 59) {
        context.fillRect(14, y, 15, 24);
        context.fillRect(width - 29, y, 15, 24);
      }
    } else if (style === "fullbleed") {
      context.fillRect(0, metadataHeight ? metadataY : height - 7, width, 7);
    } else if (style === "magazine") {
      context.fillRect(margin, margin - 20, width - 2 * margin, 4);
    } else if (style === "postcard") {
      context.fillRect(width - margin - 80, height - margin + 12, 80, 6);
      if (metadataHeight) {
        context.strokeStyle = "#b5a891";
        context.setLineDash([5, 7]);
        context.beginPath();
        context.moveTo(margin, metadataY + 7);
        context.lineTo(width - margin, metadataY + 7);
        context.stroke();
        context.setLineDash([]);
      }
    } else {
      context.fillRect(margin, margin - 15, 90, 5);
    }
  }

  function draw(canvas, images, options) {
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    const theme = styles[options.style];
    const layout = plan(context, images, options);
    context.imageSmoothingQuality = "high";
    context.fillStyle = theme.paper;
    context.fillRect(0, 0, width, height);
    layout.frames.forEach((frame, index) => drawPhoto(context, images[index], frame, theme.matte));
    drawAccent(context, options, layout);
    context.fillStyle = theme.ink;
    context.textBaseline = "top";
    for (const block of layout.text) {
      context.font = block.font;
      context.textAlign = block.align;
      block.lines.forEach((line, index) => context.fillText(line, block.x, block.y + block.step * index));
    }
    return layout;
  }

  return { draw };
})();
