// Одна КАМЕРА на экране: видео, рамки поверх него и кнопки.
import { Watcher, VIOLATIONS, gapBetween } from './rules.js';
import { findObjects, findBodies, takeShot } from './detector.js';

const COLORS = { visitor: '#3ddc97', staff: '#ffd52e', violation: '#ff3b4e' };
const NAMES = { visitor: 'Посетитель', staff: 'Сотрудник' };

// Очередь к нейросетям, одна на все камеры: поиск, руки, поиск, руки... Без неё кто-то один забирает всю мощность.
let queue = Promise.resolve();
const inTurn = (job) => (queue = queue.then(() => job(), () => job()));

export class Camera {
  constructor(name, { file = false, onRemove }) {
    this.name = name;
    this.watcher = new Watcher();
    this.found = null;   // последний ответ ИИ: где люди, животные и предметы
    this.uniform = null; // одежда сотрудника, на которого показали мышкой
    this.fence = null;   // ограждение, нарисованное мышкой
    this.marked = null;  // животное, отмеченное мышкой
    this.clock = this.lastStep = 0; // часы камеры, на паузе они стоят
    this.counts = { visitor: 0, staff: 0, violation: 0, animal: 0 };
    this.alarming = false;
    this.shots = [];     // кадры, которые ждут проверки рук
    this.news = [];      // новые нарушения, о которых ещё не сообщили

    this.el = document.createElement('article');
    this.el.className = 'cam';
    this.el.innerHTML = `<div class="view"><video autoplay muted playsinline></video><canvas></canvas><p class="hint" hidden></p></div>
      <footer><strong></strong><button class="btn" data-a="fence">Ограждение</button><button class="btn" data-a="marked">Отметить животное</button><button class="btn" data-a="remove">Убрать</button></footer>`;
    this.el.querySelector('strong').textContent = this.el.querySelector('strong').title = name;
    this.view = this.el.querySelector('.view');
    this.video = this.el.querySelector('video');
    this.canvas = this.el.querySelector('canvas');
    this.pen = this.canvas.getContext('2d');
    this.file = file;
    if (file) { this.video.controls = true; this.video.loop = true; }
    this.el.querySelector('[data-a=remove]').onclick = onRemove;
    this.view.addEventListener('click', (e) => this.#choose(e), true);
    for (const what of ['fence', 'marked']) this.el.querySelector(`[data-a=${what}]`).onclick = () => this.#draw(what);
  }

  get ready() { return this.video.readyState >= 2 && this.video.videoWidth > 0; }

  // Медленная часть: найти всех в кадре. Идёт в фоне и не тормозит остальное.
  async detect() {
    const { video } = this;
    if (video.currentTime === this.lastDetected) return false; // пауза, кадр не изменился
    // Не чаще 5–6 поисков в секунду: правилам этого хватает. Если работать без отдыха, ноутбук греется и сам замедляется вдвое.
    const rest = 180 - (performance.now() - (this.searchedAt ?? 0));
    if (rest > 0) await new Promise((done) => setTimeout(done, rest));
    this.searchedAt = performance.now();
    this.lastDetected = video.currentTime;
    this.found = { ...await inTurn(() => findObjects(video, video.videoWidth, video.videoHeight, this.found, this.uniform)), fresh: true };
    return true;
  }

  // Быстрая часть: рисует рамки и следит, чтобы правила проверялись без остановки. Возвращает новые нарушения.
  step(now, options) {
    const { video, canvas, found } = this;
    const W = video.videoWidth, H = video.videoHeight;
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    // На паузе видео рамки и тревога остаются на экране: удобно объяснять судьям.
    if (!video.paused) this.clock += now - this.lastStep;
    this.lastStep = now;
    const cams = options.cameras ?? 1; // чем больше камер, тем реже смотрим каждую
    if (found && video.currentTime !== this.lastFrame && this.clock - (this.lastShot ?? -999) >= (this.alert ? 45 : 90) * cams) {
      this.lastFrame = video.currentTime;
      this.lastShot = this.clock;
      const animals = found.animals.filter((a) => !a.hidden);
      if (this.marked) animals.push({ box: this.marked, label: 'Животное' });
      this.shots.push({ ...takeShot(video, W, H), found, animals, time: this.clock });
      if (this.shots.length > 6 / cams) this.shots.shift(); // компьютер не успевает, самый старый кадр пропускаем
    }
    if (this.shots.length && !this.watching) {
      this.watcher.sensitivity = options.sensitivity;
      this.watching = true;
      this.#watch().catch(console.error).finally(() => { this.watching = false; });
    }
    this.#paint(this.clock, options.points);
    return this.news.splice(0);
  }

  // Руки людей и правила: сразу для всех накопленных кадров, по порядку.
  async #watch() {
    let shots;
    const bodies = await inTurn(() => findBodies(shots = this.shots.splice(0)));
    shots.forEach(({ found, animals, time }, i) => {
      // Рука поднята или человек рядом со зверем: сейчас может быть удар, поэтому смотрим вдвое чаще.
      this.alert = bodies[i].some((p) => p.torso && (p.hands.some((hand) => hand && hand.y < p.torso.y + p.torso.h * 0.2)
        || animals.some((a) => gapBetween(a.box, p.box) < p.box.h * 0.3)));
      const items = found.fresh ? found.items : []; // старые рамки предметов второй раз не считаем
      found.fresh = false;
      this.news.push(...this.watcher.update({ people: bodies[i], animals, items, fence: this.fence, pan: found.pan, scene: found.scene }, time));
    });
  }

