// rssi_excel_view.js — Auto + Manual + Debug 可視化一体版
// - ./データ/<各サブフォルダ>/<同名xlsx> を自動読み込み（ALLシート）
// - 手動アップロードも可
// - beacon_nameごとに色分け、RSSIの強さをColumnの高さに
// - 「予備」は除外
// - route.geojsonがあればライン優先表示 / なければ停留所補間ライン
// - deck.glは MapboxOverlay を使用。デバッグ赤丸・2D点も同梱

import { MAPTILER_KEY } from './config.js';
import { allStops, routeOuter, STOPS_3D } from './data.js';

// ====== 重要：SheetJS（window.XLSX）存在チェック ======
const XLSX = window.XLSX;
if (!XLSX) {
  console.error('[XLSX] window.XLSX が見つかりません。vendor/xlsx.full.min.js の読み込みを確認してください。');
}
/*
// ====== 自動読み込み対象（サブフォルダ/同名xlsx） ======
const AUTO_LOAD_URLS = [
  './データ/データ１右回り/データ１右回り.xlsx',
  './データ/データ２右回り/データ２右回り.xlsx',
  './データ/データ３右回り/データ３右回り.xlsx',
];
*/

const AUTO_LOAD_URLS = [
  './データ/データ１左回り/データ１左回り.xlsx',
  './データ/データ４左回り/データ４左回り.xlsx',
  './データ/データ３左回り/データ３左回り.xlsx',
];

// ====== 小ユーティリティ ======
const $ = (id) => document.getElementById(id);
const statusEl = $('status');
const legendBody = $('legend-body');
const setStatus = (msg) => { if (statusEl) statusEl.textContent = msg; };

function rectAround([lng, lat], widthM=1.0, depthM=1.0){
  const dLat = depthM / 111000;
  const dLng = widthM / (111000 * Math.cos(lat * Math.PI/180));
  return [
    [lng - dLng/2, lat - dLat/2],
    [lng + dLng/2, lat - dLat/2],
    [lng + dLng/2, lat + dLat/2],
    [lng - dLng/2, lat + dLat/2],
    [lng - dLng/2, lat - dLat/2],
  ];
}

function rssiToH(r, min=-100, max=-40, MAXH=60){
  if (typeof r !== 'number') return 0;
  const t = Math.max(min, Math.min(max, r));
  const norm = (t - min)/(max - min);
  return Math.pow(norm, 1.4) * MAXH;
}
function hexToRgbArray(hex){
  const m = (hex||'').replace('#','');
  return [ parseInt(m.slice(0,2),16), parseInt(m.slice(2,4),16), parseInt(m.slice(4,6),16) ];
}

// ====== カラーパレット ======
const palette = [
  '#2563eb','#f59e0b','#10b981','#ef4444','#8b5cf6',
  '#14b8a6','#f97316','#84cc16','#06b6d4','#e11d48',
  '#0ea5e9','#22c55e','#a855f7','#f43f5e','#0891b2'
];
const name2colorHex = new Map();
function colorForName(name){
  if (!name2colorHex.has(name)){
    name2colorHex.set(name, palette[name2colorHex.size % palette.length]);
  }
  return name2colorHex.get(name);
}
function refreshLegend(){
  legendBody.innerHTML = '';
  for (const [name, hex] of name2colorHex.entries()){
    const row = document.createElement('div'); row.className = 'row';
    const chip = document.createElement('div'); chip.className='chip'; chip.style.background = hex;
    const text = document.createElement('div'); text.textContent = name;
    row.appendChild(chip); row.appendChild(text);
    legendBody.appendChild(row);
  }
}

// ====== Map 初期化 ======
const map = new maplibregl.Map({
  container: 'map',
  style: `https://api.maptiler.com/maps/streets-v2/style.json?key=${MAPTILER_KEY}`,
  center: [140.1036747, 36.1113697],
  zoom: 15,
  pitch: 60,
  bearing: -20,
  maxPitch: 85,            // ← 水平に近い角度まで許可
  pitchWithRotate: true,   // ← 右ドラッグでピッチも変更
  dragRotate: true         // ← ドラッグ回転を有効化
});
map.addControl(new maplibregl.NavigationControl({ visualizePitch: true })); // コンパスにピッチ目盛
if (!window.mapboxgl) window.mapboxgl = maplibregl; // deck.gl overlay が参照

// スプライト欠損を黙らせる（透明1pxを注入）
map.on('styleimagemissing', (e) => {
  const id = e.id; if (map.hasImage(id)) return;
  try {
    const data = new Uint8Array([0,0,0,0]);
    map.addImage(id, { width:1, height:1, data }, { pixelRatio: 1, sdf: false });
  } catch (err) { console.warn('[styleimagemissing]', id, err); }
});

