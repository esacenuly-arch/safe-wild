// «ГЛАЗА» проекта: три готовые нейросети. Все работают в браузере, видео никуда не отправляется.
//   1. D-FINE находит, ГДЕ люди, животные и предметы.
//   2. MobileCLIP смотрит на каждую находку отдельно и говорит, КТО это: тигр, енот, панда, просто куст или ладонь.
//   3. ViTPose находит у людей кисти, ступни и туловище.
import { FilesetResolver, ObjectDetector, PoseLandmarker } from 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/vision_bundle.mjs';
import { overlap, covered, gapBetween, LIMITS } from './rules.js';
import { WORDS, PLANTS, BEASTS } from './animals.js';

const WASM = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/wasm';
const MODELS = 'https://storage.googleapis.com/mediapipe-models';
const TRANSFORMERS = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.4.0';
const DFINE = 'onnx-community/dfine_s_obj2coco-ONNX';
const CLIP = 'Xenova/mobileclip_s2';
const VITPOSE = 'onnx-community/vitpose-plus-small-ONNX';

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
  const gpu = await navigator.gpu?.requestAdapter().catch(() => null);
  [poses, findBoxes, compare] = await Promise.all([
    loadPoses(gpu).catch((e) => { console.warn('ViTPose не запустился, берём запасную сеть:', e); return loadSparePoses(files); }),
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
  return async (pictures) => { // для каждой картинки возвращает вероятность каждого слова
    const N = 256 * 256, input = new Float32Array(pictures.length * 3 * N);
    pictures.forEach((pixels, n) => { for (let i = 0; i < N; i++) for (let k = 0; k < 3; k++) input[(n * 3 + k) * N + i] = pixels[i * 4 + k] / 255; });
    const all = (await model({ pixel_values: new Tensor('float32', input, [pictures.length, 3, 256, 256]) })).image_embeds.data;
    return pictures.map((_, n) => {
      const v = all.subarray(n * size, (n + 1) * size), length = Math.hypot(...v);
      const power = WORDS.map((_, w) => { let sum = 0; for (let i = 0; i < size; i++) sum += v[i] * words[w * size + i]; return Math.exp(100 * sum / length); });
      const total = power.reduce((x, y) => x + y);
      return power.map((p) => p / total);
    });
  };
}

// Главный детектор. Ему нужна технология WebGPU.
async function loadDFine(gpu) {
  if (!gpu) throw new Error('нет WebGPU');
  const { AutoModel, Tensor } = await import(TRANSFORMERS);
  const model = await AutoModel.from_pretrained(DFINE, { device: 'webgpu', dtype: 'fp32' });
  const S = 512, N = S * S, names = model.config.id2label;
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

// Сеть, которая находит суставы. Ей сразу показывают рамку человека, поэтому она не путается в толпе.
// Возвращает для каждой рамки 17 точек: 5 и 6 — плечи, 7 и 8 — локти, 9 и 10 — кисти, 11 и 12 — бёдра, 13 и 14 — колени, 15 и 16 — ступни.
async function loadPoses(gpu) {
  if (!gpu) throw new Error('нет WebGPU');
  const { AutoModel, Tensor } = await import(TRANSFORMERS);
  const model = await AutoModel.from_pretrained(VITPOSE, { device: 'webgpu', dtype: gpu.features.has('shader-f16') ? 'fp16' : 'fp32' });
  const W = 192, H = 256, N = W * H, mean = [0.485, 0.456, 0.406], spread = [0.229, 0.224, 0.225];
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true });
  return async (list) => {
    const input = new Float32Array(list.length * 3 * N);
    const cuts = list.map(({ image, box: b }, n) => { // вырезаем человека с запасом: рука может вылететь за рамку
      const h = Math.max(b.h, b.w * H / W) * 1.25, w = h * W / H, x = b.x + b.w / 2 - w / 2, y = b.y + b.h / 2 - h / 2;
      g.fillStyle = '#000'; g.fillRect(0, 0, W, H); g.drawImage(image, x, y, w, h, 0, 0, W, H);
      const px = g.getImageData(0, 0, W, H).data;
      for (let i = 0; i < N; i++) for (let k = 0; k < 3; k++) input[(n * 3 + k) * N + i] = (px[i * 4 + k] / 255 - mean[k]) / spread[k];
      return { x, y, w, h };
    });
    const { heatmaps } = await model({ pixel_values: new Tensor('float32', input, [list.length, 3, H, W]) });
    const [, joints, rows, cols] = heatmaps.dims, map = heatmaps.data, size = rows * cols;
    // Для каждого сустава сеть рисует карту. Сустав там, где карта ярче всего.
    return cuts.map((cut, n) => Array.from({ length: joints }, (_, k) => {
      const from = (n * joints + k) * size;
      let best = 0;
      for (let i = 1; i < size; i++) if (map[from + i] > map[from + best]) best = i;
      const col = best % cols, row = (best - col) / cols;
      return { x: cut.x + (col + 0.5) / cols * cut.w, y: cut.y + (row + 0.5) / rows * cut.h, score: map[from + best] };
    }));
  };
}

