// ПРАВИЛА НАРУШЕНИЙ — «мозг» Safe-Wild.
// ИИ (detector.js) говорит, ГДЕ люди, животные и предметы.
// Этот файл решает, есть ли нарушение. Здесь нет ни видео, ни нейросетей, только геометрия,
// поэтому правила легко читать, менять и проверять (см. tests.html).
//
// Рамка (box) — это {x, y, w, h}: левый верхний угол, ширина и высота в пикселях.

export const VIOLATIONS = {
  item: 'Запрещённый предмет',
  intrusion: 'Проникновение',
  throw: 'Бросок',
  strike: 'Удар',
};

// Числа, которые команда может подбирать по результатам испытаний.
// Скорость и расстояние измеряем в «ростах человека»: так правило работает и вблизи, и вдали.
export const LIMITS = {
  strikeSpeed: 1.6,    // быстрее этого (ростов в секунду) рука считается бьющей
  strikeDistance: 0.15, // рука должна пройти хотя бы столько ростов
  handReach: 0.22,     // предмет ближе этого к кисти считается «в руке»
  zoneMargin: 0.5,     // насколько опасная зона шире самого животного
  throwDistance: 0.45, // сколько ростов должен пролететь предмет
  throwWindow: 1500,   // за сколько миллисекунд он должен долететь
  alarmTime: 5000,     // сколько миллисекунд человек остаётся красным
  memory: 1500,        // сколько помним человека или животное, если ИИ их потерял
};

const center = (b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const inside = (p, b) => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
const minus = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });

export function expand(b, part) {
  const m = Math.max(b.w, b.h) * part;
  return { x: b.x - m, y: b.y - m, w: b.w + 2 * m, h: b.h + 2 * m };
}

// Насколько две рамки совпадают: 0 — не касаются, 1 — одинаковые.
export function overlap(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / (a.w * a.h + b.w * b.h - w * h);
}

// Один наблюдатель на одну камеру. Он помнит, что было в прошлых кадрах.
export class Watcher {
  constructor() {
    this.people = [];
    this.animals = [];
    this.held = new Map(); // какой предмет кто держал последним
    this.nextId = 1;
    this.sensitivity = 1;  // больше 1 — тревога срабатывает легче
  }

  // seen: { people, animals, items, fence }, time — миллисекунды.
  // Возвращает список НОВЫХ нарушений: [{ type, person }]
  update(seen, time) {
    this.#rememberAnimals(seen.animals, time);
    this.#rememberPeople(seen.people, time);
    const events = [];
    const alarm = (person, type) => {
      const isNew = time >= person.alarmUntil || person.reason !== type;
      person.alarmUntil = time + LIMITS.alarmTime;
      person.reason = type;
      if (isNew) events.push({ type, person });
    };

    for (const person of this.people) {
      if (person.seenAt !== time) continue;
      if (this.#isStriking(person, time)) alarm(person, 'strike');
      // Сотруднику по работе можно заходить к животным.
      if (seen.fence && !person.staff && this.#isIntruding(person, seen.fence, time)) alarm(person, 'intrusion');
    }
    this.#checkItems(seen.items, time, alarm);
    return events;
  }

  status(person, time) {
    if (time < person.alarmUntil) return 'violation';
    return person.staff ? 'staff' : 'visitor';
  }

  #rememberAnimals(found, time) {
    const old = this.animals;
    this.animals = found.map((a) => {
      const before = old.find((o) => sameAnimal(o, a));
      const path = [...(before?.path ?? []), { time, ...center(a.box) }].filter((p) => time - p.time < 2000);
      return { ...a, seenAt: time, path };
    });
    // Животное могли заслонить — помним его ещё немного.
    for (const o of old) {
      const replaced = this.animals.some((a) => sameAnimal(a, o));
      if (!replaced && time - o.seenAt < LIMITS.memory) this.animals.push(o);
    }
  }

  #rememberPeople(found, time) {
    const free = new Set(this.people);
    for (const f of found) {
      let best = null, bestScore = 0.05;
      for (const p of free) {
        // Быстрый человек успевает сместиться на ширину своего тела, поэтому смотрим и на близость.
        const near = 1 - distance(center(p.box), center(f.box)) / Math.max(f.box.w * 1.3, f.box.h * 0.4);
        const score = overlap(p.box, f.box) + Math.max(0, near) * 0.5;
        if (score > bestScore) { best = p; bestScore = score; }
      }
      if (!best) {
        best = { id: this.nextId++, vest: 0, staff: false, limbs: [], alarmUntil: 0, reason: null, itemHits: [], fenceHits: [] };
        this.people.push(best);
      }
      free.delete(best);
      best.box = f.box;
      best.hands = f.hands;
      best.feet = f.feet;
      best.seenAt = time;
      // Жилет проверяем по нескольким кадрам, чтобы рамка не мигала.
      best.vest = best.vest * 0.8 + (f.vest ? 0.2 : 0);
      if (best.vest > 0.6) best.staff = true;
      if (best.vest < 0.3) best.staff = false;
      best.limbs.push({ time, points: [f.hands[0], f.hands[1], f.feet[0], f.feet[1]] });
      best.limbs = best.limbs.filter((l) => time - l.time < 600);
    }
    this.people = this.people.filter((p) => time - p.seenAt < LIMITS.memory);
  }

