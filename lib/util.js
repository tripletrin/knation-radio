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

function decodificarHeaderSeguro(raw, fallback = "") {
  const s = String(raw ?? "").trim();
  if (!s) return fallback;
  try {
    return decodeURIComponent(s);
  } catch {
    throw new ErrorValidacion("Cabecera con codificación inválida.", 400);
  }
}

const BITRATES_V1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const BITRATES_V2_L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const SAMPLERATES_MPEG = {
  3: [44100, 48000, 32000], // MPEG-1
  2: [22050, 24000, 16000], // MPEG-2
  0: [11025, 12000, 8000]   // MPEG-2.5
};

function leerFrameMp3Generico(buf, pos) {
  if (pos + 4 > buf.length) return null;
  if (buf[pos] !== 0xff || (buf[pos + 1] & 0xe0) !== 0xe0) return null;
  const versionBits = (buf[pos + 1] >> 3) & 0x03;
  const layerBits = (buf[pos + 1] >> 1) & 0x03;
  const bitrateIdx = (buf[pos + 2] >> 4) & 0x0f;
  const srIdx = (buf[pos + 2] >> 2) & 0x03;
  const padding = (buf[pos + 2] >> 1) & 0x01;
  if (versionBits === 1 || layerBits !== 1 || bitrateIdx === 0 || bitrateIdx === 15 || srIdx === 3) {
    return null;
  }
  const srs = SAMPLERATES_MPEG[versionBits];
  if (!srs) return null;
  const sampleRate = srs[srIdx];
  const kbps = versionBits === 3 ? BITRATES_V1_L3[bitrateIdx] : BITRATES_V2_L3[bitrateIdx];
  if (!kbps || !sampleRate) return null;
  const coef = versionBits === 3 ? 144 : 72;
  const length = Math.floor((coef * kbps * 1000) / sampleRate) + padding;
  if (length < 24 || pos + length > buf.length) return null;
  return { versionBits, sampleRate, length };
}

/**
 * Verifica que un Buffer contenga audio MPEG Layer III real (con o sin etiqueta ID3v2 inicial),
 * exigiendo al menos 3 frames MP3 consecutivos con sincronismo, versión y sample rate consistentes.
 */
function esBufferMp3Valido(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4096) return false;
  let offset = 0;
  // Saltar cabecera ID3v2 si existe
  if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) {
    if (buf.length < 14 || buf[3] === 0xff || buf[4] === 0xff) return false;
    if ((buf[6] & 0x80) || (buf[7] & 0x80) || (buf[8] & 0x80) || (buf[9] & 0x80)) return false;
    const tagSize = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f);
    const footer = (buf[5] & 0x10) ? 10 : 0;
    offset = 10 + tagSize + footer;
    if (offset + 128 > buf.length) return false;
  }

  const limiteBusqueda = Math.min(buf.length - 12, offset + 8192);
  for (let p = offset; p <= limiteBusqueda; p++) {
    const f1 = leerFrameMp3Generico(buf, p);
    if (!f1) continue;
    const f2 = leerFrameMp3Generico(buf, p + f1.length);
    if (!f2 || f2.versionBits !== f1.versionBits || f2.sampleRate !== f1.sampleRate) continue;
    const f3 = leerFrameMp3Generico(buf, p + f1.length + f2.length);
    if (!f3 || f3.versionBits !== f1.versionBits || f3.sampleRate !== f1.sampleRate) continue;
    return true;
  }
  return false;
}

module.exports = {
  ErrorValidacion,
  limpiarTituloKpop,
  normBusqueda,
  decodificarHeaderSeguro,
  esBufferMp3Valido
};