// Запасная сеть для рук и ног, если нет WebGPU.
async function loadSparePoses(files) {
  const create = (delegate) => PoseLandmarker.createFromOptions(files, { baseOptions: { modelAssetPath: `${MODELS}/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task`, delegate }, runningMode: 'IMAGE', numPoses: 1, minPoseDetectionConfidence: 0.5 });
  const net = await create('GPU').catch(() => create('CPU')); // видеокарта не подошла — считаем процессором
  const ORDER = [0, 2, 5, 7, 8, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]; // те же 17 точек в этой сети
  const c = document.createElement('canvas'); c.width = c.height = 384;
  const g = c.getContext('2d');
  return async (list) => list.map(({ image, box: b }) => {
    const size = Math.max(b.w, b.h) * 1.5, x = b.x + b.w / 2 - size / 2, y = b.y + b.h / 2 - size / 2;
    g.fillStyle = '#777'; g.fillRect(0, 0, 384, 384); g.drawImage(image, x, y, size, size, 0, 0, 384, 384);
    const marks = net.detect(c).landmarks[0];
    return ORDER.map((i) => (marks ? { x: x + marks[i].x * size, y: y + marks[i].y * size, score: marks[i].visibility } : { x: 0, y: 0, score: 0 }));
  });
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

// КТО это? Для каждой рамки возвращает { sure: насколько это вообще животное, names: { Тигр: 0.88, ... }, hand, plant }.
const cropCanvas = document.createElement('canvas');
cropCanvas.width = cropCanvas.height = 256;
const cropPen = cropCanvas.getContext('2d', { willReadFrequently: true });
async function whoIs(image, boxes) {
  if (!boxes.length) return [];
  const pictures = boxes.map((b) => {
    const m = 0.08 * Math.max(b.w, b.h);
    cropPen.fillStyle = '#777';
    cropPen.fillRect(0, 0, 256, 256);
    cropPen.drawImage(image, b.x - m, b.y - m, b.w + 2 * m, b.h + 2 * m, 0, 0, 256, 256);
    return cropPen.getImageData(0, 0, 256, 256).data;
  });
  return (await compare(pictures)).map((chances) => {
    const who = { sure: 0, names: {}, hand: 0, plant: 0 };
    WORDS.forEach(([word, name], i) => {
      if (name) { who.names[name] = (who.names[name] ?? 0) + chances[i]; who.sure += chances[i]; }
      if (word === 'a human hand') who.hand = chances[i];
      if (PLANTS.includes(word)) who.plant += chances[i];
    });
    return who;
  });
}
const MAX_LOOKS = 3; // сколько находок разглядываем за раз. Остальные ждут следующего кадра, иначе в толпе рамки отстают

// СДВИГ КАМЕРЫ. Телефон в руках двигается, и все звери в кадре «едут» вместе с фоном. Это не бег.
// Сжимаем кадр до 64×64 точек и ищем, на сколько точек его надо сдвинуть, чтобы он лёг на прошлый.
const SMALL = 64, REACH = 9;
const tiny = document.createElement('canvas'); tiny.width = tiny.height = SMALL;
const tinyPen = tiny.getContext('2d', { willReadFrequently: true });
function cameraShift(image, before, W, H) {
  tinyPen.drawImage(image, 0, 0, SMALL, SMALL);
  const px = tinyPen.getImageData(0, 0, SMALL, SMALL).data, gray = new Float32Array(SMALL * SMALL);
  for (let i = 0; i < gray.length; i++) gray[i] = px[i * 4] + px[i * 4 + 1] + px[i * 4 + 2];
  const old = before?.gray, pan = before?.pan ?? { x: 0, y: 0 };
  if (!old) return { gray, pan };
  const mismatch = (dx, dy) => { // насколько кадры не совпадают при таком сдвиге
    let sum = 0;
    for (let y = REACH; y < SMALL - REACH; y++) for (let x = REACH; x < SMALL - REACH; x++) sum += Math.abs(gray[y * SMALL + x] - old[(y - dy) * SMALL + x - dx]);
    return sum;
  };
  let best = { dx: 0, dy: 0, sum: mismatch(0, 0) };
  const still = best.sum;
  for (let dy = -REACH; dy <= REACH; dy++) for (let dx = -REACH; dx <= REACH; dx++) {
    const sum = mismatch(dx, dy);
    if (sum < best.sum) best = { dx, dy, sum };
  }
  // СМЕНА ПЛАНА в ролике: даже после сдвига почти полкадра другое. При обычном движении меняется меньше 40 %.
  let other = 0, all = 0;
  for (let y = REACH; y < SMALL - REACH; y++) for (let x = REACH; x < SMALL - REACH; x++, all++) if (Math.abs(gray[y * SMALL + x] - old[(y - best.dy) * SMALL + x - best.dx]) > 90) other++;
  if (other > all * 0.45) return { gray, pan, cut: true };
  if (best.sum > still * 0.75) return { gray, pan }; // сдвиг мало что объясняет: камера стоит или сменилась сцена
  return { gray, pan: { x: pan.x + best.dx / SMALL * W, y: pan.y + best.dy / SMALL * H } };
}

// Кусок кадра вокруг всех найденных людей и зверей. Если они и так занимают почти полкадра, приближать незачем.
function placeToZoom(before, W, H) {
  const boxes = [...(before?.people ?? []), ...(before?.animals ?? [])].map((d) => d.box);
  if (!boxes.length) return null;
  const left = Math.min(...boxes.map((b) => b.x)), right = Math.max(...boxes.map((b) => b.x + b.w));
  const top = Math.min(...boxes.map((b) => b.y)), bottom = Math.max(...boxes.map((b) => b.y + b.h));
  const extra = Math.max(right - left, bottom - top, Math.min(W, H) * 0.3) * 0.4; // запас: зверь может побежать
  const x = Math.max(0, left - extra), y = Math.max(0, top - extra);
  const w = Math.min(W, right + extra) - x, h = Math.min(H, bottom + extra) - y;
  return w * h < W * H * 0.4 ? { x, y, w, h } : null;
}
const closeUp = document.createElement('canvas');
async function findInside(image, part) {
  resize(closeUp, 512, 512);
  closeUp.getContext('2d', { willReadFrequently: true }).drawImage(image, part.x, part.y, part.w, part.h, 0, 0, 512, 512);
  return (await findBoxes(closeUp, part.w, part.h)).map((d) => ({ ...d, box: { ...d.box, x: d.box.x + part.x, y: d.box.y + part.y } }));
}

// Это тот же самый зверь или человек, просто сдвинулся? Бегущий зверь между кадрами успевает пробежать свою длину.
function isSame(a, b) {
  if ((a.name === 'person') !== (b.name === 'person')) return overlap(a.box, b.box) > 0.5;
  const reach = a.name === 'person' ? b.box.h * 0.4 : Math.max(b.box.w, b.box.h) * 1.3;
  return Math.hypot(a.box.x + a.box.w / 2 - b.box.x - b.box.w / 2, a.box.y + a.box.h / 2 - b.box.y - b.box.h / 2) < reach;
}

// Первый шаг: где кто находится (около 90 мс). before — прошлый результат этой же камеры,
// по нему мы помним, кого уже узнали. uniform — одежда сотрудника, если её показали.
const frozen = document.createElement('canvas');
export async function findObjects(video, W, H, before, uniform) {
  const image = frozen; // замораживаем кадр: пока сеть думает, видео идёт дальше
  resize(image, W, H);
  image.getContext('2d', { willReadFrequently: true }).drawImage(video, 0, 0, W, H);
  // Телефон снимает экран издалека, и звери в кадре мелкие. Поэтому по очереди смотрим то весь кадр,
  // то увеличенный кусок, где уже кого-то видели.
  const { gray, pan, cut } = cameraShift(image, before, W, H);
  const scene = (before?.scene ?? 0) + (cut ? 1 : 0); // номер плана
  if (cut) before = null; // это уже другое место, прошлых людей и зверей здесь нет
  const zoom = placeToZoom(before, W, H), close = !!zoom && !before.close;
  const seen = close ? await findInside(image, zoom) : await findBoxes(image, W, H);
  // Кого на общем кадре не разглядели, берём с прошлого увеличенного куска.
  const all = before?.close ? [...seen, ...before.seen.filter((d) => !seen.some((f) => isSame(f, d))).map(({ name, score, box }) => ({ name, score, box }))] : seen;

  const items = withoutCopies(all.filter((d) => d.score > 0.35 && (FORBIDDEN[d.name] || THROWABLE[d.name])), (a, b) => overlap(a, b) > 0.5)
    .map((d) => ({ box: d.box, label: FORBIDDEN[d.name] ?? THROWABLE[d.name], forbidden: d.name in FORBIDDEN }));
  const beasts = withoutCopies(all.filter((d) => BEASTS.has(d.name)), 
    // Слабая находка поверх уверенной — чаще всего лапа или хвост того же зверя.
    (a, b, score) => overlap(a, b) > 0.5 || covered(a, b) > (score < 0.4 ? 0.3 : 0.6) || covered(b, a) > 0.6);
  // Нового человека берём, только если сеть уверена. Знакомого держим и на размытом кадре: в драке и на бегу всё смазано.
  const familiar = (b) => before?.people.some((p) => overlap(p.box, b) > 0.3);
  const humans = withoutCopies(all.filter((d) => d.name === 'person' && (d.score > 0.45 || (d.score > 0.25 && familiar(d.box)))), (a, b) => overlap(a, b) > 0.55);

  // Кого пора разглядеть второй сетью? Сначала смотрим каждый раз, потом изредка: имя уже известно.
  for (const a of beasts) {
    a.old = before?.animals.find((o) => overlap(o.box, a.box) > 0.3);
    a.checks = a.old?.checks ?? 0;
    a.due = a.checks < 3 || a.checks % 3 === 0;
  }
  // Панда на задних лапах похожа на человека, а одну ладонь сеть тоже считает человеком. Поэтому людей тоже перепроверяем.
  for (const h of humans) {
    const old = before?.people.find((p) => overlap(p.box, h.box) > 0.4);
    h.known = before?.animals.some((a) => a.wasHuman && overlap(a.box, h.box) > 0.5);
    h.rival = beasts.find((a) => overlap(a.box, h.box) > 0.5);
    h.checks = old?.checks ?? 0;
    h.part = old?.part ?? false;
    h.due = h.checks < 1 || (h.score < 0.85 && (h.checks < 3 || h.checks % 8 === 0)) || h.rival || h.known;
    if (!h.due) h.checks++;
  }
  const queue = [...beasts, ...humans].filter((d) => d.due).sort((a, b) => a.checks - b.checks).slice(0, MAX_LOOKS);
  (await whoIs(image, queue.map((d) => d.box))).forEach((who, i) => { queue[i].who = who; queue[i].checks++; });
  for (const a of beasts) if (!a.due) a.checks++;

  const people = [];
  for (const h of humans) {
    const { who, rival, known } = h;
    if (who) {
      h.part = who.hand > 0.5; // видна только рука, всего человека в кадре нет
      if (who.plant > 0.7 && h.score < 0.7) continue;
      if (rival && who.sure > 0.6) continue; // рамка лежит на звере, и внутри видно зверя: это его лапа или бок
      if (h.score < 0.85 && !h.part && Math.max(...Object.values(who.names)) > (known ? 0.3 : 0.6)) { // уверенно назвала зверя, а не «кто-то тёмный»
        if (rival) rival.wasHuman = true;
        else beasts.push({ ...h, wasHuman: true, old: before?.animals.find((o) => overlap(o.box, h.box) > 0.3) });
        continue;
      }
      if (rival && beasts.includes(rival)) beasts.splice(beasts.indexOf(rival), 1);
    }
    people.push(h);
  }

  const animals = [];
  for (const a of beasts) {
    const { who, old, checks } = a, votes = { ...old?.votes };
    let sure = old?.sure, looks = old?.looks ?? 0;
    if (who) {
      sure = sure === undefined ? who.sure : sure * 0.6 + who.sure * 0.4;
      looks = looks * 0.85 + 1; // старые взгляды постепенно забываем
      for (const k in votes) votes[k] *= 0.85;
      for (const k in who.names) votes[k] = (votes[k] ?? 0) + who.names[k];
    }
    if (sure === undefined) continue; // ещё не разглядели, покажем в следующий раз
    // Куст, камень или пятно на экране, а не зверь. Находку помним, но не показываем.
    const label = bestName(votes, looks), part = (a.box.w * a.box.h) / (W * H); // какую часть кадра занимает
    const hidden = sure < (a.score < 0.4 ? 0.6 : 0.35) || part < 0.002 || (part < 0.03 && a.score < 0.4 && label === 'Животное');
    animals.push({ box: a.box, label, votes, looks, checks, sure, hidden, wasHuman: a.wasHuman || (old?.wasHuman && a.score < 0.7) });
  }

  return {
    animals, items, gray, pan, scene, close, seen: seen.filter((d) => d.score > 0.25),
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

// Второй шаг: руки, ноги и туловище. Удар длится доли секунды, поэтому камера копит кадры каждые 45–90 мс,
// а сеть разбирает их пачкой: так выходит в несколько раз быстрее, чем по одному.
const MAX_BODIES = 2; // скольких людей успеваем рассмотреть. Первыми смотрим тех, кто ближе к животным

// Уменьшенная копия кадра. k — во сколько раз она меньше видео.
// Холсты не создаём заново, а берём по кругу: иначе память забивается и страница через минуту тормозит.
const ring = Array.from({ length: 20 }, () => document.createElement('canvas'));
let nextInRing = 0;
export function takeShot(video, W, H) {
  const k = Math.min(1, 960 / Math.max(W, H)), image = ring[nextInRing++ % ring.length];
  resize(image, Math.round(W * k), Math.round(H * k));
  image.getContext('2d', { willReadFrequently: true }).drawImage(video, 0, 0, image.width, image.height);
  return { image, k };
}
function resize(canvas, w, h) { if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; } }

// shots: [{ image, k, found, animals }]. Возвращает для каждого кадра список людей с руками и ногами.
export async function findBodies(shots) {
  const result = shots.map(({ found }) => found.people.map((p) => ({ ...p, hands: [null, null], feet: [null, null], torso: null })));
  const chosen = [];
  shots.forEach(({ image, k, animals }, i) => {
    const gap = ({ box }) => Math.min(99, ...animals.map((a) => gapBetween(a.box, box) / box.h));
    // У одной ладони туловища нет, ИИ его выдумает, поэтому такие рамки пропускаем. И тех, кто до животного не докинет.
    for (const p of result[i].filter((q) => !q.part && gap(q) < LIMITS.throwRange).sort((a, b) => gap(a) - gap(b) || b.box.h - a.box.h).slice(0, MAX_BODIES)) {
      chosen.push({ owner: p, k, image, box: { x: p.box.x * k, y: p.box.y * k, w: p.box.w * k, h: p.box.h * k } });
    }
  });
  if (!chosen.length) return result;
  const all = await poses(chosen), middle = (b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
  chosen.forEach(({ owner, k }, n) => {
    const marks = all[n].map((m) => ({ x: m.x / k, y: m.y / k, score: m.score })), b = owner.box, sure = (...list) => list.every((i) => marks[i].score > 0.3);
    if (!sure(5, 6) || marks[11].score < 0.15 || marks[12].score < 0.15) return; // бёдра часто закрыты забором, им верим легче
    const body = [5, 6, 11, 12].map((i) => marks[i]), xs = body.map((p) => p.x), ys = body.map((p) => p.y);
    const t = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    const c = middle(t);
    // Туловище должно лежать внутри рамки человека и подходить ей по размеру.
    if (c.x < b.x || c.x > b.x + b.w || c.y < b.y || c.y > b.y + b.h || t.h < b.h * 0.12 || t.h > b.h * 0.8) return;
    // Кисти верим, только если видны и плечо, и локоть, и рука не длиннее настоящей. Ступне — если видно колено.
    const joined = (end, bend, start) => (sure(end, bend, start) && Math.hypot(marks[end].x - marks[start].x, marks[end].y - marks[start].y) < b.h * 0.6 ? { x: marks[end].x, y: marks[end].y } : null);
    owner.hands = [joined(9, 7, 5), joined(10, 8, 6)];
    owner.feet = [joined(15, 13, 11), joined(16, 14, 12)];
    owner.torso = t;
  });
  return result;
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
