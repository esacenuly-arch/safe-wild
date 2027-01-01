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
  attack: 'Нападение животного',
};

// Числа, которые команда может подбирать по результатам испытаний.
// Скорость и расстояние измеряем в «ростах человека»: так правило работает и вблизи, и вдали.
export const LIMITS = {
  strikeSpeed: 1.6,    // быстрее этого (ростов в секунду) рука считается бьющей
  strikeDistance: 0.2, // рука должна пройти хотя бы столько ростов
  kickSpeed: 3,        // нога при обычной ходьбе тоже быстрая, поэтому порог выше
  kickDistance: 0.35,
  swingSpeed: 1.1,     // замах из-за головы: скорость руки
  swingDistance: 0.35, // и её путь
  stickReach: 0.5,     // животное ближе этого к руке — удар палкой, дальше — бросок
  throwRange: 6,       // дальше этого до животного не докинуть
  attackSpeed: 1.3,    // животное несётся к человеку быстрее этого
  attackDistance: 0.6, // и пробежало хотя бы столько
  depthGap: 0.3,       // насколько ниже ног человека стоит животное, чтобы считать его гораздо ближе к камере
  touchTime: 700,      // рука лежит на животном столько миллисекунд — это касание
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

// Какая часть рамки b лежит внутри рамки a.
export function covered(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w <= 0 || h <= 0 ? 0 : (w * h) / (b.w * b.h);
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

  // seen: { people, animals, items, fence, pan }, time — миллисекунды. pan — насколько с начала сдвинулась камера, scene — номер плана в ролике.
  // Возвращает список НОВЫХ нарушений: [{ type, person }]
  update(seen, time) {
    this.pan = seen.pan ?? { x: 0, y: 0 };
    // В ролике сменился план: прошлые люди и звери остались там. Иначе покажется, что зверь мгновенно «подбежал» к человеку.
    if (seen.scene !== this.scene) { this.people = []; this.animals = []; this.held.clear(); }
    this.scene = seen.scene;
    this.#rememberAnimals(seen.animals, time);
    this.#rememberPeople(seen.people, time);
    const events = [];
    const alarm = (person, type) => {
      // Бросок и удар палкой — один и тот же замах, второй раз о нём не сообщаем.
      const sameSwing = ['throw', 'strike'].includes(type) && ['throw', 'strike'].includes(person.reason);
      const isNew = time >= person.alarmUntil || (person.reason !== type && !sameSwing);
      if (isNew || !sameSwing) person.reason = type;
      person.alarmUntil = time + LIMITS.alarmTime;
      if (isNew) events.push({ type, person });
    };

    for (const person of this.people) {
      if (person.seenAt !== time) continue;
      const act = this.#isStriking(person, time) ? 'strike' : this.#swing(person, time);
      if (act) alarm(person, act);
      person.touching = this.#isTouching(person, time);
      // Сотруднику по работе можно заходить к животным.
      if (seen.fence && !person.staff && this.#isIntruding(person, seen.fence, time)) alarm(person, 'intrusion');
    }
    for (const animal of this.animals) {
      if (animal.seenAt === time && this.people.some((p) => time - p.seenAt < 700 && this.#isAttacking(animal, p, time))) alarm(animal, 'attack');
    }
    this.#checkItems(seen.items, time, alarm);
    return events;
  }

  status(person, time) {
    if (time < person.alarmUntil) return 'violation';
    return person.staff ? 'staff' : 'visitor';
  }

  // Нажали на человека мышкой: меняем посетителя на сотрудника и обратно. Возвращает этого человека.
  toggleStaff(point) {
    const hit = this.people.filter((p) => inside(point, p.box)).sort((a, b) => a.box.w * a.box.h - b.box.w * b.box.h)[0];
    if (hit) hit.staff = hit.byHand = !hit.staff;
    return hit;
  }

  #rememberAnimals(found, time) {
    const old = this.animals, used = new Set();
    this.animals = found.map((a) => {
      // Ищем этого зверя среди прошлых: самого близкого и ещё не занятого.
      const near = (o) => distance(center(o.box), center(a.box));
      const before = old.filter((o) => !used.has(o) && near(o) < Math.max(o.box.w, o.box.h, a.box.w, a.box.h) * (1 + 3 * sinceMoved(o, time)))
        .sort((x, y) => near(x) - near(y))[0];
      if (before) used.add(before);
      const path = [...(before?.path ?? []), { time, h: a.box.h, pan: this.pan, ...center(a.box) }].filter((p) => time - p.time < 2000);
      return { ...a, seenAt: time, path, alarmUntil: before?.alarmUntil ?? 0, reason: before?.reason ?? null };
    });
    // Животное могли заслонить — помним его ещё немного.
    for (const o of old) {
      const replaced = used.has(o) || this.animals.some((a) => sameAnimal(a, o));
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
        best = { id: this.nextId++, vest: 0, staff: false, limbs: [], alarmUntil: 0, reason: null, itemHits: [], fenceHits: [], fallHits: [], track: [] };
        this.people.push(best);
      }
      free.delete(best);
      best.box = f.box;
      best.track = [...best.track, { time, w: f.box.w, h: f.box.h, pan: this.pan, ...center(f.box) }].filter((t) => time - t.time < 2000);
      best.hands = f.hands;
      best.feet = f.feet;
      best.seenAt = time;
      // Жилет проверяем по нескольким кадрам, чтобы рамка не мигала.
      best.vest = best.vest * 0.8 + (f.vest ? 0.2 : 0);
      if (best.byHand === undefined) {
        if (best.vest > 0.6) best.staff = true;
        if (best.vest < 0.3) best.staff = false;
      }
      // Туловище прыгнуло — ИИ перепутал людей в толпе. Прошлые движения рук уже не его.
      const last = best.limbs.at(-1);
      if (last?.torso && f.torso && time - last.time < 250 && distance(center(last.torso), center(f.torso)) > f.box.h * 0.25) best.limbs = [];
      best.outfit = f.outfit;
      best.torso = f.torso;
      best.limbs.push({ time, torso: f.torso, points: [f.hands[0], f.hands[1], f.feet[0], f.feet[1]] });
      best.limbs = best.limbs.filter((l) => time - l.time < 1200);
    }
    this.people = this.people.filter((p) => time - p.seenAt < LIMITS.memory);
  }

  // УДАР: рука резко выброшена В СТОРОНУ животного и попала в него.
  // Движение считаем относительно туловища. Человек просто идёт мимо — руки идут вместе с ним, и это не удар.
  #isStriking(person, time) {
    const now = person.limbs.at(-1);
    if (!now.torso) return false;
    for (const animal of this.animals) {
      if (isFarApart(person, animal)) continue;
      const target = expand(animal.box, 0.05), goal = center(animal.box);
      for (let i = 0; i < 4; i++) {
        const kick = i > 1, p = now.points[i];
        if (!p || !inside(p, target) || (!kick && !isReaching(p, now.torso, person.box.h))) continue;
        // Путь этой руки за последние 0,4 секунды.
        const path = person.limbs.filter((l) => time - l.time <= 400 && l.points[i] && l.torso && Math.abs(Math.log(l.torso.h / now.torso.h)) < 0.35)
          .map((l) => ({ time: l.time, ...minus(l.points[i], center(l.torso)) }));
        const end = path.at(-1);
        for (let k = 0; k < path.length - 2; k++) { // нужно минимум 3 точки: один скачок бывает ошибкой ИИ
          const start = path[k], dt = (time - start.time) / 1000, h = person.box.h;
          const move = distance(start, end) / h;
          if (dt < 0.06 || move < (kick ? LIMITS.kickDistance : LIMITS.strikeDistance)) continue;
          if (move / dt < (kick ? LIMITS.kickSpeed : LIMITS.strikeSpeed) / this.sensitivity) continue;
          const steps = path.slice(k + 1).map((q, j) => distance(q, path[k + j]) / h);
          const straight = steps.reduce((a, b) => a + b, 0) < move * 1.35; // не дрожит туда-сюда
          const smooth = Math.max(...steps) < move * 0.92;                 // не прыгнула за один кадр
          // Летит ли рука именно к животному?
          const toGoal = minus(goal, { x: start.x + center(now.torso).x, y: start.y + center(now.torso).y });
          const way = minus(end, start);
          const aimed = (toGoal.x * way.x + toGoal.y * way.y) / (Math.hypot(toGoal.x, toGoal.y) * Math.hypot(way.x, way.y) || 1) > 0.6;
          if (straight && smooth && aimed) return true;
        }
      }
    }
    return false;
  }

  // БРОСОК и УДАР ПАЛКОЙ: замах из-за головы в сторону животного. Камень мелкий, ИИ его не видит, поэтому смотрим на руку.
  // Возвращает 'throw', 'strike' или null.
  #swing(person, time) {
    const now = person.limbs.at(-1), { h } = person.box;
    if (!now.torso) return null;
    const body = center(now.torso);
    for (const animal of this.animals) {
      const side = Math.sign(center(animal.box).x - body.x); // с какой стороны животное: 1 справа, -1 слева
      if (Math.abs(center(animal.box).x - body.x) < h * 0.4 || isFarApart(person, animal)) continue;
      for (const i of [0, 1]) {
        if (!now.points[i]) continue;
        const gap = gapTo(now.points[i], animal.box) / h;
        if (gap > LIMITS.throwRange) continue;
        const path = person.limbs.filter((l) => time - l.time <= 550 && l.points[i] && l.torso && Math.abs(Math.log(l.torso.h / now.torso.h)) < 0.35)
          .map((l) => ({ time: l.time, ...minus(l.points[i], center(l.torso)) }));
        const end = path.at(-1);
        for (let k = 0; k < path.length - 2; k++) {
          const start = path[k], dt = (time - start.time) / 1000, move = distance(start, end) / h;
          if (dt < 0.1 || move < LIMITS.swingDistance || move / dt < LIMITS.swingSpeed / this.sensitivity) continue;
          const steps = path.slice(k + 1).map((q, j) => distance(q, path[k + j]) / h);
          if (steps.reduce((a, b) => a + b, 0) > move * 1.8 || Math.max(...steps) > move * 0.85) continue; // дрожит или прыгнула
          // Верх замаха: рука поднята к голове и отведена назад, а не к животному.
          const isTop = (q) => q.y < -now.torso.h * 0.4 && q.x * side < now.torso.w * 0.5;
          // Быстрый бросок попадает всего в 3 кадра: рука сзади, над головой, впереди. Тогда верх — второй кадр.
          const top = isTop(start) ? start : start.x * side < 0 && isTop(path[k + 1]) ? path[k + 1] : null;
          if (!top) continue;
          const forward = (end.x - top.x) * side > h * 0.3 && end.x * side > now.torso.w * 0.5 + h * 0.1;
          const down = end.y > top.y - h * 0.03;                           // летит вперёд и вниз, а не вверх
          if (forward && down) return gap < LIMITS.stickReach ? 'strike' : 'throw';
        }
      }
    }
    return null;
  }

  // НАПАДЕНИЕ ЖИВОТНОГО: зверь быстро налетел на человека, или человек упал рядом с ним.
  #isAttacking(animal, person, time) {
    const { box } = person;
    const standing = person.track.filter((t) => t.h > t.w * 1.6).at(-1);
    // Человек недавно стоял, а теперь лежит, и зверь прямо на нём.
    const down = !!standing && box.w > box.h * 1.3 && box.h < standing.h * 0.6;
    const close = covered(box, animal.box) > 0.3 || covered(animal.box, box) > 0.3;
    if (enoughHits(person, 'fallHits', down && close, time)) return true;

    const h = Math.max(box.h, standing?.h ?? 0);
    if (animal.box.h < h * 0.2 || gapBetween(animal.box, box) > h * 0.1) return false; // слишком мелкое или ещё далеко
    const fullBody = person.feet.some(Boolean) || box.h > box.w * 2.2;
    if (fullBody && Math.abs(animal.box.y + animal.box.h - box.y - box.h) > Math.max(h * 0.4, animal.box.h * 0.9)) return false; // пробежало ближе или дальше
    // ИИ ищет животных несколько раз в секунду, поэтому одинаковые точки пропускаем.
    const path = animal.path.filter((p, i, all) => time - p.time < 1600 && (!i || distance(p, all[i - 1]) > 0));
    const end = path.at(-1), me = center(box);
    for (let k = 0; k < path.length - 2; k++) {
      const start = path[k], then = person.track.find((t) => t.time >= start.time) ?? person.track.at(-1);
      // Был ли тогда на этом месте хоть кто-то? На бегу ИИ теряет человека и заводит заново, поэтому подойдёт любой.
      // Если никого не было, «человек» появился прямо на звере, и это ошибка ИИ, а не нападение.
      const wasHere = this.people.some((p) => p.track.some((t) => Math.abs(t.time - start.time) < 200 && distance(t, then) < h));
      if (!wasHere) continue;
      // Сдвиг камеры вычитаем: интересует, как двигались зверь и человек на самом деле.
      const shift = minus(this.pan, start.pan), moved = minus(minus(end, start), shift), mine = minus(minus(me, then), shift);
      const own = Math.hypot(moved.x, moved.y), other = Math.hypot(mine.x, mine.y);
      const closer = (distance(start, then) - distance(end, me)) / h; // насколько сблизились
      const steps = path.slice(k + 1).map((q, j) => distance(q, path[k + j]));
      const sizes = path.slice(k).map((q) => q.h);
      const jumped = Math.max(...steps) > Math.hypot(end.x - start.x, end.y - start.y) * 0.75 || Math.max(...sizes) > Math.min(...sizes) * 2; // ИИ спутал двух животных
      if (closer > LIMITS.attackDistance && closer / ((time - start.time) / 1000) > LIMITS.attackSpeed / this.sensitivity && own > other * 2 && own > h * LIMITS.attackDistance && !jumped) return true;
    }
    return false;
  }

  // КАСАНИЕ: вытянутая рука спокойно лежит на животном. Это не нарушение, сирены нет.
  #isTouching(person, time) {
    const recent = person.limbs.filter((l) => time - l.time <= LIMITS.touchTime);
    if (person.limbs[0].time > time - LIMITS.touchTime || recent.length < 4) return false;
    return this.animals.some((a) => !isFarApart(person, a) && [0, 1].some((i) =>
      recent.filter((l) => l.torso && l.points[i] && inside(l.points[i], a.box) && isReaching(l.points[i], l.torso, person.box.h)).length >= recent.length * 0.8));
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