// ====== deck.gl Overlay（1つに集約） ======
const overlay = new deck.MapboxOverlay({ interleaved: true, layers: [] });
map.addControl(overlay);

// 柱データ
let rssiData = [];

// より見やすく・透け感のある柱
function makeColumnLayer() {
  const COLUMN_ALPHA = 128;  // ← 透明度: 0（完全透明）〜255（不透明）
  return new deck.ColumnLayer({
    id: 'rssi-columns',
    data: rssiData,
    diskResolution: 12,
    radius: 10,                  // ← 細めに変更（10）
    extruded: true,
    elevationScale: 1.8,
    wireframe: false,           // ← 枠線なしでスッキリ
    pickable: true,
    getPosition: d => [d.lng, d.lat],
    getElevation: d => d.height,
    getFillColor: d => (d.color ? [...d.color, COLUMN_ALPHA] : [56, 189, 248, COLUMN_ALPHA]),
    parameters: { depthTest: true, depthMask: false } // ← 透明表現を綺麗に
  });
}

// クリア＆Fit
function clearRssi(){
  rssiData = [];
  overlay.setProps({ layers: [ makeColumnLayer() ] });
  name2colorHex.clear();
  refreshLegend();

  // 2D点も消す
  const src = map.getSource('rssi-dots');
  if (src) map.removeLayer('rssi-dots'), map.removeSource('rssi-dots');
}
function fitToRssi(){
  if (!rssiData.length) return;
  const minLng = Math.min(...rssiData.map(d=>d.lng));
  const maxLng = Math.max(...rssiData.map(d=>d.lng));
  const minLat = Math.min(...rssiData.map(d=>d.lat));
  const maxLat = Math.max(...rssiData.map(d=>d.lat));
  map.fitBounds([[minLng, minLat],[maxLng, maxLat]], { padding: 60, duration: 600 });
}

// ====== ルート描画（route.geojson優先） ======
async function drawRoute(){
  const srcId = 'route';
  const asFC = feat => ({ type:'FeatureCollection', features:[feat] });

  try{
    const res = await fetch('./route.geojson', { cache:'no-cache' });
    if (res.ok){
      const gj = await res.json();
      let feat = null;
      if (gj.type === 'FeatureCollection' && Array.isArray(gj.features)) {
        feat = gj.features.find(f => f?.geometry?.type === 'LineString');
      } else if (gj.type === 'Feature' && gj.geometry?.type === 'LineString') {
        feat = gj;
      }
      if (feat){
        if (!map.getSource(srcId)){
          map.addSource(srcId, { type:'geojson', data: asFC(feat) });
          map.addLayer({
            id:'route-glow', type:'line', source:srcId,
            layout:{ 'line-join':'round','line-cap':'round' },
            paint:{ 'line-color':'#334155','line-width':18,'line-opacity':0.12 }
          });
          map.addLayer({
            id:'route-casing', type:'line', source:srcId,
            layout:{ 'line-join':'round','line-cap':'round' },
            paint:{ 'line-color':'#0b1220','line-width':12,'line-opacity':0.25 }
          });
          map.addLayer({
            id:'route-main', type:'line', source:srcId,
            layout:{ 'line-join':'round','line-cap':'round' },
            paint:{ 'line-color':'#1f2937','line-width':7,'line-opacity':0.95 }
          });
        }else{
          map.getSource(srcId).setData(asFC(feat));
        }
        return;
      }
    }
  }catch(e){ console.warn('[route] geojson load failed:', e); }

  // フォールバック：停留所順にライン
  const coords = [];
  for (const n of routeOuter){
    const pt = allStops[n];
    if (pt) coords.push([pt[1], pt[0]]);
  }
  const feat = { type:'Feature', geometry:{ type:'LineString', coordinates: coords }, properties:{} };
  if (!map.getSource(srcId)){
    map.addSource(srcId, { type:'geojson', data: asFC(feat) });
    map.addLayer({
      id:'route-glow', type:'line', source:srcId,
      layout:{ 'line-join':'round','line-cap':'round' },
      paint:{ 'line-color':'#334155','line-width':18,'line-opacity':0.12 }
    });
    map.addLayer({
      id:'route-casing', type:'line', source:srcId,
      layout:{ 'line-join':'round','line-cap':'round' },
      paint:{ 'line-color':'#0b1220','line-width':12,'line-opacity':0.25 }
    });
    map.addLayer({
      id:'route-main', type:'line', source:srcId,
      layout:{ 'line-join':'round','line-cap':'round' },
      paint:{ 'line-color':'#1f2937','line-width':7,'line-opacity':0.95 }
    });
  }else{
    map.getSource(srcId).setData(asFC(feat));
  }
}

