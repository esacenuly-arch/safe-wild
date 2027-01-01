// «ГЛАЗА» проекта: три готовые нейросети. Все работают в браузере, видео никуда не отправляется.
//   1. D-FINE находит, ГДЕ люди, животные и предметы.
//   2. MobileCLIP смотрит на каждую находку отдельно и говорит, КТО это: тигр, енот, панда, просто куст или ладонь.
//   3. PoseLandmarker находит у людей кисти, ступни и туловище.
import { FilesetResolver, ObjectDetector, PoseLandmarker } from 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/vision_bundle.mjs';
import { overlap, covered } from './rules.js';
import { WORDS, PLANTS, BEASTS } from './animals.js';

const WASM = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/wasm';
const MODELS = 'https://storage.googleapis.com/mediapipe-models';
const TRANSFORMERS = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.4.0';
const DFINE = 'onnx-community/dfine_s_obj2coco-ONNX';
const CLIP = 'Xenova/mobileclip_s2';

// Что нельзя давать животным.
const FORBIDDEN = {
  bottle: 'Бутылка', cup: 'Стакан', banana: 'Банан', apple: 'Яблоко', orange: 'Апельсин', sandwich: 'Бутерброд',
  carrot: 'Морковь', broccoli: 'Брокколи', 'hot dog': 'Хот-дог', pizza: 'Пицца', donut: 'Пончик', cake: 'Торт',
  knife: 'Нож', scissors: 'Ножницы', 'baseball bat': 'Бита',
};
// Сами по себе не запрещены, но их можно бросить.
const THROWABLE = { 'sports ball': 'Мяч', frisbee: 'Фрисби' };

let findBoxes, compare, poses;
let vestColor = 'lime';
export const setVestColor = (c) => { vestColor = c; };

export async function loadAI() {
  const files = await FilesetResolver.forVisionTasks(WASM);
  const create = (delegate) => PoseLandmarker.createFromOptions(files, { baseOptions: { modelAssetPath: `${MODELS}/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task`, delegate }, runningMode: 'IMAGE', numPoses: 4, minPoseDetectionConfidence: 0.5 });
  const gpu = await navigator.gpu?.requestAdapter().catch(() => null);
  [poses, findBoxes, compare] = await Promise.all([
    create('GPU').catch(() => create('CPU')), // видеокарта не подошла — считаем процессором
    loadDFine(gpu).catch((e) => { console.warn('D-FINE не запустился, берём запасную сеть:', e); return loadSpare(files); }),
    loadClip(gpu),
  ]);
}

// Сеть, которая сравнивает картинку со словами из animals.js. Слова заранее переведены в числа (assets/names.bin).
async function loadClip(gpu) {
  const [{ CLIPVisionModelWithProjection, Tensor }, words] = await Promise.all([
    import(TRANSFORMERS), fetch('assets/names.bin').then((r) => r.arrayBuffer()).then((b) => new Float32Array(b))]);
  const size = words.length / WORDS.length;
  if (size !== 512) throw new Error('assets/names.bin не подходит к списку слов. Откройте names.html');
  const model = await CLIPVisionModelWithProjection.from_pretrained(CLIP, gpu
    ? { device: 'webgpu', dtype: gpu.features.has('shader-f16') ? 'fp16' : 'fp32' }
    : { device: 'wasm', dtype: 'q8' });
  return async (pixels) => { // возвращает вероятность каждого слова
    const N = 256 * 256, input = new Float32Array(3 * N);
    for (let i = 0; i < N; i++) for (let k = 0; k < 3; k++) input[k * N + i] = pixels[i * 4 + k] / 255;
    const v = (await model({ pixel_values: new Tensor('float32', input, [1, 3, 256, 256]) })).image_embeds.data;
    const length = Math.hypot(...v);
    const power = WORDS.map((_, w) => { let sum = 0; for (let i = 0; i < size; i++) sum += v[i] * words[w * size + i]; return Math.exp(100 * sum / length); });
    const total = power.reduce((x, y) => x + y);
    return power.map((p) => p / total);
  };
}

