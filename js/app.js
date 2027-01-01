// ГЛАВНЫЙ ФАЙЛ: соединяет вход, разделы, камеры, ИИ и тревогу.
import { VIOLATIONS } from './rules.js';
import { loadAI, setVestColor } from './detector.js';
import { openPhoneLine } from './phones.js';
import { Camera } from './camera.js';

const $ = (id) => document.getElementById(id);
const cameras = new Map(); // ключ -> Camera
const events = [];         // уведомления, самые новые первыми
const options = { sensitivity: 1, points: false };
let aiState = 'loading', phones, phoneLink, unread = 0, page = 'home', count = 0;

// ---------- Вход ----------
$('signup').onsubmit = (e) => {
  e.preventDefault();
  const f = new FormData(e.target); // остаётся только в памяти этой вкладки
  const name = document.createElement('b');
  name.textContent = `${f.get('first')} ${f.get('last')}`;
  $('who').replaceChildren(name, f.get('org'));
  $('login').hidden = true; $('app').hidden = false;
  audio(); // браузер разрешает звук только после нажатия
  go('home');
  startAI(); startPhones();
};

// ---------- Разделы ----------
function go(to) {
  page = to;
  $('app').dataset.page = to;
  for (const p of document.querySelectorAll('.page')) {
    const on = p.id === to;
    p.classList.toggle('away', !on); p.inert = !on;
  }
  for (const b of document.querySelectorAll('nav [data-go]')) {
    if (b.dataset.go === to) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  if (to === 'notices') { unread = 0; showEvents(); }
  scrollTo(0, 0);
}
document.addEventListener('click', (e) => {
  const to = e.target.closest('[data-go]');
  if (to) go(to.dataset.go);
  if (e.target.closest('[data-qr]')) $('qrBox').showModal();
  if (e.target.closest('[data-file]')) $('file').click();
  if (e.target.closest('[data-self]')) openOwnCamera();
});

// ---------- Камеры ----------
function addCamera(key, name, source, file = false) {
  let cam = cameras.get(key);
  if (!cam) {
    cam = new Camera(name, { file, onRemove: () => (key.startsWith('phone') ? phones.kick(+key.slice(5)) : removeCamera(key)) });
    cameras.set(key, cam);
    $('grid').append(cam.el);
  }
  if (typeof source === 'string') cam.video.src = source; else cam.video.srcObject = source;
  cam.video.play().catch(() => {});
  $('noCams').hidden = true; $('tip').hidden = false;
  return cam;
}
function removeCamera(key) {
  const cam = cameras.get(key);
  if (!cam) return;
  if (!key.startsWith('phone')) cam.video.srcObject?.getTracks().forEach((t) => t.stop());
  if (cam.video.src) URL.revokeObjectURL(cam.video.src);
  cam.el.remove(); cameras.delete(key);
  $('noCams').hidden = cameras.size > 0; $('tip').hidden = !cameras.size;
}
$('file').onchange = (e) => {
  const file = e.target.files[0];
  if (file) {
    const cam = addCamera(`file${++count}`, file.name, URL.createObjectURL(file), true);
    go('cameras');
    cam.video.onerror = () => { cam.el.querySelector('strong').textContent = 'Видео не открылось, нужен MP4'; };
  }
  e.target.value = '';
};
// Камера устройства, на котором открыт сайт: на телефоне это задняя камера.
const onPhone = matchMedia('(pointer: coarse) and (max-width: 900px)').matches;
if (onPhone) for (const b of document.querySelectorAll('[data-self]')) b.textContent = 'Снимать этим телефоном';
async function openOwnCamera() {
  if (cameras.has('own')) return go('cameras');
  if (!navigator.mediaDevices) return say('Камера работает только по адресу https');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } });
    if (cameras.has('own')) return stream.getTracks().forEach((t) => t.stop()); // нажали дважды
    addCamera('own', onPhone ? 'Этот телефон' : 'Веб-камера', stream);
    go('cameras');
  } catch { say('Камера недоступна. Разрешите доступ к ней в браузере.'); }
}