// ====== 停留所（丸＋ラベル & 3D） ======
function drawStops(){
  const fc = {
    type:'FeatureCollection',
    features: STOPS_3D
      .filter(d => d?.name && Number.isFinite(d.lat) && Number.isFinite(d.lng))
      .map(d => ({ type:'Feature', properties:{ name:d.name }, geometry:{ type:'Point', coordinates:[d.lng,d.lat] }}))
  };
  if (!map.getSource('stops-geojson')) map.addSource('stops-geojson', { type:'geojson', data:fc });
  if (!map.getLayer('stops-circle')){
    map.addLayer({
      id:'stops-circle', type:'circle', source:'stops-geojson',
      paint:{ 'circle-radius':5,'circle-color':'#22C55E','circle-stroke-color':'#fff','circle-stroke-width':1.2 }
    });
  }
  if (!map.getLayer('stops-labels')){
    map.addLayer({
      id:'stops-labels', type:'symbol', source:'stops-geojson',
      layout:{ 'text-field':['get','name'],'text-size':12,'text-anchor':'top','text-offset':[0,0.8],'text-allow-overlap':true },
      paint:{ 'text-color':'#15803D','text-halo-color':'#fff','text-halo-width':0.9,'text-halo-blur':0.05 }
    });
  }
}

function drawStopsExtrusions(){
  const features = [];
  const pedestalH = 1.2, poleH = 4.2, poleW = 0.45, pedestalW = 1.2;
  STOPS_3D.forEach(d => {
    const [lng, lat] = [d.lng, d.lat];
    features.push({
      type:'Feature',
      properties:{ name:d.name, part:'pedestal', base:0, height:pedestalH, color:'#065F46' },
      geometry:{ type:'Polygon', coordinates:[rectAround([lng,lat], pedestalW, pedestalW)] }
    });
    features.push({
      type:'Feature',
      properties:{ name:d.name, part:'pole', base:pedestalH, height:pedestalH+poleH, color:'#9CA3AF' },
      geometry:{ type:'Polygon', coordinates:[rectAround([lng,lat], poleW, poleW)] }
    });
  });
  const fc = { type:'FeatureCollection', features };
  if (!map.getSource('stops-extrusion')) map.addSource('stops-extrusion', { type:'geojson', data: fc });
  else map.getSource('stops-extrusion').setData(fc);
  if (!map.getLayer('stops-extrusion')){
    map.addLayer({
      id:'stops-extrusion', type:'fill-extrusion', source:'stops-extrusion', minzoom:14,
      paint:{
        'fill-extrusion-color':['get','color'],
        'fill-extrusion-opacity':['interpolate',['linear'],['zoom'],14,0.85,17,0.94],
        'fill-extrusion-height':['get','height'],
        'fill-extrusion-base':['get','base']
      }
    });
  }
}

// ====== Excel 読み込み系 ======
function parseAllSheet(wb){
  const sheetName = wb.SheetNames.find(n => n === 'ALL') || wb.SheetNames[0];
  const ws = wb.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json(ws, { defval: null });
  console.log('[excel] sheet:', sheetName, 'rows:', rows.length);
  if (rows.length) console.log('[excel] first row keys:', Object.keys(rows[0]));
  return rows;
}
function addRssiPointsFromRows(rows){
  const MAXH = Number($('scale')?.value || 60);
  let added = 0;
  for (const r of rows){
    const name = r['beacon_name'];
    if (!name || name === '予備') continue; // 「予備」は除外
    const rssi = Number(r['rssi']);
    const lat = Number(r['lat']);
    const lng = Number(r['lng']);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !Number.isFinite(rssi)) continue;
    if (!(lat >= 20 && lat <= 50 && lng >= 120 && lng <= 150)) continue; // 日本域フィルタ

    const h = rssiToH(rssi, -100, -40, MAXH);
    const color = hexToRgbArray(colorForName(name));
    rssiData.push({ lat, lng, height: h, name, color });
    added++;
  }
  console.log('[rssi] sample points:', rssiData.slice(0,5));
  overlay.setProps({ layers: [ makeColumnLayer() ] });
  updateRssiDotsLayer();  // 2D点も更新
  return added;
}

