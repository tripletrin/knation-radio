/**
 * Reportes de audiencia y planilla musical (SADAIC) para K-Nation Radio.
 * Persiste en DATA_DIR/radio-reportes/:
 *  - audiencia.json             -> métricas horarias (pico, promedio, conexiones, únicos estimados, minutos)
 *  - canciones-YYYY-MM.jsonl    -> historial cronológico de canciones emitidas (excluye locuciones y silencios)
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const cfg = require("./config");
const store = require("./radio-store");

const DIR_REPORTES = path.join(cfg.DATA_DIR, "radio-reportes");
const RUTA_AUDIENCIA = path.join(DIR_REPORTES, "audiencia.json");
const RETENCION_DIAS_AUDIENCIA = 180;
const SALT_PRIVACIDAD = crypto.randomBytes(16).toString("hex");

try { fs.mkdirSync(DIR_REPORTES, { recursive: true }); } catch { /* ok */ }

let audienciaCache = null;
let audienciaSucia = false;
let oyentesActuales = 0;

// Sets en RAM para conteo de oyentes únicos estimados sin guardar IPs en disco
const unicosPorHora = new Map(); // "YYYY-MM-DD HH" -> Set<hash>
const unicosPorDia = new Map();  // "YYYY-MM-DD" -> Set<hash>

// Pista actualmente en curso (se guarda al finalizar/cambiar con su duración real)
let pistaActiva = null;

function cargarAudiencia() {
  if (audienciaCache) return audienciaCache;
  const raw = store.leerJson(RUTA_AUDIENCIA, null);
  audienciaCache = {
    horas: raw && typeof raw.horas === "object" && raw.horas ? raw.horas : {},
    diasUnicos: raw && typeof raw.diasUnicos === "object" && raw.diasUnicos ? raw.diasUnicos : {}
  };
  return audienciaCache;
}

function podarAudienciaVieja(aud) {
  const corte = desplazarFechaAr(store.fechaArgentina().fecha, -RETENCION_DIAS_AUDIENCIA);
  for (const k of Object.keys(aud.horas)) {
    const fecha = k.slice(0, 10);
    if (fecha < corte) delete aud.horas[k];
  }
  for (const f of Object.keys(aud.diasUnicos)) {
    if (f < corte) delete aud.diasUnicos[f];
  }
}

function guardarAudienciaSiSucia() {
  if (!audienciaSucia || !audienciaCache) return;
  try {
    podarAudienciaVieja(audienciaCache);
    store.escribirJsonAtomico(RUTA_AUDIENCIA, audienciaCache);
    audienciaSucia = false;
  } catch { /* no bloquear la radio */ }
}

function obtenerBucketHora(fechaAr, horaNum) {
  const aud = cargarAudiencia();
  const hh = String(horaNum).padStart(2, "0");
  const clave = `${fechaAr} ${hh}`;
  if (!aud.horas[clave]) {
    aud.horas[clave] = {
      fecha: fechaAr,
      hora: horaNum,
      pico: 0,
      sumaMuestras: 0,
      muestras: 0,
      conexiones: 0,
      unicos: 0,
      minutosEscucha: 0
    };
  }
  return { clave, bucket: aud.horas[clave], aud };
}

function hashIpDiario(fechaAr, ip) {
  return crypto
    .createHash("sha256")
    .update(`${fechaAr}|${SALT_PRIVACIDAD}|${String(ip || "anon")}`)
    .digest("hex")
    .slice(0, 12);
}

function registrarConexionOyente({ ip = "anon", actuales = 0 } = {}) {
  const f = store.fechaArgentina();
  oyentesActuales = Math.max(0, Number(actuales) || 0);
  const { clave, bucket, aud } = obtenerBucketHora(f.fecha, f.hora);
  bucket.conexiones += 1;
  if (oyentesActuales > bucket.pico) bucket.pico = oyentesActuales;

  const h = hashIpDiario(f.fecha, ip);
  let setH = unicosPorHora.get(clave);
  if (!setH) {
    if (unicosPorHora.size > 48) unicosPorHora.clear();
    setH = new Set();
    unicosPorHora.set(clave, setH);
  }
  if (!setH.has(h)) {
    setH.add(h);
    bucket.unicos = Math.max(bucket.unicos || 0, setH.size);
  }

  let setD = unicosPorDia.get(f.fecha);
  if (!setD) {
    if (unicosPorDia.size > 7) unicosPorDia.clear();
    setD = new Set();
    unicosPorDia.set(f.fecha, setD);
  }
  if (!setD.has(h)) {
    setD.add(h);
    aud.diasUnicos[f.fecha] = Math.max(aud.diasUnicos[f.fecha] || 0, setD.size);
  }
  audienciaSucia = true;
}

