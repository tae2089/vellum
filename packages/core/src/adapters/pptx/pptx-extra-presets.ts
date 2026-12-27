type Context = CanvasRenderingContext2D;
type Shape = (ctx: Context) => void;
type Points = number[];
function polygon(c: Context, points: Points) {
  c.moveTo(points[0] ?? 0, points[1] ?? 0);
  for (let i = 2; i + 1 < points.length; i += 2) c.lineTo(points[i] ?? 0, points[i + 1] ?? 0);
  c.closePath();
}
function rays(c: Context, n: number, radius: number, gear = false) {
  const points: number[] = [];
  for (let i = 0; i < n * (gear ? 4 : 2); i++) {
    const angle = (i / (n * (gear ? 4 : 2))) * Math.PI * 2 - Math.PI / 2;
    const r = (gear ? i % 4 < 2 : i % 2 === 0) ? 50 : radius;
    points.push(50 + r * Math.cos(angle), 50 + r * Math.sin(angle));
  }
  polygon(c, points);
}
function ring(c: Context) {
  c.arc(50, 50, 50, 0, 2 * Math.PI);
  c.closePath();
  c.moveTo(75, 50);
  c.arc(50, 50, 25, 0, 2 * Math.PI, true);
  c.closePath();
}
function cloud(c: Context) {
  c.moveTo(18, 79);
  c.bezierCurveTo(-3, 75, -3, 42, 11, 38);
  c.bezierCurveTo(6, 20, 22, 10, 34, 15);
  c.bezierCurveTo(45, -4, 69, 0, 74, 17);
  c.bezierCurveTo(96, 14, 101, 36, 93, 49);
  c.bezierCurveTo(109, 71, 87, 89, 74, 83);
  c.bezierCurveTo(68, 98, 42, 100, 37, 89);
  c.bezierCurveTo(26, 96, 12, 91, 18, 79);
  c.closePath();
}
// Regular pentagon normalized to its bounding box, with one vertex at the top.
const pentagonShoulder = 50 * (3 - Math.sqrt(5));
const pentagonInset = pentagonShoulder / 2;
const polygons: Record<string, Points> = {
  pentagon: [
    50,
    0,
    100,
    pentagonShoulder,
    100 - pentagonInset,
    100,
    pentagonInset,
    100,
    0,
    pentagonShoulder,
  ],
  octagon: [29, 0, 71, 0, 100, 29, 100, 71, 71, 100, 29, 100, 0, 71, 0, 29],
  lightningBolt: [38, 0, 88, 0, 57, 40, 97, 40, 20, 100, 41, 56, 4, 56],
  cube: [0, 23, 22, 0, 100, 0, 100, 77, 78, 100, 0, 100],
  foldedCorner: [0, 0, 100, 0, 100, 75, 75, 100, 0, 100],
  leftRightArrow: [0, 50, 24, 0, 24, 25, 76, 25, 76, 0, 100, 50, 76, 100, 76, 75, 24, 75, 24, 100],
  bentArrow: [0, 100, 0, 16, 75, 16, 75, 0, 100, 30, 75, 60, 75, 43, 27, 43, 27, 100],
  halfFrame: [0, 0, 100, 0, 75, 25, 25, 25, 25, 75, 0, 100],
  corner: [0, 0, 25, 0, 25, 75, 100, 75, 100, 100, 0, 100],
  diagStripe: [0, 70, 70, 0, 100, 0, 0, 100],
  funnel: [0, 0, 100, 0, 60, 65, 60, 96, 40, 100, 40, 65],
  mathPlus: [
    40, 0, 60, 0, 60, 40, 100, 40, 100, 60, 60, 60, 60, 100, 40, 100, 40, 60, 0, 60, 0, 40, 40, 40,
  ],
  snip1Rect: [0, 0, 79, 0, 100, 21, 100, 100, 0, 100],
  flowChartDecision: [50, 0, 100, 50, 50, 100, 0, 50],
  flowChartInputOutput: [20, 0, 100, 0, 80, 100, 0, 100],
  flowChartManualInput: [0, 20, 100, 0, 100, 100, 0, 100],
  flowChartManualOperation: [0, 0, 100, 0, 80, 100, 20, 100],
  flowChartPreparation: [0, 50, 20, 0, 80, 0, 100, 50, 80, 100, 20, 100],
  flowChartExtract: [0, 100, 50, 0, 100, 100],
  flowChartMerge: [0, 0, 100, 0, 50, 100],
  flowChartSort: [50, 0, 100, 50, 50, 100, 0, 50],
  flowChartOffpageConnector: [0, 0, 100, 0, 100, 75, 50, 100, 0, 75],
  flowChartCard: [20, 0, 100, 0, 100, 100, 0, 100, 0, 20],
};
function cylinder(c: Context) {
  c.ellipse(50, 13, 50, 13, 0, Math.PI, 2 * Math.PI);
  c.ellipse(50, 87, 50, 13, 0, 0, Math.PI);
  c.closePath();
  c.moveTo(100, 13);
  c.ellipse(50, 13, 50, 13, 0, 0, Math.PI);
}
function bracket(c: Context) {
  polygon(c, [100, 0, 0, 0, 0, 100, 100, 100, 100, 95, 10, 95, 10, 5, 100, 5]);
}
function brace(c: Context) {
  c.moveTo(100, 0);
  c.quadraticCurveTo(40, 0, 40, 20);
  c.lineTo(40, 40);
  c.quadraticCurveTo(40, 50, 0, 50);
  c.quadraticCurveTo(40, 50, 40, 60);
  c.lineTo(40, 80);
  c.quadraticCurveTo(40, 100, 100, 100);
  c.lineTo(100, 96);
  c.quadraticCurveTo(50, 96, 50, 80);
  c.lineTo(50, 60);
  c.quadraticCurveTo(50, 52, 15, 50);
  c.quadraticCurveTo(50, 48, 50, 40);
  c.lineTo(50, 20);
  c.quadraticCurveTo(50, 4, 100, 4);
  c.closePath();
}
function rightSide(c: Context, fn: Shape) {
  c.save();
  c.translate(100, 0);
  c.scale(-1, 1);
  fn(c);
  c.restore();
}
function pair(c: Context, fn: Shape) {
  c.save();
  c.scale(0.18, 1);
  fn(c);
  c.restore();
  rightSide(c, (ctx) => {
    ctx.scale(0.18, 1);
    fn(ctx);
  });
}
const curves: Record<string, Shape> = {
  can: cylinder,
  flowChartMagneticDisk: cylinder,
  leftBracket: bracket,
  rightBracket: (c) => rightSide(c, bracket),
  bracketPair: (c) => pair(c, bracket),
  leftBrace: brace,
  rightBrace: (c) => rightSide(c, brace),
  bracePair: (c) => pair(c, brace),
  mathNotEqual: (c) => {
    c.rect(0, 22, 100, 16);
    c.rect(0, 62, 100, 16);
    polygon(c, [65, 0, 79, 0, 35, 100, 21, 100]);
  },
  smileyFace: (c) => {
    c.arc(50, 50, 50, 0, 2 * Math.PI);
    c.closePath();
    for (const x of [32, 68]) {
      c.moveTo(x + 5, 36);
      c.arc(x, 36, 5, 0, 2 * Math.PI, true);
      c.closePath();
    }
    c.moveTo(22, 62);
    c.quadraticCurveTo(50, 90, 78, 62);
    c.quadraticCurveTo(50, 78, 22, 62);
    c.closePath();
  },
  actionButtonHome: (c) => {
    c.rect(0, 0, 100, 100);
    polygon(
      c,
      [50, 10, 10, 45, 23, 45, 23, 88, 43, 88, 43, 62, 57, 62, 57, 88, 77, 88, 77, 45, 90, 45],
    );
  },
  uturnArrow: (c) => {
    c.moveTo(0, 100);
    c.lineTo(0, 40);
    c.arc(40, 40, 40, Math.PI, 2 * Math.PI);
    c.lineTo(80, 60);
    c.lineTo(100, 60);
    c.lineTo(70, 100);
    c.lineTo(40, 60);
    c.lineTo(60, 60);
    c.arc(40, 40, 20, 0, Math.PI, true);
    c.lineTo(20, 100);
    c.closePath();
  },
  curvedRightArrow: (c) => {
    c.moveTo(0, 100);
    c.quadraticCurveTo(0, 12, 70, 12);
    c.lineTo(70, 0);
    c.lineTo(100, 30);
    c.lineTo(70, 60);
    c.lineTo(70, 47);
    c.quadraticCurveTo(15, 47, 0, 100);
    c.closePath();
  },
  ribbon2: (c) => {
    polygon(
      c,
      [
        0, 0, 24, 0, 24, 21, 76, 21, 76, 0, 100, 0, 90, 31, 100, 62, 82, 62, 82, 100, 18, 100, 18,
        62, 0, 62, 10, 31,
      ],
    );
    c.moveTo(18, 62);
    c.lineTo(18, 21);
    c.lineTo(24, 21);
    c.moveTo(76, 21);
    c.lineTo(82, 21);
    c.lineTo(82, 62);
  },
  borderCallout1: (c) => {
    c.rect(16, 0, 84, 76);
    polygon(c, [44, 52, 0, 97, 2, 100, 46, 53]);
  },
  star8: (c) => rays(c, 8, 22),
  gear6: (c) => rays(c, 6, 35, true),
  heart: (c) => {
    c.moveTo(50, 100);
    c.bezierCurveTo(44, 86, -15, 47, 5, 15);
    c.bezierCurveTo(16, -4, 40, -1, 50, 20);
    c.bezierCurveTo(60, -1, 84, -4, 95, 15);
    c.bezierCurveTo(115, 47, 56, 86, 50, 100);
    c.closePath();
  },
  cloud,
  cloudCallout: (c) => {
    cloud(c);
    c.moveTo(15, 85);
    c.arc(11, 85, 4, 0, 2 * Math.PI);
    c.moveTo(6, 97);
    c.arc(3, 97, 3, 0, 2 * Math.PI);
  },
  sun: (c) => {
    rays(c, 8, 25);
    c.moveTo(78, 50);
    c.arc(50, 50, 28, 0, 2 * Math.PI);
  },
  moon: (c) => {
    c.moveTo(100, 0);
    c.bezierCurveTo(-33, 0, -33, 100, 100, 100);
    c.bezierCurveTo(28, 87, 28, 13, 100, 0);
    c.closePath();
  },
  donut: ring,
  noSmoking: (c) => {
    ring(c);
    polygon(c, [15, 25, 25, 15, 85, 75, 75, 85]);
  },
  blockArc: (c) => {
    c.ellipse(50, 100, 50, 100, 0, Math.PI, 2 * Math.PI);
    c.ellipse(50, 100, 25, 50, 0, 2 * Math.PI, Math.PI, true);
    c.closePath();
  },
  pie: (c) => {
    c.moveTo(50, 50);
    c.arc(50, 50, 50, 0, 1.5 * Math.PI);
    c.closePath();
  },
  chord: (c) => {
    c.arc(50, 50, 50, 0, 1.5 * Math.PI);
    c.closePath();
  },
  teardrop: (c) => {
    c.moveTo(50, 0);
    c.lineTo(100, 0);
    c.arc(50, 50, 50, 0, 1.5 * Math.PI);
    c.closePath();
  },
  frame: (c) => {
    c.rect(0, 0, 100, 100);
    c.rect(85, 15, -70, 70);
  },
  plaque: (c) => {
    c.moveTo(16, 0);
    c.lineTo(84, 0);
    c.quadraticCurveTo(84, 16, 100, 16);
    c.lineTo(100, 84);
    c.quadraticCurveTo(84, 84, 84, 100);
    c.lineTo(16, 100);
    c.quadraticCurveTo(16, 84, 0, 84);
    c.lineTo(0, 16);
    c.quadraticCurveTo(16, 16, 16, 0);
    c.closePath();
  },
  round2SameRect: (c) => {
    c.moveTo(0, 100);
    c.lineTo(0, 20);
    c.quadraticCurveTo(0, 0, 20, 0);
    c.lineTo(80, 0);
    c.quadraticCurveTo(100, 0, 100, 20);
    c.lineTo(100, 100);
    c.closePath();
  },
  wave: (c) => {
    c.moveTo(0, 15);
    c.bezierCurveTo(33, -25, 67, 55, 100, 15);
    c.lineTo(100, 85);
    c.bezierCurveTo(67, 125, 33, 45, 0, 85);
    c.closePath();
  },
  flowChartDocument: (c) => {
    c.moveTo(0, 0);
    c.lineTo(100, 0);
    c.lineTo(100, 87);
    c.bezierCurveTo(68, 55, 32, 120, 0, 87);
    c.closePath();
  },
  flowChartConnector: (c) => c.arc(50, 50, 50, 0, 2 * Math.PI),
  flowChartTerminator: (c) => {
    c.moveTo(25, 0);
    c.ellipse(75, 50, 25, 50, 0, -Math.PI / 2, Math.PI / 2);
    c.ellipse(25, 50, 25, 50, 0, Math.PI / 2, 1.5 * Math.PI);
    c.closePath();
  },
  flowChartProcess: (c) => c.rect(0, 0, 100, 100),
};
const standard = new Set(
  "rect roundRect ellipse diamond parallelogram trapezoid hexagon homePlate chevron rtTriangle triangle wedgeRectCallout wedgeRoundRectCallout star5 plus rightArrow leftArrow upArrow downArrow custom".split(
    " ",
  ),
);
export function supportedShape(key?: string) {
  return !key || standard.has(key) || Object.hasOwn(polygons, key) || Object.hasOwn(curves, key);
}
export function extendedShape(
  c: Context,
  key: string,
  x: number,
  y: number,
  width: number,
  height: number,
) {
  if (!Object.hasOwn(polygons, key) && !Object.hasOwn(curves, key)) return false;
  c.save();
  c.translate(x, y);
  c.scale(width / 100, height / 100);
  const points = polygons[key];
  if (points) polygon(c, points);
  else curves[key]?.(c);
  if (key === "cube") {
    c.moveTo(0, 23);
    c.lineTo(78, 23);
    c.lineTo(100, 0);
    c.moveTo(78, 23);
    c.lineTo(78, 100);
  }
  if (key === "foldedCorner") {
    c.moveTo(75, 100);
    c.lineTo(75, 75);
    c.lineTo(100, 75);
  }
  c.restore();
  return true;
}