async function loadExcelFromUrls(urls){
  let processed = 0, totalRows = 0, totalAdded = 0;
  for (const url of urls){
    try{
      const res = await fetch(encodeURI(url), { cache:'no-cache' });
      if (!res.ok) { console.warn('[excel] fetch NG:', url, res.status); continue; }
      const buf = await res.arrayBuffer();
      const wb = XLSX.read(buf, { type:'array' });
      const rows = parseAllSheet(wb);
      totalRows += rows.length;
      totalAdded += addRssiPointsFromRows(rows);
      processed++;
      setStatus(`読み込み中… ${processed}/${urls.length} 件`);
    }catch(e){
      console.warn('[excel] load fail:', url, e);
    }
  }
  if (processed > 0){
    refreshLegend(); fitToRssi();
    setStatus(`自動描画完了: ${processed} ファイル / 総行数 ${totalRows} / 追加ポイント ${totalAdded}`);
  }else{
    setStatus('自動読み込み対象が見つからないか読めませんでした。上部の「マップに描画」でExcelを選択してください。');
  }
}

// ====== 起動 ======
map.on('load', async () => {
  await drawRoute();
  drawStops();
  drawStopsExtrusions();

  setStatus('Excel を自動読み込みしています…（失敗時は手動で選択可）');
  await loadExcelFromUrls(AUTO_LOAD_URLS);

  console.log('deck.gl available?', typeof window.deck !== 'undefined', 'Version?', window.deck && window.deck.VERSION);
});

// ====== 手動UI ======
$('btn-load')?.addEventListener('click', async () => {
  const files = $('excel-files')?.files;
  if (!files || !files.length){ setStatus('ファイルが選択されていません。'); return; }
  if ($('chk-clear')?.checked){ clearRssi(); }

  let totalAdded = 0, totalRows = 0, processed = 0;
  for (const f of files){
    if (f.name.startsWith('~$')) continue; // Excel一時ファイル回避
    try{
      const buf = await f.arrayBuffer();
      const wb = XLSX.read(buf, { type:'array' });
      const rows = parseAllSheet(wb);
      totalRows += rows.length;
      totalAdded += addRssiPointsFromRows(rows);
      processed++;
    }catch(e){
      console.warn('[excel]', f.name, e);
    }
  }
  refreshLegend();
  setStatus(`処理完了: ${processed} ファイル / 総行数 ${totalRows} / 追加ポイント ${totalAdded}`);
  fitToRssi();
});

$('btn-demo')?.addEventListener('click', () => {
  try{
    const demo = [
      { name:'DEMO-A', lat:36.11137, lng:140.10367, rssi:-85 },
      { name:'DEMO-B', lat:36.11160, lng:140.10390, rssi:-70 },
      { name:'DEMO-C', lat:36.11110, lng:140.10340, rssi:-55 }
    ];
    const MAXH = Number($('scale')?.value || 60);
    for (const d of demo){
      const color = hexToRgbArray(colorForName(d.name));
      rssiData.push({ lat:d.lat, lng:d.lng, height: rssiToH(d.rssi, -100, -40, MAXH), name:d.name, color });
    }
    overlay.setProps({ layers: [ makeColumnLayer() ] });
    updateRssiDotsLayer();
    refreshLegend();
    setStatus('デモ点を追加しました。柱 or 黒点が見えれば地図/レイヤはOKです。');
    fitToRssi();
  }catch(e){
    console.error('[demo]', e);
    setStatus('デモ点追加でエラー。コンソールの赤エラーを教えてください。');
  }
});

$('btn-probe')?.addEventListener('click', () => {
  overlay.setProps({ layers:[
    new deck.ScatterplotLayer({
      id:'probe',
      data:[{lng:140.103675, lat:36.11137}],
      getPosition:d=>[d.lng,d.lat],
      getRadius:()=>30, radiusUnits:'meters',
      filled:true, getFillColor:[255,0,0,255]
    })
  ]});
  map.easeTo({center:[140.103675,36.11137], zoom:17, pitch:60, bearing:-20});
  setStatus('赤丸テストを出しました（筑波大学中央付近）。見えれば deck.gl overlay OK。');
});

$('btn-fit')?.addEventListener('click', () => fitToRssi());

// ====== 早期エラー可視化 ======
window.addEventListener('error', (e) => {
  const msg = `[Error] ${e.message || ''} @ ${e.filename || ''}:${e.lineno || ''}`;
  console.error(msg, e);
  setStatus(`実行時エラー: ${msg}（詳細はコンソール参照）`);
});
window.addEventListener('unhandledrejection', (e) => {
  console.error('[Promise rejection]', e.reason);
  setStatus(`Promiseエラー: ${e.reason?.message || e.reason}`);
});

// ====== DEBUG hooks（コンソールから状態観察） ======
window._rssi = {
  get overlay(){ return overlay; },
  get data(){ return rssiData; },
  get map(){ return map; },
};
console.log('[debug] _rssi hooks ready');