  // Нажатие на человека: он сотрудник. Запоминаем его одежду, чтобы узнать, когда он вернётся в кадр.
  #choose(e) {
    if (this.drawing || !this.ready) return;
    const person = this.watcher.toggleStaff(this.#toVideo(e));
    if (!person) return;
    e.preventDefault(); e.stopPropagation(); // чтобы видео не встало на паузу
    this.uniform = person.staff ? person.outfit : null;
    this.#paint(this.clock, false);
  }

  snapshot() {
    const c = document.createElement('canvas');
    const k = Math.min(1, 640 / this.canvas.width);
    c.width = this.canvas.width * k; c.height = this.canvas.height * k;
    this.copyTo(c);
    return c.toDataURL('image/jpeg', 0.8);
  }

  copyTo(c) {
    const g = c.getContext('2d');
    g.drawImage(this.video, 0, 0, c.width, c.height);
    g.drawImage(this.canvas, 0, 0, c.width, c.height);
  }

  #paint(time, points) {
    const { pen, canvas } = this;
    const u = Math.max(canvas.width, canvas.height) / 1000; // толщина линий под размер видео
    pen.clearRect(0, 0, canvas.width, canvas.height);
    // Кадр с телефона рисуем сами, в том же слое, что и рамки. Иначе после поворота телефона они расходятся.
    if (!this.file) { pen.drawImage(this.video, 0, 0, canvas.width, canvas.height); this.video.style.opacity = 0; }
    const frame = (b, color, text, { fill = false, dash = false } = {}) => {
      pen.lineWidth = 4 * u; pen.strokeStyle = color;
      pen.setLineDash(dash ? [14 * u, 9 * u] : []);
      pen.beginPath(); pen.roundRect(b.x, b.y, b.w, b.h, 8 * u);
      if (fill) { pen.globalAlpha = 0.28; pen.fillStyle = color; pen.fill(); pen.globalAlpha = 1; }
      pen.stroke();
      if (!text) return;
      pen.font = `600 ${22 * u}px "Golos Text", sans-serif`;
      const w = pen.measureText(text).width + 20 * u, h = 33 * u;
      const x = Math.max(0, Math.min(b.x, canvas.width - w)), y = Math.max(0, b.y - h - 3 * u);
      pen.fillStyle = color; pen.beginPath(); pen.roundRect(x, y, w, h, 7 * u); pen.fill();
      pen.fillStyle = color === COLORS.violation ? '#fff' : '#06202d';
      pen.fillText(text, x + 10 * u, y + 24 * u);
    };
    if (this.fence) frame(this.fence, '#ecc272', 'Ограждение', { dash: true });
    let attack = false;
    for (const a of this.watcher.animals) {
      const wild = time < a.alarmUntil;
      attack ||= wild;
      frame(a.box, wild ? COLORS.violation : '#8fc6ce', wild ? VIOLATIONS[a.reason] : a.label, { fill: wild });
    }
    for (const i of this.found?.items ?? []) frame(i.box, '#e9f3f4', i.label);
    this.counts = { visitor: 0, staff: 0, violation: 0, animal: this.watcher.animals.length };
    for (const p of this.watcher.people) {
      if (time - p.seenAt > 500) continue;
      const s = this.watcher.status(p, time);
      this.counts[s]++;
      frame(p.box, COLORS[s], s === 'violation' ? VIOLATIONS[p.reason] : NAMES[s] + (p.touching ? ' касается животного' : ''), { fill: true });
      if (points) for (const d of [...p.hands, ...p.feet]) if (d) { pen.fillStyle = '#fff'; pen.beginPath(); pen.arc(d.x, d.y, 7 * u, 0, 7); pen.fill(); }
    }
    this.alarming = attack || this.counts.violation > 0;
    if (this.sketch) frame(this.sketch, '#ecc272', '', { dash: true });
    this.el.classList.toggle('violation', this.alarming);
  }

  // Рисование прямоугольника мышкой. Повторное нажатие кнопки стирает его.
  #draw(what) {
    const button = this.el.querySelector(`[data-a=${what}]`), hint = this.el.querySelector('.hint');
    const stop = () => {
      this.sketch = null; hint.hidden = true;
      this.view.classList.remove('drawing');
      this.canvas.onpointerdown = this.canvas.onpointermove = this.canvas.onpointerup = null;
      for (const w of ['fence', 'marked']) this.el.querySelector(`[data-a=${w}]`).classList.toggle('on', !!this[w]);
    };
    const wasDrawing = this.drawing === what;
    stop(); this.drawing = null;
    if (this[what]) { this[what] = null; button.classList.remove('on'); return; }
    if (wasDrawing || !this.ready) return;
    this.drawing = what;
    button.classList.add('on');
    hint.textContent = what === 'fence' ? 'Обведите место, куда нельзя заходить ногами' : 'Обведите животное на видео';
    hint.hidden = false;
    this.view.classList.add('drawing');
    let from;
    this.canvas.onpointerdown = (e) => { from = this.#toVideo(e); this.canvas.setPointerCapture(e.pointerId); };
    this.canvas.onpointermove = (e) => {
      if (!from) return;
      const p = this.#toVideo(e);
      this.sketch = { x: Math.min(from.x, p.x), y: Math.min(from.y, p.y), w: Math.abs(p.x - from.x), h: Math.abs(p.y - from.y) };
    };
    this.canvas.onpointerup = () => {
      if (this.sketch?.w > 20 && this.sketch.h > 20) this[what] = this.sketch;
      this.drawing = null; stop();
    };
  }

  // Точка на экране → точка на видео (вокруг видео могут быть чёрные поля).
  #toVideo(e) {
    const r = this.canvas.getBoundingClientRect(), W = this.canvas.width, H = this.canvas.height;
    const k = Math.min(r.width / W, r.height / H);
    return { x: (e.clientX - r.left - (r.width - W * k) / 2) / k, y: (e.clientY - r.top - (r.height - H * k) / 2) / k };
  }
}