function registrarDesconexionOyente({ actuales = 0 } = {}) {
  oyentesActuales = Math.max(0, Number(actuales) || 0);
}

function tomarMuestraMinuto(actualesOverride) {
  const n = actualesOverride !== undefined ? Math.max(0, Number(actualesOverride) || 0) : oyentesActuales;
  oyentesActuales = n;
  const f = store.fechaArgentina();
  const { bucket } = obtenerBucketHora(f.fecha, f.hora);
  bucket.muestras += 1;
  bucket.sumaMuestras += n;
  if (n > bucket.pico) bucket.pico = n;
  bucket.minutosEscucha += n;
  audienciaSucia = true;
}

// Muestreo automático cada 60 segundos + persistencia cada 2 minutos
let contadorFlush = 0;
const timerMuestreo = setInterval(() => {
  tomarMuestraMinuto();
  contadorFlush++;
  if (contadorFlush >= 2) {
    contadorFlush = 0;
    guardarAudienciaSiSucia();
  }
}, 60_000);
if (timerMuestreo.unref) timerMuestreo.unref();

// ── Registro de canciones (SADAIC) ──
function rutaMensualCanciones(mesYm) {
  if (!/^\d{4}-\d{2}$/.test(String(mesYm || ""))) return "";
  return path.join(DIR_REPORTES, `canciones-${mesYm}.jsonl`);
}

function esPistaMusicalReportable(pista) {
  if (!pista || !pista.titulo) return false;
  const origen = String(pista.origen || "");
  if (origen === "locucion" || origen === "esperando") return false;
  if (/esperando temas/i.test(pista.titulo)) return false;
  return true;
}

function persistirPistaCerrada(entrada, finTs = Date.now()) {
  if (!entrada || !esPistaMusicalReportable(entrada)) return null;
  const duracionSeg = Math.max(1, Math.round((finTs - entrada.inicioTs) / 1000));
  if (duracionSeg < 3 && entrada.origen !== "live") return null;
  const finAr = store.fechaArgentina(new Date(finTs));
  const registro = {
    id: entrada.id,
    fecha: entrada.fecha,
    horaInicio: entrada.horaInicio,
    horaFin: finAr.textoHoraSeg,
    inicioTs: entrada.inicioTs,
    finTs,
    duracionSeg,
    artista: entrada.artista || "K-Nation Radio",
    cancion: entrada.cancion || entrada.titulo,
    titulo: entrada.titulo,
    programa: entrada.programa || "K-Nation Radio 24/7",
    origen: entrada.origen || "respaldo",
    fuente: entrada.fuente || "",
    youtubeId: entrada.youtubeId || "",
    oyentes: entrada.oyentes || 0
  };
  const ruta = rutaMensualCanciones(entrada.mes);
  if (ruta) {
    try {
      fs.mkdirSync(DIR_REPORTES, { recursive: true });
      fs.appendFileSync(ruta, JSON.stringify(registro) + "\n", "utf8");
    } catch { /* no bloquear la radio */ }
  }
  return registro;
}

function registrarInicioPista(pista, oyentesEnVivo = 0) {
  const ahora = Date.now();
  if (pistaActiva) {
    persistirPistaCerrada(pistaActiva, ahora);
    pistaActiva = null;
  }
  if (!esPistaMusicalReportable(pista)) return;
  const ini = Number(pista.inicioTs) > 0 ? Number(pista.inicioTs) : ahora;
  const f = store.fechaArgentina(new Date(ini));
  pistaActiva = {
    id: store.uuid(),
    fecha: f.fecha,
    mes: f.mes,
    horaInicio: f.textoHoraSeg,
    inicioTs: ini,
    artista: String(pista.artista || "K-Nation Radio").trim().slice(0, 120),
    cancion: String(pista.cancion || pista.titulo || "").trim().slice(0, 140),
    titulo: String(pista.titulo || "").trim().slice(0, 180),
    programa: String(pista.programa || "K-Nation Radio 24/7").trim().slice(0, 80),
    origen: String(pista.origen || "respaldo"),
    fuente: String(pista.fuente || "").trim().slice(0, 40),
    youtubeId: String(pista.youtubeId || "").trim().slice(0, 20),
    oyentes: Math.max(0, Number(oyentesEnVivo) || 0)
  };
}