// Главный детектор. Ему нужна технология WebGPU.
async function loadDFine(gpu) {
  if (!gpu) throw new Error('нет WebGPU');
  const { AutoModel, Tensor } = await import(TRANSFORMERS);
  const model = await AutoModel.from_pretrained(DFINE, { device: 'webgpu', dtype: 'fp32' });
  const S = 640, N = S * S, names = model.config.id2label;
  const c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d', { willReadFrequently: true });
  return async (image, W, H) => {
    g.drawImage(image, 0, 0, S, S);
    const px = g.getImageData(0, 0, S, S).data, input = new Float32Array(3 * N);
    for (let i = 0; i < N; i++) { input[i] = px[i * 4] / 255; input[N + i] = px[i * 4 + 1] / 255; input[2 * N + i] = px[i * 4 + 2] / 255; }
    const { logits, pred_boxes } = await model({ pixel_values: new Tensor('float32', input, [1, 3, S, S]) });
    const [, count, classes] = logits.dims, L = logits.data, B = pred_boxes.data, found = [];
    for (let i = 0; i < count; i++) {
      let best = 0;
      for (let k = 1; k < classes; k++) if (L[i * classes + k] > L[i * classes + best]) best = k;
      const score = 1 / (1 + Math.exp(-L[i * classes + best]));
      if (score < 0.15) continue;
      const [x, y, w, h] = B.slice(i * 4, i * 4 + 4);
      found.push({ name: names[best], score, box: { x: (x - w / 2) * W, y: (y - h / 2) * H, w: w * W, h: h * H } });
    }
    return found;
  };
}

// Запасной детектор попроще, для старых телефонов.
async function loadSpare(files) {
  const create = (delegate) => ObjectDetector.createFromOptions(files, { baseOptions: { modelAssetPath: `${MODELS}/object_detector/efficientdet_lite2/float16/1/efficientdet_lite2.tflite`, delegate }, runningMode: 'IMAGE', scoreThreshold: 0.2, maxResults: 30 });
  const net = await create('GPU').catch(() => create('CPU'));
  return async (image) => net.detect(image).detections.map(({ boundingBox: b, categories: [c] }) => ({ name: c.categoryName, score: c.score, box: { x: b.originX, y: b.originY, w: b.width, h: b.height } }));
}

// Одного и того же зверя сеть может найти несколько раз. Оставляем самую уверенную рамку.
function withoutCopies(list, isCopy) {
  const kept = [];
  for (const d of [...list].sort((a, b) => b.score - a.score)) if (!kept.some((k) => isCopy(k.box, d.box, d.score))) kept.push(d);
  return kept;
}

// КТО это? Возвращает { sure: насколько это вообще животное, names: { Тигр: 0.88, ... }, hand, plant }.
const cropCanvas = document.createElement('canvas');
cropCanvas.width = cropCanvas.height = 256;
const cropPen = cropCanvas.getContext('2d', { willReadFrequently: true });
async function whoIs(image, b) {
  const m = 0.08 * Math.max(b.w, b.h);
  cropPen.fillStyle = '#777';
  cropPen.fillRect(0, 0, 256, 256);
  cropPen.drawImage(image, b.x - m, b.y - m, b.w + 2 * m, b.h + 2 * m, 0, 0, 256, 256);
  const chances = await compare(cropPen.getImageData(0, 0, 256, 256).data);
  const who = { sure: 0, names: {}, hand: 0, plant: 0 };
  WORDS.forEach(([word, name], i) => {
    if (name) { who.names[name] = (who.names[name] ?? 0) + chances[i]; who.sure += chances[i]; }
    if (word === 'a human hand') who.hand = chances[i];
    if (PLANTS.includes(word)) who.plant += chances[i];
  });
  return who;
}

