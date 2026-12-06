// "Izlemeye devam et" icin kaldigi saniyeyi localStorage'da tutar.
// Ayni "continue_watching" listesini kullanir; her kayda { progress: { time, duration } } eklenir.

const STORAGE_KEY = "continue_watching";

function read() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function write(items) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {}
}

function sameEpisode(item, season, episode) {
  return (item.season || null) === (season || null) && (item.episode || null) === (episode || null);
}

/** Bu film/bolum icin kayitli ilerleme ({ time, duration }) ya da null. */
export function getProgress(id, type, season, episode) {
  const item = read().find((i) => i.id === id && i.type === type);
  if (!item || !item.progress || !sameEpisode(item, season, episode)) return null;
  return item.progress;
}

/** Var olan kaydin ilerlemesini gunceller (kayit, watch sayfasi detay yuklenince olusturulur). */
export function saveProgress(id, type, season, episode, time, duration) {
  const items = read();
  const item = items.find((i) => i.id === id && i.type === type);
  if (!item || !sameEpisode(item, season, episode)) return;
  item.progress = { time: Math.floor(time), duration: Math.floor(duration || 0) };
  item.timestamp = Date.now();
  write(items);
}

/** Film bitti: listeden cikar. Dizi bolumu bitti: ilerlemeyi sifirla. */
export function markFinished(id, type) {
  const items = read();
  if (type === "movie") {
    write(items.filter((i) => !(i.id === id && i.type === type)));
  } else {
    const item = items.find((i) => i.id === id && i.type === type);
    if (item) {
      delete item.progress;
      write(items);
    }
  }
}

/** Kaydedilecek kadar izlenmis mi / sona yakin mi? */
export function isResumable(progress) {
  if (!progress || !(progress.time > 30)) return false;
  if (progress.duration > 0 && progress.time > progress.duration - 60) return false;
  return true;
}

export { STORAGE_KEY, read as readContinueWatching, sameEpisode };
