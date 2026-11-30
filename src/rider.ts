/**
 * Side-view silhouette of a 1.80 m mountain biker standing behind an enduro bike, in metres.
 * x runs towards the end of the profile (the bike faces +x), y is height above the ground.
 * Bike proportions: 29" wheels (≈0.75 m), 1.25 m wheelbase, 64° head angle, bars ≈1.07 m high,
 * full suspension with a 160 mm fork and a dropper post.
 */

type Pt = [number, number];
interface Stroke { points: Pt[]; width: number }

export const RIDER_HEIGHT = 1.8;
/** Horizontal extent of the figure (rear tyre to front tyre). */
export const RIDER_EXTENT = { min: 0.07, max: 2.08 };
/** Where the rider's feet stand (used to pick the ground height). */
export const RIDER_FEET_X = 1.08;

const REAR_AXLE: Pt = [0.45, 0.38];
const FRONT_AXLE: Pt = [1.7, 0.38];
const BB: Pt = [0.89, 0.34];
const TYRE_RADIUS = 0.345; // centre of the tyre stroke; outer radius ≈ 0.38 m

/** Body outline (head top at exactly 1.80 m), facing +x. */
const BODY: Pt[] = [
  [0.95, 0.0], [1.26, 0.0], [1.26, 0.05], [1.2, 0.08], [1.12, 0.11], // shoe
  [1.12, 0.3], [1.135, 0.5], [1.13, 0.62], [1.14, 0.82], [1.15, 0.97], // shin, knee, thigh
  [1.16, 1.1], [1.17, 1.25], [1.16, 1.36], [1.13, 1.44], // belly, chest
  [1.11, 1.5], [1.12, 1.55], // neck front
  [1.16, 1.6], [1.18, 1.64], [1.17, 1.69], [1.175, 1.72], [1.15, 1.77], [1.1, 1.8], [1.04, 1.795], // face, forehead, top of head
  [0.99, 1.76], [0.97, 1.7], [0.98, 1.63], [1.02, 1.57], [1.03, 1.52], // back of head, nape
  [0.98, 1.47], [0.95, 1.38], [0.95, 1.22], [0.97, 1.1], [0.94, 1.0], // back
  [0.94, 0.86], [0.97, 0.62], [0.99, 0.5], [0.97, 0.36], [0.98, 0.12], [0.95, 0.06], // seat, back of leg, calf, heel
];
const ARM: Stroke = { points: [[1.06, 1.41], [1.17, 1.21], [1.42, 1.075]], width: 0.075 };

const FRAME: Stroke[] = [
  { points: [[1.446, 0.901], [1.395, 1.005]], width: 0.07 }, // head tube
  { points: [[1.43, 0.95], [0.84, 0.83]], width: 0.05 }, // top tube
  { points: [[1.44, 0.88], BB], width: 0.07 }, // down tube
  { points: [BB, [0.79, 0.86]], width: 0.05 }, // seat tube
  { points: [[0.79, 0.86], [0.75, 1.03]], width: 0.032 }, // dropper post
  { points: [[0.64, 1.045], [0.88, 1.045]], width: 0.045 }, // saddle
  { points: [[0.93, 0.4], REAR_AXLE], width: 0.045 }, // chain stay (swing arm)
  { points: [REAR_AXLE, [0.81, 0.7]], width: 0.035 }, // seat stay
  { points: [[0.79, 0.69], [0.9, 0.77]], width: 0.04 }, // rocker link
  { points: [[0.87, 0.73], [1.13, 0.6]], width: 0.06 }, // shock
  { points: [[1.395, 1.005], [1.435, 1.05]], width: 0.04 }, // stem
  { points: [[1.405, 1.07], [1.48, 1.07]], width: 0.035 }, // bar and grip
];
const FORK: Stroke[] = [
  { points: [[1.446, 0.901], [1.57, 0.645]], width: 0.05 }, // stanchions
  { points: [[1.56, 0.67], FRONT_AXLE], width: 0.065 }, // lowers
];
const DRIVE: Stroke[] = [
  { points: [BB, [0.97, 0.19]], width: 0.03 }, // crank
  { points: [[0.92, 0.19], [1.03, 0.19]], width: 0.035 }, // pedal
];

/**
 * Draw the silhouette. `toScreen` maps figure coordinates (metres) to canvas pixels and `scale` is pixels per metre.
 */
export function drawRider(ctx: CanvasRenderingContext2D, toScreen: (x: number, y: number) => Pt, scale: number, colors = { person: '#93a8b0', bike: '#2f434b', halo: '#f7fafb' }): void {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const path = (points: Pt[]) => {
    ctx.beginPath();
    points.forEach(([x, y], i) => { const [sx, sy] = toScreen(x, y); if (i) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy); });
  };
  const strokes = (list: Stroke[], color: string, extra = 0) => {
    ctx.strokeStyle = color;
    for (const stroke of list) { ctx.lineWidth = (stroke.width + extra) * scale; path(stroke.points); ctx.stroke(); }
  };
  const circle = (center: Pt, radius: number) => { const [cx, cy] = toScreen(...center); ctx.beginPath(); ctx.arc(cx, cy, radius * scale, 0, Math.PI * 2); };

  // Rider, standing behind the bike with one hand on the bar.
  ctx.fillStyle = colors.person;
  ctx.strokeStyle = colors.person;
  ctx.lineWidth = 0.012 * scale;
  path(BODY); ctx.closePath(); ctx.fill(); ctx.stroke();
  strokes([ARM], colors.person);

  // Bike in front: a light halo first so it reads clearly against the rider.
  const bikeStrokes = [...FRAME, ...FORK, ...DRIVE];
  strokes(bikeStrokes, colors.halo, 0.03);
  ctx.strokeStyle = colors.halo;
  ctx.lineWidth = 0.1 * scale;
  for (const axle of [REAR_AXLE, FRONT_AXLE]) { circle(axle, TYRE_RADIUS); ctx.stroke(); }
  for (const axle of [REAR_AXLE, FRONT_AXLE]) {
    ctx.strokeStyle = colors.bike;
    ctx.lineWidth = 0.07 * scale; // tyre
    circle(axle, TYRE_RADIUS); ctx.stroke();
    ctx.lineWidth = 0.018 * scale; // rim
    circle(axle, 0.295); ctx.stroke();
    ctx.lineWidth = 0.006 * scale; // spokes
    const [cx, cy] = toScreen(...axle);
    ctx.beginPath();
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(a) * 0.29 * scale, cy + Math.sin(a) * 0.29 * scale);
    }
    ctx.stroke();
    ctx.fillStyle = colors.bike;
    circle(axle, 0.035); ctx.fill(); // hub
  }
  strokes(bikeStrokes, colors.bike);
  ctx.fillStyle = colors.bike;
  circle(BB, 0.085); ctx.fill(); // chainring
  ctx.restore();
}