function startPhones() {
  $('localWarning').hidden = !['localhost', '127.0.0.1'].includes(location.hostname);
  if (typeof Peer === 'undefined' || typeof qrcode === 'undefined') { $('qr').textContent = 'Нет интернета. Проверьте сеть и обновите страницу.'; return; }
  phones = openPhoneLine({
    onReady(link) {
      phoneLink = link;
      const code = qrcode(0, 'M'); code.addData(link); code.make();
      $('qr').innerHTML = code.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
    },
    onProblem(text) { $('qr').textContent = text; },
    onVideo(n, name, stream) { addCamera(`phone${n}`, name, stream); if ($('qrBox').open) { $('qrBox').close(); go('cameras'); } },
    onLeave(n) { removeCamera(`phone${n}`); say(`Телефон ${n + 1} отключился`); },
  });
}
$('closeQr').onclick = () => $('qrBox').close();
$('copy').onclick = async () => {
  if (!phoneLink) return;
  try { await navigator.clipboard.writeText(phoneLink); $('copy').textContent = 'Ссылка скопирована'; }
  catch { $('copy').textContent = 'Не удалось скопировать'; }
  setTimeout(() => { $('copy').textContent = 'Скопировать ссылку'; }, 2000);
};

// ---------- ИИ ----------
async function startAI() {
  try { await loadAI(); aiState = 'ready'; }
  catch (e) { console.error(e); aiState = 'failed'; }
  requestAnimationFrame(loop);
}
let turn = 0, searchTurn = 0, searching = false;
function loop() {
  // За один шаг проверяем одну камеру, по очереди. Так страница не зависает.
  const ready = [...cameras].filter(([, c]) => c.ready);
  if (ready.length && aiState === 'ready') {
    if (!searching) {
      searching = true;
      ready[searchTurn++ % ready.length][1].detect().catch(console.error).finally(() => { searching = false; });
    }
    options.cameras = ready.length;
    const [key, cam] = ready[turn++ % ready.length];
    try { for (const { type } of cam.step(performance.now(), options)) alarm(key, cam, type); }
    catch (e) { console.error(e); }
  }
  showLive(ready.map(([, c]) => c));
  showCalm();
  requestAnimationFrame(loop);
}

// На главной показываем камеру с тревогой, а если всё спокойно, то первую.
const live = document.querySelector('#live canvas');
function showLive(ready) {
  const cam = ready.find((c) => c.alarming) ?? ready[0];
  live.hidden = !cam; live.nextElementSibling.hidden = !!cam;
  $('liveName').hidden = !cam; $('liveName').textContent = cam?.name ?? '';
  showCounts();
  if (!cam || page !== 'home' || !cam.canvas.width) return;
  if (live.width !== cam.canvas.width || live.height !== cam.canvas.height) { live.width = cam.canvas.width; live.height = cam.canvas.height; }
  cam.copyTo(live);
}

// Сколько сейчас в кадре людей и животных, и где камеры на карте.
const SPOTS = [[27, 34], [68, 30], [47, 66], [80, 62], [16, 72], [52, 18]];
let pinsKey = '';
function showCounts() {
  const all = [...cameras.values()];
  for (const b of document.querySelectorAll('[data-count]')) b.textContent = all.reduce((sum, c) => sum + c.counts[b.dataset.count], 0);
  const key = all.map((c) => c.name + c.alarming).join();
  if (key === pinsKey) return; // ничего не изменилось
  pinsKey = key;
  for (const map of document.querySelectorAll('.map')) {
    map.querySelectorAll('.pin').forEach((p) => p.remove());
    all.slice(0, SPOTS.length).forEach((c, i) => {
      const pin = document.createElement('span');
      pin.className = c.alarming ? 'pin bad' : 'pin';
      pin.style.left = SPOTS[i][0] + '%'; pin.style.top = SPOTS[i][1] + '%';
      pin.innerHTML = '<svg class="icon"><use href="#i-cam"/></svg>';
      pin.append(c.name.length > 14 ? c.name.slice(0, 13) + '…' : c.name);
      map.append(pin);
    });
  }
}