function registrarFinPistaActual() {
  if (!pistaActiva) return;
  persistirPistaCerrada(pistaActiva, Date.now());
  pistaActiva = null;
}

// ── Fechas y rangos en horario Argentina ──
function esFechaIso(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
}

function desplazarFechaAr(fechaIso, deltaDias) {
  const [y, m, d] = fechaIso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDias, 12, 0, 0));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

function listarDiasEnRango(desde, hasta, maxDias = 370) {
  const out = [];
  let cur = desde;
  let n = 0;
  while (cur <= hasta && n < maxDias) {
    out.push(cur);
    cur = desplazarFechaAr(cur, 1);
    n++;
  }
  return out;
}

function listarMesesEnRango(desde, hasta) {
  const set = new Set();
  for (const d of listarDiasEnRango(desde, hasta)) set.add(d.slice(0, 7));
  return [...set].sort();
}

function resolverRango({ periodo = "hoy", desde = "", hasta = "" } = {}) {
  const hoy = store.fechaArgentina().fecha;
  const p = String(periodo || "hoy").toLowerCase();
  if (p === "rango" && esFechaIso(desde) && esFechaIso(hasta)) {
    return desde <= hasta ? { periodo: "rango", desde, hasta } : { periodo: "rango", desde: hasta, hasta: desde };
  }
  if (p === "ayer") {
    const a = desplazarFechaAr(hoy, -1);
    return { periodo: "ayer", desde: a, hasta: a };
  }
  if (p === "7d" || p === "semana") {
    return { periodo: "7d", desde: desplazarFechaAr(hoy, -6), hasta: hoy };
  }
  if (p === "30d") {
    return { periodo: "30d", desde: desplazarFechaAr(hoy, -29), hasta: hoy };
  }
  if (p === "mes") {
    return { periodo: "mes", desde: `${hoy.slice(0, 7)}-01`, hasta: hoy };
  }
  return { periodo: "hoy", desde: hoy, hasta: hoy };
}

function leerCancionesEnRango(desde, hasta) {
  const meses = listarMesesEnRango(desde, hasta);
  const items = [];
  for (const mes of meses) {
    const ruta = rutaMensualCanciones(mes);
    if (!ruta || !fs.existsSync(ruta)) continue;
    try {
      const lineas = fs.readFileSync(ruta, "utf8").split("\n");
      for (const l of lineas) {
        if (!l) continue;
        try {
          const obj = JSON.parse(l);
          if (obj && obj.fecha >= desde && obj.fecha <= hasta) items.push(obj);
        } catch { /* ignorar línea rota */ }
      }
    } catch { /* ignorar */ }
  }
  // Incluir la canción que está sonando en este instante si cae dentro del rango
  if (pistaActiva && pistaActiva.fecha >= desde && pistaActiva.fecha <= hasta) {
    const ahora = Date.now();
    const f = store.fechaArgentina(new Date(ahora));
    items.push({
      ...pistaActiva,
      horaFin: f.textoHoraSeg,
      finTs: ahora,
      duracionSeg: Math.max(1, Math.round((ahora - pistaActiva.inicioTs) / 1000)),
      enCurso: true
    });
  }
  return items;
}

