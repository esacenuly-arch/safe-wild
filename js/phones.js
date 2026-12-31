// ТЕЛЕФОНЫ ПО QR. Телефон и компьютер находят друг друга через бесплатный сервис PeerJS,
// а само видео идёт напрямую между ними (WebRTC).
export const MAX_PHONES = 2;

// randomUUID есть только на https, поэтому собираем случайное имя сами.
const newId = () => 'safewild-' + Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

export function openPhoneLine({ onReady, onProblem, onVideo, onLeave }) {
  // Имя линии запоминаем до закрытия вкладки: после обновления страницы телефоны вернутся сами.
  let id = sessionStorage.getItem('line') ?? newId(), busy = 0;
  sessionStorage.setItem('line', id);
  const slots = Array(MAX_PHONES).fill(null); // { key, conn, call }
  let peer, retry;

  const drop = (n, conn) => {
    const s = slots[n];
    if (!s || s.conn !== conn) return; // это место уже занял тот же телефон заново
    slots[n] = null;
    s.call?.close();
    onLeave(n);
  };

  const start = () => {
    clearTimeout(retry);
    peer = new Peer(id);
    peer.on('open', () => onReady(new URL('phone.html#' + id, location.href).href));
    peer.on('disconnected', () => { if (!peer.destroyed) setTimeout(() => { if (!peer.destroyed && peer.disconnected) peer.reconnect(); }, 2000); });
    peer.on('error', (e) => {
      // Линия занята: либо страницу только что обновили, либо открыта копия вкладки. Копии нужна своя линия.
      if (e.type === 'unavailable-id' && ++busy > 2) { id = newId(); sessionStorage.setItem('line', id); busy = 0; }
      if (['unavailable-id', 'network', 'server-error', 'socket-error', 'socket-closed'].includes(e.type)) {
        onProblem('Нет связи с сервисом подключения. Проверьте интернет, пробуем снова.');
        peer.destroy();
        clearTimeout(retry);
        retry = setTimeout(start, 4000);
      }
    });
    peer.on('connection', (conn) => conn.on('open', () => {
      const key = conn.metadata?.key;
      let n = slots.findIndex((s) => s && s.key === key);
      if (n < 0) n = slots.indexOf(null);
      if (n < 0) { conn.send({ type: 'full' }); return; }
      const old = slots[n];
      slots[n] = { key, conn, call: null };
      old?.conn.close();
      conn.send({ type: 'ok', name: `Телефон ${n + 1}` });
      conn.on('close', () => drop(n, conn));
      // Если телефон просто пропал из сети, событие close не придёт. Следим сами.
      let lost = 0;
      const watch = setInterval(() => {
        if (slots[n]?.conn !== conn) return clearInterval(watch);
        const state = conn.peerConnection?.iceConnectionState;
        lost = ['disconnected', 'failed', 'closed'].includes(state) ? lost + 1 : 0;
        if (lost >= 6) { clearInterval(watch); drop(n, conn); }
      }, 1000);
    }));
    peer.on('call', (call) => {
      const n = slots.findIndex((s) => s && s.key === call.metadata?.key);
      if (n < 0) return call.close();
      slots[n].call = call;
      call.on('stream', (stream) => onVideo(n, `Телефон ${n + 1}`, stream));
      call.answer();
    });
  };
  start();
  return {
    alarm: (n, text) => slots[n]?.conn.send({ type: 'alarm', text }),
    // Отключить телефон кнопкой «Убрать» и освободить место.
    kick(n) {
      const s = slots[n];
      if (!s) return;
      s.conn.send({ type: 'bye' });
      setTimeout(() => s.conn.close(), 500);
      drop(n, s.conn);
    },
  };
}