  // УДАР: рука или нога быстро движется и попадает в животное.
  #isStriking(person, time) {
    const now = person.limbs.at(-1);
    for (const animal of this.animals) {
      const target = expand(animal.box, 0.08);
      for (let i = 0; i < 4; i++) {
        const p = now.points[i];
        if (!p || !inside(p, target)) continue;
        for (const before of person.limbs) {
          const dt = time - before.time;
          const q = before.points[i];
          if (!q || dt < 60 || dt > 400) continue;
          // Считаем движение относительно животного: если трясётся телефон, это не удар.
          const move = distance(minus(p, animalAt(animal, time)), minus(q, animalAt(animal, before.time))) / person.box.h;
          if (move > LIMITS.strikeDistance && move / (dt / 1000) > LIMITS.strikeSpeed / this.sensitivity) return true;
        }
      }
    }
    return false;
  }

  // ПРОНИКНОВЕНИЕ: ноги человека внутри нарисованного ограждения.
  #isIntruding(person, fence, time) {
    const feet = { x: person.box.x + person.box.w / 2, y: person.box.y + person.box.h };
    return enoughHits(person, 'fenceHits', inside(feet, fence), time);
  }

  // ЗАПРЕЩЁННЫЙ ПРЕДМЕТ и БРОСОК
  #checkItems(items, time, alarm) {
    const holding = new Set();
    for (const item of items) {
      const c = center(item.box);
      const holder = this.#whoHolds(item, time);
      const animal = this.animals.find((a) => inside(c, expand(a.box, LIMITS.zoneMargin)));

      if (holder) {
        if (animal && !holder.staff && item.forbidden) holding.add(holder);
        this.held.set(item.label, { person: holder, time, at: c, near: !!animal });
        continue;
      }
      // Предмет уже не в руке. Кто держал его только что и долетел ли он до животного?
      const last = this.held.get(item.label);
      if (!last || !animal || last.near || time - last.time > LIMITS.throwWindow) continue;
      const flown = distance(minus(c, animalAt(animal, time)), minus(last.at, animalAt(animal, last.time)));
      if (flown > LIMITS.throwDistance * last.person.box.h) {
        alarm(last.person, 'throw');
        this.held.delete(item.label);
      }
    }
    for (const person of this.people) {
      if (person.seenAt === time && enoughHits(person, 'itemHits', holding.has(person), time)) alarm(person, 'item');
    }
  }

  #whoHolds(item, time) {
    const c = center(item.box);
    let best = null, bestDistance = Infinity;
    for (const p of this.people) {
      if (p.seenAt !== time) continue;
      const hands = p.hands.filter(Boolean);
      // Если кистей не видно, считаем, что предмет держит тот, в чьей рамке он находится.
      const d = hands.length ? Math.min(...hands.map((h) => distance(h, c))) : inside(c, p.box) ? 0 : Infinity;
      if (d < p.box.h * LIMITS.handReach && d < bestDistance) { best = p; bestDistance = d; }
    }
    return best;
  }
}

// Животное то же самое, если его рамка сместилась не больше чем на свой размер.
function sameAnimal(a, b) {
  return distance(center(a.box), center(b.box)) < Math.max(a.box.w, a.box.h);
}

// Где было животное в момент time.
function animalAt(animal, time) {
  let best = animal.path[0];
  for (const p of animal.path) if (Math.abs(p.time - time) < Math.abs(best.time - time)) best = p;
  return best;
}

// Один ошибочный кадр не должен включать сирену: ждём 3 подтверждения за секунду.
function enoughHits(person, key, hit, time) {
  if (hit) person[key].push(time);
  person[key] = person[key].filter((t) => time - t < 1000);
  return hit && person[key].length >= 3;
}