// Первый шаг: где кто находится (около 90 мс). before — прошлый результат этой же камеры,
// по нему мы помним, кого уже узнали. uniform — одежда сотрудника, если её показали.
export async function findObjects(video, W, H, before, uniform) {
  const image = document.createElement('canvas'); // замораживаем кадр: пока сеть думает, видео идёт дальше
  image.width = W; image.height = H;
  image.getContext('2d', { willReadFrequently: true }).drawImage(video, 0, 0, W, H);
  const all = await findBoxes(image, W, H);

  const items = withoutCopies(all.filter((d) => d.score > 0.35 && (FORBIDDEN[d.name] || THROWABLE[d.name])), (a, b) => overlap(a, b) > 0.5)
    .map((d) => ({ box: d.box, label: FORBIDDEN[d.name] ?? THROWABLE[d.name], forbidden: d.name in FORBIDDEN }));
  const beasts = withoutCopies(all.filter((d) => BEASTS.has(d.name)), 
    // Слабая находка поверх уверенной — чаще всего лапа или хвост того же зверя.
    (a, b, score) => overlap(a, b) > 0.5 || covered(a, b) > (score < 0.4 ? 0.3 : 0.6) || covered(b, a) > 0.6);
  const humans = withoutCopies(all.filter((d) => d.name === 'person' && d.score > 0.45), (a, b) => overlap(a, b) > 0.55);

  // Панда на задних лапах похожа на человека, а одну ладонь сеть тоже считает человеком.
  // Поэтому людей перепроверяем второй сетью: первые три раза, а потом изредка.
  const people = [];
  for (const h of humans) {
    const old = before?.people.find((p) => overlap(p.box, h.box) > 0.4);
    const known = before?.animals.some((a) => a.wasHuman && overlap(a.box, h.box) > 0.5);
    const rival = beasts.find((a) => overlap(a.box, h.box) > 0.5);
    h.checks = (old?.checks ?? 0) + 1;
    h.part = old?.part ?? false;
    if (h.checks <= 3 || h.checks % 8 === 0 || rival || known) {
      const who = await whoIs(image, h.box);
      h.part = who.hand > 0.5; // видна только рука, всего человека в кадре нет
      if (who.plant > 0.7 && h.score < 0.7) continue;
      if (h.score < 0.85 && !h.part && Math.max(...Object.values(who.names)) > (known ? 0.3 : 0.6)) { // уверенно назвала зверя, а не «кто-то тёмный»
        if (rival) rival.wasHuman = true; else beasts.push({ ...h, wasHuman: true });
        continue;
      }
      if (rival) beasts.splice(beasts.indexOf(rival), 1);
    }
    people.push(h);
  }

  const animals = [];
  for (const a of beasts) {
    const old = before?.animals.find((o) => overlap(o.box, a.box) > 0.3);
    const votes = { ...old?.votes }, checks = (old?.checks ?? 0) + 1;
    let sure = old?.sure, looks = old?.looks ?? 0;
    // Сначала смотрим каждый раз, потом изредка: название уже известно.
    if (checks < 8 || checks % 5 === 0) {
      const who = await whoIs(image, a.box);
      sure = sure === undefined ? who.sure : sure * 0.6 + who.sure * 0.4;
      looks = looks * 0.85 + 1; // старые взгляды постепенно забываем
      for (const k in votes) votes[k] *= 0.85;
      for (const k in who.names) votes[k] = (votes[k] ?? 0) + who.names[k];
    }
    // Куст, камень или пятно на экране, а не зверь. Находку помним, но не показываем.
    const label = bestName(votes, looks), part = (a.box.w * a.box.h) / (W * H); // какую часть кадра занимает
    const hidden = sure < (a.score < 0.4 ? 0.6 : 0.35) || part < 0.002 || (part < 0.03 && a.score < 0.4 && label === 'Животное');
    animals.push({ box: a.box, label, votes, looks, checks, sure, hidden, wasHuman: a.wasHuman || (old?.wasHuman && a.score < 0.7) });
  }

  return {
    animals, items,
    people: people.map(({ box, checks, part }) => {
      const outfit = clothes(image, box, W, H);
      return { box, checks, part, outfit, vest: outfit.vest || (!!uniform && sameClothes(uniform, outfit)) };
    }),
  };
}

