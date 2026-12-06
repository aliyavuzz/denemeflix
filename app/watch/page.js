"use client";

import { useSearchParams, useRouter } from "next/navigation";
import { useState, useEffect, useRef, useCallback, Suspense } from "react";
import Image from "next/image";
import {
  STORAGE_KEY,
  readContinueWatching,
  sameEpisode,
  getProgress,
  saveProgress,
  markFinished,
  isResumable,
} from "../lib/watchProgress";

const EMBED_BASE = "https://embedmaster.link";
const TMDB_IMG = "https://image.tmdb.org/t/p/w300";

function Player() {
  const searchParams = useSearchParams();
  const router = useRouter();

  const tmdbId = searchParams.get("id");
  const mediaType = searchParams.get("type") || "movie";
  const season = searchParams.get("season") || (mediaType === "tv" ? "1" : null);
  const episode = searchParams.get("episode") || (mediaType === "tv" ? "1" : null);

  const [detail, setDetail] = useState(null);
  const [episodes, setEpisodes] = useState([]);
  const [selectedSeason, setSelectedSeason] = useState(Number(season) || 1);
  const [showEpisodes, setShowEpisodes] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const playerRef = useRef(null);

  // ?debug=1: player mesajlarini ekranda goster (DevTools acilinca player google'a yonlendiriyor)
  const debug = searchParams.get("debug") === "1";
  const [debugEvents, setDebugEvents] = useState([]);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!debug) return;
    const t = setInterval(() => setDebugEvents([...(window.__playerEvents || [])]), 1000);
    return () => clearInterval(t);
  }, [debug]);
  const copyDebug = () => {
    const text = JSON.stringify(window.__playerEvents || [], null, 1);
    navigator.clipboard?.writeText(text).then(
      () => { setCopied(true); setTimeout(() => setCopied(false), 2000); },
      () => window.prompt("Kopyala:", text)
    );
  };

  // Toggle native browser fullscreen on the player container
  const toggleFullscreen = useCallback(() => {
    if (!playerRef.current) return;
    if (!document.fullscreenElement) {
      playerRef.current.requestFullscreen().catch(() => {});
    } else {
      document.exitFullscreen().catch(() => {});
    }
  }, []);

  // Sync fullscreen state
  useEffect(() => {
    const handler = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", handler);
    return () => document.removeEventListener("fullscreenchange", handler);
  }, []);

  // Fetch detail for title / season info
  useEffect(() => {
    if (!tmdbId) return;
    fetch(`/api/detail?id=${tmdbId}&type=${mediaType}`)
      .then((r) => r.json())
      .then(setDetail)
      .catch(() => {});
  }, [tmdbId, mediaType]);

  // Fetch episodes when season changes (TV only)
  useEffect(() => {
    if (mediaType !== "tv" || !tmdbId) return;
    fetch(`/api/detail?id=${tmdbId}&type=tv&season=${selectedSeason}`)
      .then((r) => r.json())
      .then((data) => setEpisodes(data.episodes || []))
      .catch(() => setEpisodes([]));
  }, [tmdbId, mediaType, selectedSeason]);

  // Save to Continue Watching localStorage
  useEffect(() => {
    if (!tmdbId || !detail) return;
    try {
      const current = readContinueWatching();
      const existing = current.find(
        (item) => item.id === Number(tmdbId) && item.type === mediaType
      );
      const filtered = current.filter((item) => item !== existing);
      const payload = {
        id: Number(tmdbId),
        type: mediaType,
        title: detail.title || detail.name || "",
        poster_path: detail.poster_path || "",
        backdrop_path: detail.backdrop_path || "",
        timestamp: Date.now(),
      };
      if (mediaType === "tv") {
        payload.season = Number(season) || 1;
        payload.episode = Number(episode) || 1;
      }
      // Ayni film/bolumse kaldigi saniyeyi koru
      if (existing?.progress && sameEpisode(existing, payload.season, payload.episode)) {
        payload.progress = existing.progress;
      }
      const updated = [payload, ...filtered].slice(0, 20);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
    } catch {}
  }, [tmdbId, mediaType, detail, season, episode]);

  // Kaldigi yerden devam: player'in postMessage olaylarini dinle
  const iframeRef = useRef(null);
  useEffect(() => {
    if (!tmdbId) return;
    const id = Number(tmdbId);
    const s = mediaType === "tv" ? Number(season) || 1 : undefined;
    const e = mediaType === "tv" ? Number(episode) || 1 : undefined;

    const saved = getProgress(id, mediaType, s, e);
    let resumeAt = isResumable(saved) ? saved.time : null;
    let time = 0;
    let duration = 0; // player bildirmeden asil video sayma (reklam ilerlemeyi ezmesin)
    let lastSave = 0;
    let resumeTries = 0;
    let lastSeek = 0;
    let finished = false;
    const seen = new Set();

    const num = (v, ...keys) => {
      if (typeof v === "number") return v;
      if (typeof v === "string") return parseFloat(v);
      if (v && typeof v === "object") {
        for (const k of keys) if (v[k] != null) return parseFloat(v[k]);
      }
      return NaN;
    };

    const send = (command, value) => {
      iframeRef.current?.contentWindow?.postMessage(
        { source: "embedmaster_player_command", command, value },
        "*"
      );
    };

    const persist = () => {
      if (!finished && time > 0 && duration >= 300) saveProgress(id, mediaType, s, e, time, duration);
    };

    // Reklam/trailer gibi kisa videolari asil icerik sanmamak icin
    const MIN_DURATION = 300;
    const isMain = () => duration >= MIN_DURATION;

    const finish = () => {
      if (finished || duration < 600) return;
      finished = true;
      markFinished(id, mediaType);
    };

    let logged = 0;
    window.__playerEvents = [];

    const onMessage = (ev) => {
      if (ev.origin === window.location.origin) return;
      let d = ev.data;
      if (typeof d === "string") {
        try { d = JSON.parse(d); } catch { /* duz metin */ }
      }
      // Teshis icin: ilk 40 mesaji oldugu gibi logla, hepsini window.__playerEvents'te tut
      if (window.__playerEvents.length < 300) window.__playerEvents.push({ origin: ev.origin, data: d });
      if (logged < 40) {
        logged++;
        console.log("[player]", ev.origin, typeof d === "object" ? JSON.stringify(d) : d);
      }
      if (!d || typeof d !== "object" || !d.event) return;
      if (d.source && d.source !== "embedmaster_player") return;

      if (d.event === "duration") {
        const v = num(d.info, "duration");
        if (v > 0) duration = v;
        return;
      }
      if (d.event === "time" || d.event === "timeupdate") {
        const t = num(d.info, "time", "currentTime", "position");
        // info duz sayiysa sadece zamandir; sure ancak nesne icinde gelirse oradan okunur
        const dur = typeof d.info === "object" ? num(d.info, "duration") : NaN;
        if (dur > 0) duration = dur;
        if (!(t >= 0) || !isMain()) return;
        // Kaldigi yere sar. Player ilk "time" (0.1) sonrasi kendisi seek 0.1 yapip
        // bizim komutu eziyor; bu yuzden video gercekten ilerleyince (t >= 1) gonder,
        // tutmadiysa 3 sn arayla en fazla 3 kez tekrar dene.
        if (resumeAt != null) {
          if (t >= resumeAt - 10) {
            resumeAt = null; // ulasildi
          } else {
            if (t >= 1 && resumeTries < 3 && Date.now() - lastSeek > 3000) {
              resumeTries++;
              lastSeek = Date.now();
              send("seek", resumeAt);
            }
            if (resumeTries >= 3 && Date.now() - lastSeek > 3000) resumeAt = null; // vazgec
            return; // sarma bitene kadar ilerlemeyi kaydetme (kayitli yeri ezmesin)
          }
        }
        time = t;
        if (duration > 0 && t / duration > 0.95) return finish();
        if (Date.now() - lastSave > 5000) {
          lastSave = Date.now();
          persist();
        }
        return;
      }
      if (d.event === "pause") return persist();
      if (d.event === "end" || d.event === "ended" || d.event === "finish") finish();
    };

    window.addEventListener("message", onMessage);
    window.addEventListener("pagehide", persist);
    return () => {
      persist();
      window.removeEventListener("message", onMessage);
      window.removeEventListener("pagehide", persist);
    };
  }, [tmdbId, mediaType, season, episode]);

  if (!tmdbId) {
    return (
      <div className="player-page">
        <p className="player-error">Film/dizi ID bulunamadi.</p>
        <button className="back-btn" onClick={() => router.push("/")}>
          Ana Sayfaya Don
        </button>
      </div>
    );
  }

  // Build embed URL
  let embedUrl;
  if (mediaType === "tv") {
    const s = season || "1";
    const e = episode || "1";
    embedUrl = `${EMBED_BASE}/tv/${tmdbId}/${s}/${e}`;
  } else {
    embedUrl = `${EMBED_BASE}/movie/${tmdbId}`;
  }

  const title = detail?.title || detail?.name || "";
  const totalSeasons = detail?.number_of_seasons || 1;
  const currentEp = Number(episode) || 1;

  const navigateEpisode = (s, e) => {
    router.replace(`/watch?id=${tmdbId}&type=tv&season=${s}&episode=${e}`);
  };

  return (
    <div className="player-page">
      {debug && (
        <div
          style={{
            position: "fixed", left: 8, bottom: 8, zIndex: 9999, width: 420, maxWidth: "calc(100vw - 16px)",
            maxHeight: "40vh", overflow: "auto", background: "rgba(0,0,0,0.85)", color: "#0f0",
            font: "11px/1.4 monospace", padding: 8, borderRadius: 6, border: "1px solid #333",
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4, color: "#fff" }}>
            <span>player mesajlari: {debugEvents.length}</span>
            <button onClick={copyDebug} style={{ cursor: "pointer" }}>
              {copied ? "Kopyalandi" : "Hepsini kopyala"}
            </button>
          </div>
          {debugEvents.length === 0 && <div style={{ color: "#aaa" }}>Henuz mesaj yok. Videoyu baslat.</div>}
          {debugEvents.slice(-30).map((m, i) => (
            <div key={i} style={{ wordBreak: "break-all" }}>
              {typeof m.data === "object" ? JSON.stringify(m.data) : String(m.data)}
            </div>
          ))}
        </div>
      )}
      {/* Top bar */}
      <div className="player-topbar">
        <button className="back-btn" onClick={() => router.push("/")}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <line x1="19" y1="12" x2="5" y2="12" /><polyline points="12 19 5 12 12 5" />
          </svg>
          Ana Sayfa
        </button>
        {title && <span className="player-title">{title}</span>}
        {mediaType === "tv" && (
          <button
            className="episodes-toggle-btn"
            onClick={() => setShowEpisodes(!showEpisodes)}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/>
              <rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/>
            </svg>
            Bolumler
          </button>
        )}
      </div>

      <div className="player-body">
        {/* Player */}
        <div
          ref={playerRef}
          className={`player-container ${showEpisodes && mediaType === "tv" ? "player-container--with-sidebar" : ""}`}
        >
          <iframe
            ref={iframeRef}
            src={embedUrl}
            className="player-iframe"
            allowFullScreen
            allow="autoplay *; fullscreen *; picture-in-picture *; encrypted-media *"
          />
          <button
            className="fullscreen-btn"
            onClick={toggleFullscreen}
            title={isFullscreen ? "Tam ekrandan cik" : "Tam ekran"}
          >
            {isFullscreen ? (
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="4 14 8 14 8 18" />
                <polyline points="20 10 16 10 16 6" />
                <line x1="14" y1="10" x2="21" y2="3" />
                <line x1="3" y1="21" x2="10" y2="14" />
              </svg>
            ) : (
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="15 3 21 3 21 9" />
                <polyline points="9 21 3 21 3 15" />
                <line x1="21" y1="3" x2="14" y2="10" />
                <line x1="3" y1="21" x2="10" y2="14" />
              </svg>
            )}
          </button>
        </div>

        {/* Episode sidebar for TV */}
        {mediaType === "tv" && showEpisodes && (
          <div className="episode-sidebar">
            <div className="episode-sidebar__header">
              <h3>Bolumler</h3>
              <select
                className="season-select"
                value={selectedSeason}
                onChange={(e) => setSelectedSeason(Number(e.target.value))}
              >
                {Array.from({ length: totalSeasons }, (_, i) => (
                  <option key={i + 1} value={i + 1}>Sezon {i + 1}</option>
                ))}
              </select>
            </div>
            <div className="episode-sidebar__list">
              {episodes.map((ep) => (
                <button
                  key={ep.episode_number}
                  className={`episode-sidebar__item ${selectedSeason === (Number(season) || 1) && ep.episode_number === currentEp ? "episode-sidebar__item--active" : ""}`}
                  onClick={() => navigateEpisode(selectedSeason, ep.episode_number)}
                >
                  <div className="episode-sidebar__thumb">
                    {ep.still_path ? (
                      <Image
                        src={`${TMDB_IMG}${ep.still_path}`}
                        alt={ep.name || ""}
                        width={160}
                        height={90}
                        style={{ objectFit: "cover", borderRadius: 4 }}
                      />
                    ) : (
                      <div className="episode-sidebar__thumb-placeholder">
                        <span>{ep.episode_number}</span>
                      </div>
                    )}
                  </div>
                  <div className="episode-sidebar__info">
                    <span className="episode-sidebar__ep-num">B{ep.episode_number}</span>
                    <span className="episode-sidebar__ep-title">{ep.name || `Bolum ${ep.episode_number}`}</span>
                    {ep.overview && (
                      <p className="episode-sidebar__ep-overview">{ep.overview}</p>
                    )}
                  </div>
                </button>
              ))}
              {episodes.length === 0 && (
                <p className="episode-sidebar__empty">Bolum bilgisi bulunamadi.</p>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default function WatchPage() {
  return (
    <Suspense fallback={<div className="player-loading">Oynatici yukleniyor...</div>}>
      <Player />
    </Suspense>
  );
}