let message = '', messageUntil = 0;
function say(text) { message = text; messageUntil = performance.now() + 4000; }
function showCalm() {
  const bad = [...cameras.values()].filter((c) => c.alarming);
  document.body.classList.toggle('alarm', bad.length > 0);
  let text, cls = '';
  if (bad.length) { text = `Тревога: ${bad.map((c) => c.name).join(', ')}`; cls = 'bad'; }
  else if (performance.now() < messageUntil) { text = message; cls = 'wait'; }
  else if (aiState === 'failed') { text = 'ИИ не загрузился. Проверьте интернет и обновите страницу.'; cls = 'bad'; }
  else if (!cameras.size) { text = 'ИИ готов. Подключите камеру'; cls = 'wait'; }
  else text = 'Всё спокойно';
  if ($('calm').textContent !== text) $('calm').textContent = text;
  $('calm').className = cls;
}

// ---------- Тревога ----------
function alarm(key, cam, type) {
  siren();
  if (key.startsWith('phone')) phones?.alarm(+key.slice(5), VIOLATIONS[type]);
  events.unshift({ type, cam: cam.name, at: new Date(), shot: cam.snapshot() });
  events.length = Math.min(events.length, 50);
  if (page !== 'notices') unread++;
  showEvents();
}
function showEvents() {
  const row = (e) => {
    const li = document.createElement('li');
    li.innerHTML = '<svg class="icon"><use href="#i-warn"/></svg><div><b></b><span></span></div><img alt="Снимок нарушения">';
    li.querySelector('b').textContent = VIOLATIONS[e.type];
    li.querySelector('span').textContent = `${e.cam}, ${e.at.toLocaleTimeString('ru')}`;
    li.querySelector('img').src = e.shot;
    return li;
  };
  $('recent').replaceChildren(...events.slice(0, 3).map(row));
  $('all').replaceChildren(...events.map(row));
  $('recentEmpty').hidden = $('allEmpty').hidden = events.length > 0;
  $('clear').hidden = !events.length;
  $('unread').hidden = !unread; $('unread').textContent = unread;
}
$('clear').onclick = () => { events.length = 0; unread = 0; showEvents(); };

let sound;
function audio() { sound ??= new AudioContext(); sound.resume(); return sound; }
let sirenUntil = 0;
function siren(force = false) {
  if (!$('sound').checked && !force) return;
  const a = audio(), t = a.currentTime;
  if (t < sirenUntil) return; // сирена уже звучит
  sirenUntil = t + 2.4;
  const o = a.createOscillator(), g = a.createGain();
  o.type = 'sawtooth';
  for (let i = 0; i < 4; i++) { o.frequency.setValueAtTime(620, t + i * 0.6); o.frequency.linearRampToValueAtTime(1150, t + i * 0.6 + 0.3); o.frequency.linearRampToValueAtTime(620, t + i * 0.6 + 0.6); }
  g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.35, t + 0.03); g.gain.setValueAtTime(0.35, t + 2.3); g.gain.linearRampToValueAtTime(0, t + 2.4);
  o.connect(g).connect(a.destination); o.start(t); o.stop(t + 2.4);
}

// ---------- Настройки ----------
$('testSound').onclick = () => siren(true);
$('vest').onchange = (e) => setVestColor(e.target.value);
$('points').onchange = (e) => { options.points = e.target.checked; };
$('sens').oninput = (e) => {
  options.sensitivity = +e.target.value;
  $('sensText').textContent = options.sensitivity < 0.9 ? 'Низкая: меньше ложных тревог' : options.sensitivity > 1.1 ? 'Высокая: замечает слабые движения' : 'Обычная';
};
showEvents();