// Название показываем, когда ИИ уверен и один вариант явно впереди. Иначе честно пишем «Животное».
function bestName(votes, looks) {
  const [first, second] = Object.entries(votes).sort((a, b) => b[1] - a[1]);
  const enough = first?.[0] === 'Кошка' || first?.[0] === 'Собака' ? 0.7 : 0.45; // на них похожи многие звери
  if (!first || first[1] / looks < enough || (second && second[1] > first[1] * 0.6)) return 'Животное';
  return first[0];
}

// Второй шаг: руки, ноги и туловище (около 10 мс). Делаем в каждом кадре, ведь удар длится доли секунды.
export function findBodies(video, W, H, found) {
  const people = found.people.map((p) => ({ ...p, hands: [null, null], feet: [null, null], torso: null }));
  if (!people.length) return people;
  const free = new Set(people.filter((p) => !p.part)); // у одной ладони туловища нет, ИИ его выдумает
  for (const marks of poses.detect(video).landmarks) {
    const at = (i) => (marks[i].visibility > 0.6 ? { x: marks[i].x * W, y: marks[i].y * H } : null);
    const body = [11, 12, 23, 24].map((i) => ({ x: marks[i].x * W, y: marks[i].y * H })); // плечи и бёдра
    const xs = body.map((p) => p.x), ys = body.map((p) => p.y);
    const t = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    const cx = t.x + t.w / 2, cy = t.y + t.h / 2;
    // Скелет с животного сюда не попадёт: он должен лежать внутри рамки человека и подходить ей по размеру.
    const owner = [...free].filter(({ box: b }) => cx > b.x && cx < b.x + b.w && cy > b.y && cy < b.y + b.h && t.h > b.h * 0.12 && t.h < b.h * 0.75)
      .sort((a, b) => Math.abs(a.box.x + a.box.w / 2 - cx) - Math.abs(b.box.x + b.box.w / 2 - cx))[0];
    if (!owner) continue;
    free.delete(owner);
    // Кисти верим, только если видны и плечо, и локоть, и рука не длиннее настоящей. Ступне — если видно колено.
    const b0 = owner.box;
    const joined = (i, ...rest) => { const p = at(i); return p && rest.every((j) => marks[j].visibility > 0.5) && Math.hypot(p.x - marks[rest[0]].x * W, p.y - marks[rest[0]].y * H) < b0.h * 0.6 ? p : null; };
    owner.hands = [joined(15, 11, 13), joined(16, 12, 14)];
    owner.feet = [joined(27, 23, 25), joined(28, 24, 26)];
    owner.torso = t;
  }
  return people;
}

// ОДЕЖДА: доли 64 цветов на туловище. По ней узнаём яркий жилет или форму, на которую показали мышкой.
const swatch = document.createElement('canvas');
swatch.width = swatch.height = 24;
const ink = swatch.getContext('2d', { willReadFrequently: true });
function clothes(image, b, W, H) {
  const colors = new Array(64).fill(0);
  const x = Math.max(0, b.x + b.w * 0.28), y = Math.max(0, b.y + b.h * 0.2);
  const w = Math.min(W - x, b.w * 0.44), h = Math.min(H - y, b.h * 0.28);
  if (w < 4 || h < 4) return { colors, vest: false };
  ink.drawImage(image, x, y, w, h, 0, 0, 24, 24);
  const px = ink.getImageData(0, 0, 24, 24).data;
  let bright = 0;
  for (let i = 0; i < px.length; i += 4) {
    if (isVestColor(px[i], px[i + 1], px[i + 2])) bright++;
    colors[(px[i] >> 6) * 16 + (px[i + 1] >> 6) * 4 + (px[i + 2] >> 6)] += 1 / 576;
  }
  return { colors, vest: bright / 576 > 0.35 };
}
const sameClothes = (a, b) => a.colors.reduce((sum, v, i) => sum + Math.min(v, b.colors[i]), 0) > 0.75;

function isVestColor(r, g, b) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (max < 110 || d / max < 0.45) return false; // тёмный или блёклый цвет
  const hue = 60 * (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4);
  return vestColor === 'lime' ? hue > 48 && hue < 100 : hue > 8 && hue < 38;
}