function formatearMmSs(seg) {
  const s = Math.max(0, Math.round(Number(seg) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

function obtenerReporte({ periodo = "hoy", desde = "", hasta = "", oyentesAhora = 0, filtro = "" } = {}) {
  const rango = resolverRango({ periodo, desde, hasta });
  const aud = cargarAudiencia();
  const dias = listarDiasEnRango(rango.desde, rango.hasta);
  const todasCanciones = leerCancionesEnRango(rango.desde, rango.hasta);

  // Conteo de canciones por día
  const cancionesPorDia = new Map();
  let duracionTotalMusicaSeg = 0;
  for (const c of todasCanciones) {
    cancionesPorDia.set(c.fecha, (cancionesPorDia.get(c.fecha) || 0) + 1);
    duracionTotalMusicaSeg += Number(c.duracionSeg) || 0;
  }

  // Perfil por hora (0..23)
  const porHora = Array.from({ length: 24 }, (_, h) => ({
    hora: h,
    etiqueta: `${String(h).padStart(2, "0")}:00`,
    pico: 0,
    sumaMuestras: 0,
    muestras: 0,
    conexiones: 0,
    unicos: 0,
    minutosEscucha: 0
  }));

  let picoGlobal = 0;
  let sumaMuestrasGlobal = 0;
  let muestrasGlobal = 0;
  let conexionesGlobal = 0;
  let unicosGlobal = 0;
  let minutosEscuchaGlobal = 0;

  const porDia = [];
  for (const d of dias) {
    let picoD = 0;
    let sumaD = 0;
    let muestrasD = 0;
    let connD = 0;
    let minD = 0;
    for (let h = 0; h < 24; h++) {
      const clave = `${d} ${String(h).padStart(2, "0")}`;
      const b = aud.horas[clave];
      if (!b) continue;
      if (b.pico > picoD) picoD = b.pico;
      sumaD += b.sumaMuestras || 0;
      muestrasD += b.muestras || 0;
      connD += b.conexiones || 0;
      minD += b.minutosEscucha || 0;

      const ph = porHora[h];
      if (b.pico > ph.pico) ph.pico = b.pico;
      ph.sumaMuestras += b.sumaMuestras || 0;
      ph.muestras += b.muestras || 0;
      ph.conexiones += b.conexiones || 0;
      ph.unicos += b.unicos || 0;
      ph.minutosEscucha += b.minutosEscucha || 0;
    }
    const unicosD = aud.diasUnicos[d] || 0;
    if (picoD > picoGlobal) picoGlobal = picoD;
    sumaMuestrasGlobal += sumaD;
    muestrasGlobal += muestrasD;
    conexionesGlobal += connD;
    unicosGlobal += unicosD;
    minutosEscuchaGlobal += minD;

    porDia.push({
      fecha: d,
      pico: picoD,
      promedio: muestrasD > 0 ? Number((sumaD / muestrasD).toFixed(1)) : 0,
      conexiones: connD,
      unicos: unicosD,
      horasEscucha: Number((minD / 60).toFixed(1)),
      canciones: cancionesPorDia.get(d) || 0
    });
  }

  const porHoraLimpio = porHora.map((ph) => ({
    hora: ph.hora,
    etiqueta: ph.etiqueta,
    pico: ph.pico,
    promedio: ph.muestras > 0 ? Number((ph.sumaMuestras / ph.muestras).toFixed(1)) : 0,
    conexiones: ph.conexiones,
    unicos: ph.unicos,
    horasEscucha: Number((ph.minutosEscucha / 60).toFixed(1))
  }));

  // Filtro de búsqueda sobre canciones
  const q = String(filtro || "").trim().toLowerCase();
  const cancionesFiltradas = q
    ? todasCanciones.filter((c) => `${c.artista} ${c.cancion} ${c.titulo} ${c.programa}`.toLowerCase().includes(q))
    : todasCanciones;

  // Ranking por obra (SADAIC)
  const mapRank = new Map();
  for (const c of cancionesFiltradas) {
    const key = `${(c.artista || "").toLowerCase()}::${(c.cancion || c.titulo || "").toLowerCase()}`;
    let r = mapRank.get(key);
    if (!r) {
      r = {
        artista: c.artista || "K-Nation Radio",
        cancion: c.cancion || c.titulo,
        titulo: c.titulo,
        pasadas: 0,
        duracionTotalSeg: 0,
        sumaOyentes: 0,
        ultimaEmision: `${c.fecha} ${c.horaInicio}`
      };
      mapRank.set(key, r);
    }
    r.pasadas += 1;
    r.duracionTotalSeg += Number(c.duracionSeg) || 0;
    r.sumaOyentes += Number(c.oyentes) || 0;
    const tsTxt = `${c.fecha} ${c.horaInicio}`;
    if (tsTxt > r.ultimaEmision) r.ultimaEmision = tsTxt;
  }

  const ranking = [...mapRank.values()]
    .sort((a, b) => b.pasadas - a.pasadas || b.duracionTotalSeg - a.duracionTotalSeg)
    .slice(0, 150)
    .map((r) => ({
      artista: r.artista,
      cancion: r.cancion,
      titulo: r.titulo,
      pasadas: r.pasadas,
      duracionTotalSeg: r.duracionTotalSeg,
      oyentesPromedio: r.pasadas > 0 ? Math.round(r.sumaOyentes / r.pasadas) : 0,
      ultimaEmision: r.ultimaEmision
    }));

  const ahoraN = Math.max(0, Number(oyentesAhora) || oyentesActuales || 0);
  if (rango.hasta === store.fechaArgentina().fecha && ahoraN > picoGlobal) {
    picoGlobal = ahoraN;
  }

  return {
    rango,
    resumen: {
      oyentesAhora: ahoraN,
      pico: picoGlobal,
      promedio: muestrasGlobal > 0 ? Number((sumaMuestrasGlobal / muestrasGlobal).toFixed(1)) : 0,
      conexiones: conexionesGlobal,
      unicosEstimados: unicosGlobal,
      horasEscucha: Number((minutosEscuchaGlobal / 60).toFixed(1)),
      cancionesEmitidas: todasCanciones.length,
      obrasDistintas: mapRank.size,
      horasMusica: Number((duracionTotalMusicaSeg / 3600).toFixed(1))
    },
    porHora: porHoraLimpio,
    porDia,
    totalCanciones: cancionesFiltradas.length,
    canciones: [...cancionesFiltradas].reverse().slice(0, 500),
    ranking
  };
}

function escaparCsv(valor) {
  let s = String(valor ?? "").replace(/\r?\n/g, " ");
  // Evitar inyección de fórmulas al abrir en Excel/Sheets
  if (/^[=+\-@\t]/.test(s)) s = `'${s}`;
  if (/[;"\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function filaCsv(cols) {
  return cols.map(escaparCsv).join(";");
}

function generarCsv({ periodo = "hoy", desde = "", hasta = "", tipo = "cronologico" } = {}) {
  const rango = resolverRango({ periodo, desde, hasta });
  const t = String(tipo || "cronologico").toLowerCase();
  const BOM = "\uFEFF";

  if (t === "ranking") {
    const rep = obtenerReporte({ periodo: "rango", desde: rango.desde, hasta: rango.hasta });
    const filas = [
      filaCsv(["Intérprete / Artista", "Título / Obra", "Cantidad de Pasadas", "Duración Total (seg)", "Duración Total (mm:ss)", "Oyentes Promedio", "Última Emisión"])
    ];
    for (const r of rep.ranking) {
      filas.push(filaCsv([r.artista, r.cancion, r.pasadas, r.duracionTotalSeg, formatearMmSs(r.duracionTotalSeg), r.oyentesPromedio, r.ultimaEmision]));
    }
    return {
      filename: `SADAIC-Ranking-KNation-${rango.desde}_a_${rango.hasta}.csv`,
      csv: BOM + filas.join("\r\n")
    };
  }

  if (t === "audiencia") {
    const aud = cargarAudiencia();
    const dias = listarDiasEnRango(rango.desde, rango.hasta);
    const filas = [
      filaCsv(["Fecha", "Hora", "Pico Simultáneo", "Promedio Oyentes", "Conexiones", "Oyentes Únicos Est.", "Minutos de Escucha"])
    ];
    for (const d of dias) {
      for (let h = 0; h < 24; h++) {
        const clave = `${d} ${String(h).padStart(2, "0")}`;
        const b = aud.horas[clave];
        if (!b) continue;
        const prom = b.muestras > 0 ? (b.sumaMuestras / b.muestras).toFixed(1) : "0";
        filas.push(filaCsv([d, `${String(h).padStart(2, "0")}:00`, b.pico || 0, prom, b.conexiones || 0, b.unicos || 0, b.minutosEscucha || 0]));
      }
    }
    return {
      filename: `Audiencia-KNation-${rango.desde}_a_${rango.hasta}.csv`,
      csv: BOM + filas.join("\r\n")
    };
  }

  // Cronológico SADAIC (todas las pasadas sin recorte de 500)
  const canciones = leerCancionesEnRango(rango.desde, rango.hasta);
  const filas = [
    filaCsv(["Fecha", "Hora Inicio", "Hora Fin", "Intérprete / Artista", "Título / Obra", "Duración (seg)", "Duración (mm:ss)", "Programa", "Origen", "Oyentes"])
  ];
  for (const c of canciones) {
    filas.push(filaCsv([
      c.fecha,
      c.horaInicio,
      c.horaFin || "",
      c.artista || "",
      c.cancion || c.titulo || "",
      c.duracionSeg || 0,
      formatearMmSs(c.duracionSeg),
      c.programa || "",
      c.origen || "",
      c.oyentes || 0
    ]));
  }
  return {
    filename: `SADAIC-Planilla-KNation-${rango.desde}_a_${rango.hasta}.csv`,
    csv: BOM + filas.join("\r\n")
  };
}

module.exports = {
  registrarConexionOyente,
  registrarDesconexionOyente,
  tomarMuestraMinuto,
  guardarAudienciaSiSucia,
  registrarInicioPista,
  registrarFinPistaActual,
  obtenerReporte,
  generarCsv
};
