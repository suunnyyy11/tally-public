export type YouLabel = { x: number; y: number; anchor: "start" | "end" };

/**
 * Places the "You ₹X" label next to today's dot. Near the month's end it flips to the left of the dot
 * so it never enters the right gutter, and it steps below the dot when it would sit on another label's line.
 */
export function youLabelPosition(a: {
  dotX: number;
  dotY: number;
  plotRight: number; // W - R: where the gutter starts
  textWidth: number;
  avoidYs: number[]; // y of the budget line / usual label
  minY: number;
  maxY: number;
}): YouLabel {
  const flip = a.dotX + 10 + a.textWidth > a.plotRight;
  let y = a.dotY - 8;
  if (a.avoidYs.some((v) => Math.abs(y - v) < 18)) y = a.dotY + 22;
  return { x: flip ? a.dotX - 10 : a.dotX + 10, y: Math.min(a.maxY, Math.max(a.minY, y)), anchor: flip ? "end" : "start" };
}
