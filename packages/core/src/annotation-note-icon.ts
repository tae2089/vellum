/** Folded note drawn in display coordinates, with y increasing down the page. */
export function stickyNoteIconGeometry(width: number, height: number) {
  const fold = Math.min(width, height) * 0.26;
  const pad = Math.min(width / 3, Math.max(2, width * 0.18));
  return {
    fillColor: [254, 240, 138] as const,
    strokeWidth: Math.max(1.5, Math.min(width, height) * 0.08),
    outline: [
      { x: 0, y: 0 },
      { x: width - fold, y: 0 },
      { x: width, y: fold },
      { x: width, y: height },
      { x: 0, y: height },
    ],
    details: [
      [
        { x: width - fold, y: 0 },
        { x: width - fold, y: fold },
        { x: width, y: fold },
      ],
      [
        { x: pad, y: height * 0.45 },
        { x: width - pad, y: height * 0.45 },
      ],
      [
        { x: pad, y: height * 0.68 },
        { x: width - pad * 1.4, y: height * 0.68 },
      ],
    ],
  };
}
