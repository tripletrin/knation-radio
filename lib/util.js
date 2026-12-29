class ErrorValidacion extends Error {
  constructor(msg, status = 400) {
    super(msg);
    this.status = status;
  }
}

const SELLOS_PREFIJO = /^(hybe\s*labels|jyp\s*entertainment|smtown|yg\s*entertainment|starship|cube\s*entertainment|pledis|stone\s*music(\s*entertainment)?|1thek(\s*\(원더케이\))?|genie\s*music|kakao|mnet|kbs|sbs|mbc|kq\s*entertainment|rbw|wakeone|ist\s*entertainment|woollim|fantagio|bpm\s*entertainment|theblacklabel|bangtantv|fnc\s*ent(ertainment)?|a2o\s*world|official\s+[a-z0-9\s]+|onf\s*official)\s*[-–—|:]\s*/i;
const SELLOS_SOLO = /^(hybe\s*labels|jyp\s*entertainment|smtown|yg\s*entertainment|starship|cube\s*entertainment|pledis|stone\s*music|1thek|genie\s*music|kakao|mnet|kbs|sbs|mbc|kq\s*entertainment|rbw|wakeone|theblacklabel|bangtantv|fncent|a2o\s*world)$/i;

function normBusqueda(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Normaliza títulos largos/sucios de YouTube y archivos MP3 de K-Pop a un formato corto y limpio:
 *   "BTS (방탄소년단) '작은 것들을 위한 시 (Boy With Luv) (feat. Halsey)' Official MV" -> "BTS — Boy With Luv (feat. Halsey)"
 *   "NCT DREAM 엔시티 드림 'Boogie Woogie' MV" -> "NCT DREAM — Boogie Woogie"
 *   "JYP Entertainment - ITZY “Motto” M⧸V" -> "ITZY — Motto"
 */
function limpiarTituloKpop(tituloRaw, autorRaw = "") {
  let t = String(tituloRaw || "")
    .replace(/\.mp3$/i, "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\u29f8/g, "/") // M⧸V -> M/V
    .replace(/[\uff02\uff07]/g, '"') // comillas fullwidth ＂ ＇ -> "
    .replace(/\s+/g, " ")
    .trim();

  let autor = String(autorRaw || "")
    .replace(/\s*[-–—]\s*Topic$/i, "")
    .replace(/\s*Official$/i, "")
    .replace(/VEVO$/i, "")
    .trim();

  if (SELLOS_SOLO.test(autor)) autor = "";

  // Sacar prefijo de sello discográfico (ej. "HYBE LABELS - ", "JYP Entertainment - ", "BANGTANTV - ")
  t = t.replace(SELLOS_PREFIJO, "").trim();

  // Sacar etiquetas de video/MV/audio/calidad
  t = t
    .replace(/\[[^\]]*(official|m\/?v|video|audio|lyric|color\s*coded|hd|4k|performance|teaser|special\s*clip|choreography|visualizer)[^\]]*\]/gi, " ")
    .replace(/\([^)]*(official|m\/?v|video|audio|lyric|color\s*coded|hd|4k|performance|teaser|special\s*clip|choreography|visualizer)[^)]*\)/gi, " ")
    .replace(/\b(official\s*m\/?v|official\s*music\s*video|official\s*video|official\s*audio|music\s*video|lyric\s*video|performance\s*video|special\s*video|m\/v|mv)\b/gi, " ");

  // Sacar paréntesis que sean solo coreano/japonés/chino (ej. "(방탄소년단)", "(르세라핌)", "(엔싸인)")
  t = t.replace(/\(\s*[\u3000-\u30ff\u3130-\u318f\u4e00-\u9fff\uac00-\ud7af\s·•.,!?&+-]+\s*\)/g, " ");

  // Si hay texto coreano seguido de título en inglés entre paréntesis: "작은 것들을 위한 시 (Boy With Luv)" -> "Boy With Luv"
  t = t.replace(/[\u3130-\u318f\uac00-\ud7af][\u3130-\u318f\uac00-\ud7af\s·•.,!?]*\(\s*([A-Za-z0-9][^)]+)\s*\)/g, "$1");

  // Si hay texto latino junto con coreano redundante (ej. "NCT DREAM 엔시티 드림" o "CRAVITY 크래비티"), sacamos el coreano suelto
  if (/[A-Za-z]{2,}/.test(t)) {
    t = t.replace(/[\u3130-\u318f\uac00-\ud7af]+/g, " ");
  }

  // Normalizar comillas que envuelven el nombre de la canción: "BTS 'Dynamite'" o "ITZY “Motto”" -> "BTS — Dynamite"
  const mComillas = t.match(/^([^'‘’"“”「」『』]+?)\s*[-–—:]?\s*['‘’"“”「」『』]([^'‘’"“”「」『』]+)['‘’"“”「」『』]\s*(.*)$/);
  let artista = "";
  let cancion = "";
  if (mComillas && mComillas[1].trim().length >= 2 && mComillas[2].trim().length >= 1) {
    artista = mComillas[1].trim().replace(/[-–—:|]+$/, "").trim();
    const extra = mComillas[3].trim();
    cancion = extra ? `${mComillas[2].trim()} ${extra}` : mComillas[2].trim();
  } else {
    // Limpiar comillas sueltas y separar por " - " / " — "
    t = t.replace(/['‘’"“”「」『』]/g, " ").replace(/\s+/g, " ").trim();
    const partes = t.split(/\s+[-–—]\s+/);
    if (partes.length >= 2) {
      artista = partes[0].trim();
      cancion = partes.slice(1).join(" - ").trim();
    } else if (autor && !t.toLowerCase().includes(autor.toLowerCase())) {
      artista = autor;
      cancion = t;
    } else {
      artista = autor || "K-Nation Radio";
      cancion = t;
    }
  }

  // Limpiar duplicaciones tipo "BLACKPINK - BLACKPINK", "aespa - aespa", "nSSign - n.SSign"
  artista = artista.replace(/\s+/g, " ").replace(/^[-–—:|.\s]+|[-–—:|.\s]+$/g, "").trim();
  const partesArt = artista.split(/\s*[-–—]\s*/).map((s) => s.trim()).filter(Boolean);
  if (partesArt.length >= 2 && normBusqueda(partesArt[0]) === normBusqueda(partesArt[1])) {
    artista = partesArt[0];
  }
  cancion = cancion.replace(/\s+/g, " ").replace(/^[-–—:|.\s]+|[-–—:|.\s]+$/g, "").trim();

  if (artista && cancion) {
    const aNorm = normBusqueda(artista);
    const cNorm = normBusqueda(cancion);
    if (aNorm && cNorm.startsWith(aNorm + " ")) {
      cancion = cancion.slice(artista.length).replace(/^[\s\-–—:|.]+/, "").trim();
    }
  }

  // Si todavía no hay artista real (o coincide con sello), usar fallback
  if (!artista || SELLOS_SOLO.test(artista)) artista = autor || "K-Nation Radio";
  if (!cancion) cancion = t || "Tema K-Pop";

  const completo = (artista && artista !== "K-Nation Radio" && !cancion.toLowerCase().startsWith(artista.toLowerCase()))
    ? `${artista} — ${cancion}`
    : cancion;

  return {
    artista: artista.slice(0, 40),
    cancion: cancion.slice(0, 55),
    completo: completo.slice(0, 72)
  };
}

module.exports = { ErrorValidacion, limpiarTituloKpop, normBusqueda };
