// «ГЛАЗА» проекта: две готовые нейросети Google MediaPipe.
//   ObjectDetector находит людей, животных и предметы.
//   PoseLandmarker находит у людей кисти рук и ступни.
// Обе работают прямо в браузере: видео никуда не отправляется.
import { FilesetResolver, ObjectDetector, PoseLandmarker } from 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/vision_bundle.mjs';
import { overlap } from './rules.js';

const WASM = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/wasm';
const MODELS = 'https://storage.googleapis.com/mediapipe-models';

const ANIMALS = {
  'teddy bear': 'Мишка', bear: 'Медведь', dog: 'Собака', cat: 'Кошка', bird: 'Птица', horse: 'Лошадь',
  sheep: 'Овца', cow: 'Корова', elephant: 'Слон', zebra: 'Зебра', giraffe: 'Жираф',
};
// Что нельзя давать животным.
const FORBIDDEN = {
  bottle: 'Бутылка', cup: 'Стакан', banana: 'Банан', apple: 'Яблоко', orange: 'Апельсин', sandwich: 'Бутерброд',
  carrot: 'Морковь', broccoli: 'Брокколи', 'hot dog': 'Хот-дог', pizza: 'Пицца', donut: 'Пончик', cake: 'Торт',
  knife: 'Нож', scissors: 'Ножницы', 'baseball bat': 'Бита',
};
// Сами по себе не запрещены, но их можно бросить.
const THROWABLE = { 'sports ball': 'Мяч', frisbee: 'Фрисби' };

let objects, poses;
export let vestColor = 'lime';
export const setVestColor = (c) => { vestColor = c; };

export async function loadAI() {
  const files = await FilesetResolver.forVisionTasks(WASM);
  const create = (delegate) => Promise.all([
    ObjectDetector.createFromOptions(files, {
      baseOptions: { modelAssetPath: `${MODELS}/object_detector/efficientdet_lite2/float16/1/efficientdet_lite2.tflite`, delegate },
      runningMode: 'IMAGE', scoreThreshold: 0.25, maxResults: 25,
      categoryAllowlist: ['person', ...Object.keys(ANIMALS), ...Object.keys(FORBIDDEN), ...Object.keys(THROWABLE)],
    }),
    PoseLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: `${MODELS}/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task`, delegate },
      runningMode: 'IMAGE', numPoses: 4, minPoseDetectionConfidence: 0.4,
    }),
  ]);
  try { [objects, poses] = await create('GPU'); }
  catch { [objects, poses] = await create('CPU'); } // видеокарта не подошла — считаем процессором
}

// Ищет людей, животных и предметы. Это медленная сеть (около 60 мс).
function findObjects(video) {
  const people = [], animals = [], items = [];
  for (const { boundingBox: b, categories: [c] } of objects.detect(video).detections) {
    const box = { x: b.originX, y: b.originY, w: b.width, h: b.height };
    const name = c.categoryName;
    if (name === 'person') { if (c.score > 0.4) people.push(box); }
    else if (ANIMALS[name]) { if (c.score > 0.3) animals.push({ box, label: ANIMALS[name] }); }
    else items.push({ box, label: FORBIDDEN[name] ?? THROWABLE[name], forbidden: name in FORBIDDEN });
  }
  // Плюшевого мишку сеть иногда принимает ещё и за человека.
  return { people: people.filter((p) => !animals.some((a) => overlap(a.box, p) > 0.6)), animals, items };
}

// Смотрит на один кадр и возвращает { people, animals, items, fresh }.
// Удар длится доли секунды, поэтому руки (около 10 мс) ищем в каждом кадре,
// а предметы через кадр: в промежутке берём рамки из прошлого результата (before).
export function look(video, W, H, before) {
  const fresh = !before?.fresh;
  const found = fresh ? findObjects(video) : { ...before, people: before.people.map((p) => p.box) };
  const { animals, items } = found;
  const real = found.people.map((box) => ({ box, hands: [null, null], feet: [null, null], vest: false }));

  if (real.length) {
    const free = new Set(real);
    for (const marks of poses.detect(video).landmarks) {
      const at = (i) => (marks[i].visibility > 0.3 ? { x: marks[i].x * W, y: marks[i].y * H } : null);
      const body = [11, 12, 23, 24].map((i) => ({ x: marks[i].x * W, y: marks[i].y * H }));
      const xs = body.map((p) => p.x), ys = body.map((p) => p.y);
      const torso = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
      const cx = torso.x + torso.w / 2, cy = torso.y + torso.h / 2;
      const offset = (p) => Math.abs(p.box.x + p.box.w / 2 - cx);
      const owner = [...free].filter(({ box: b }) => cx > b.x && cx < b.x + b.w && cy > b.y && cy < b.y + b.h).sort((a, b) => offset(a) - offset(b))[0];
      if (!owner) continue;
      free.delete(owner);
      owner.hands = [at(19) ?? at(15), at(20) ?? at(16)]; // кончики пальцев, иначе запястья
      owner.feet = [at(31) ?? at(27), at(32) ?? at(28)];
      owner.torso = torso;
    }
  }
  for (const p of real) p.vest = wearsVest(video, p, W, H);
  return { people: real, animals, items, fresh };
}

// ЖИЛЕТ: смотрим на цвет туловища. Нейросеть не нужна, хватает доли ярких пикселей.
const swatch = document.createElement('canvas');
swatch.width = swatch.height = 24;
const ink = swatch.getContext('2d', { willReadFrequently: true });

function wearsVest(video, { box, torso }, W, H) {
  const t = torso && torso.w > 8 && torso.h > 8 ? torso : { x: box.x + box.w * 0.25, y: box.y + box.h * 0.2, w: box.w * 0.5, h: box.h * 0.3 };
  const x = Math.max(0, t.x), y = Math.max(0, t.y);
  const w = Math.min(W - x, t.w), h = Math.min(H - y, t.h);
  if (w < 4 || h < 4) return false;
  ink.drawImage(video, x, y, w, h, 0, 0, 24, 24);
  const px = ink.getImageData(0, 0, 24, 24).data;
  let bright = 0;
  for (let i = 0; i < px.length; i += 4) if (isVestColor(px[i], px[i + 1], px[i + 2])) bright++;
  return bright / 576 > 0.35;
}

export function isVestColor(r, g, b) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (max < 110 || d / max < 0.45) return false; // тёмный или блёклый цвет
  const hue = 60 * (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4);
  return vestColor === 'lime' ? hue > 48 && hue < 100 : hue > 8 && hue < 38;
}