// РАССТОЯНИЕ: на экране рамки пересекаются, но животное стоит гораздо ближе к камере, чем человек.
// Кто ближе, у того ноги ниже на экране. Проверяем, только когда человек виден в полный рост.
function isFarApart(person, animal) {
  const { box } = person;
  if (!person.feet.some(Boolean) && box.h < box.w * 2.2) return false;
  return animal.box.y + animal.box.h - (box.y + box.h) > box.h * LIMITS.depthGap;
}

// Расстояние от точки до рамки. Внутри рамки это 0.
function gapTo(p, b) {
  return Math.hypot(Math.max(b.x - p.x, 0, p.x - b.x - b.w), Math.max(b.y - p.y, 0, p.y - b.y - b.h));
}

// Расстояние между двумя рамками. Если они касаются, это 0.
export function gapBetween(a, b) {
  return Math.hypot(Math.max(b.x - a.x - a.w, 0, a.x - b.x - b.w), Math.max(b.y - a.y - a.h, 0, a.y - b.y - b.h));
}

// Рука вытянута в сторону, поднята или опущена к животному, а не висит вдоль тела и не за спиной.
function isReaching(hand, torso, height) {
  const side = Math.max(torso.x - hand.x, hand.x - (torso.x + torso.w));
  return side > height * 0.1 || hand.y > torso.y + torso.h + height * 0.15 || hand.y < torso.y;
}

// Животное то же самое, если его рамка сместилась не больше чем на свой размер.
function sameAnimal(a, b) {
  return distance(center(a.box), center(b.box)) < Math.max(a.box.w, a.box.h);
}

// Сколько секунд (не больше половины) рамка зверя стоит на месте. На слабом компьютере ИИ ищет редко,
// и бегущий зверь между двумя проверками успевает уйти далеко.
function sinceMoved(animal, time) {
  const last = animal.path.at(-1), first = animal.path.find((p, i, all) => all.slice(i).every((q) => q.x === last.x && q.y === last.y));
  return Math.min(0.5, (time - first.time) / 1000);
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
